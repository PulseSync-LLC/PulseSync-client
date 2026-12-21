import fs from 'node:fs'
import path from 'node:path'

import { parse } from 'acorn'
import { simple as walkSimple } from 'acorn-walk'

import type { Expression, SpreadElement } from 'acorn'

export function verifyDesktopCorePackage(moduleDir: string): void {
    const root = fs.realpathSync(moduleDir)
    const checkedFiles = new Set<string>()

    function verifyScript(file: string): void {
        if (checkedFiles.has(file)) return
        checkedFiles.add(file)

        function verifyImport(source?: Expression | SpreadElement | null): void {
            if (source?.type !== 'Literal' || typeof source.value !== 'string' || !/^\.{1,2}(?:\/|$)/u.test(source.value)) return

            const importer = path.relative(root, file)
            // Bundled relative references name a file in the staged component.
            const target = path.resolve(path.dirname(file), source.value)
            if (!fs.statSync(target, { throwIfNoEntry: false })?.isFile()) {
                throw new Error(`Desktop Core package is missing ${source.value} required by ${importer}`)
            }
            const dependency = fs.realpathSync(target)
            const relative = path.relative(root, dependency)
            if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
                throw new Error(`Desktop Core ${importer} requires ${source.value} outside the package`)
            }
            if (/\.[cm]?js$/u.test(dependency)) verifyScript(dependency)
        }

        const program = parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: file.endsWith('.mjs') ? 'module' : 'commonjs' })
        walkSimple(program, {
            CallExpression(node) {
                if (node.callee.type === 'Identifier' && node.callee.name === 'require') verifyImport(node.arguments[0])
            },
            ImportExpression: node => verifyImport(node.source),
            ImportDeclaration: node => verifyImport(node.source),
            ExportNamedDeclaration: node => verifyImport(node.source),
            ExportAllDeclaration: node => verifyImport(node.source),
        })
    }

    for (const entry of ['index.cjs', 'mainWindowPreload.cjs', 'addonWorker.cjs']) {
        verifyScript(path.join(root, entry))
    }
}
