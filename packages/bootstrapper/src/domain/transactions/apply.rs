use crate::{
    core::{
        error::Result,
        fs_ops::{
            copy_directory, directory_size, ensure_executable, extract_zip_to, sha256_directory,
            sha256_file,
        },
        install_state::{
            ActivationState, RuntimeActivationV3, RuntimeComponentV3, RuntimeLocation,
            RuntimeSnapshotV3, read_install_state, read_install_state_with_host,
            synchronize_mutable_bootstrapper, validate_lifecycle, write_install_state,
        },
        layout::assert_inside,
        path_segment::sanitize_path_segment,
    },
    domain::transactions::{
        model::TransactionArtifact,
        store::{transaction_artifacts, write_transaction},
    },
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

fn validate_complete_versioned_runtime_slot(
    transaction: &Value,
    artifacts: &[TransactionArtifact],
    install_dir: &Path,
) -> Result<()> {
    if transaction.get("artifactLayout").and_then(Value::as_str) != Some("versioned-components") {
        return Ok(());
    }
    let contains_host = artifacts.iter().any(|artifact| artifact.key == "host");
    let declared_installs_host = transaction.get("installsHost").and_then(Value::as_bool);
    let installs_host = declared_installs_host.unwrap_or(contains_host);
    if declared_installs_host.is_some_and(|declared| declared != contains_host) {
        return Err("versioned transaction host selection does not match its artifacts".into());
    }
    if !installs_host {
        return Ok(());
    }

    let host_version = transaction
        .get("hostVersion")
        .and_then(Value::as_str)
        .ok_or("hostVersion is required")?;
    let component_versions = transaction
        .get("componentVersions")
        .and_then(Value::as_object)
        .ok_or("componentVersions is required")?;
    let component_revisions = transaction
        .get("componentRevisions")
        .and_then(Value::as_object)
        .ok_or("componentRevisions is required")?;
    let component_disk_names = transaction
        .get("componentDiskNames")
        .and_then(Value::as_object)
        .ok_or("componentDiskNames is required")?;
    let host_path = install_dir.join(format!("app-{}", sanitize_path_segment(host_version)?));
    let artifact_paths = artifacts
        .iter()
        .map(|artifact| (artifact.key.as_str(), &artifact.target_path))
        .collect::<BTreeMap<_, _>>();

    if artifact_paths.get("host").copied() != Some(&host_path) {
        return Err("versioned host target path does not match the new runtime slot".into());
    }
    for name in component_versions.keys() {
        let revision = component_revisions
            .get(name)
            .and_then(Value::as_u64)
            .ok_or_else(|| format!("component revision is missing: {name}"))?;
        let disk_name = component_disk_names
            .get(name)
            .and_then(Value::as_str)
            .ok_or_else(|| format!("component disk name is missing: {name}"))?;
        let disk_name = sanitize_path_segment(disk_name)?;
        let expected_path = host_path
            .join("modules")
            .join(format!("{disk_name}-{revision}"))
            .join(&disk_name);
        let artifact_key = format!("module:{name}");
        if artifact_paths.get(artifact_key.as_str()).copied() != Some(&expected_path) {
            return Err(format!(
                "versioned host update is missing component in the new runtime slot: {name}"
            )
            .into());
        }
    }
    Ok(())
}

fn preserve_snapshot_backups(
    snapshot: &mut RuntimeSnapshotV3,
    artifacts: &[TransactionArtifact],
    install_dir: &Path,
) -> Result<()> {
    let mut backups = artifacts
        .iter()
        .filter(|artifact| artifact.key != "bootstrapper" && artifact.backup_path.exists())
        .collect::<Vec<_>>();
    // A host backup contains its old modules, so prefer it over nested targets.
    backups.sort_by_key(|artifact| artifact.target_path.components().count());
    let relocate = |path: &mut PathBuf| -> Result<()> {
        let absolute = install_dir.join(&*path);
        for artifact in &backups {
            if let Ok(suffix) = absolute.strip_prefix(&artifact.target_path) {
                *path = artifact
                    .backup_path
                    .join(suffix)
                    .strip_prefix(install_dir)?
                    .to_path_buf();
                break;
            }
        }
        Ok(())
    };
    if snapshot.host.location == RuntimeLocation::StateRoot {
        relocate(&mut snapshot.host.path)?;
    }
    for component in snapshot.components.values_mut() {
        if component.location == RuntimeLocation::StateRoot {
            relocate(&mut component.path)?;
        }
    }
    Ok(())
}

fn verify_artifact(artifact: &TransactionArtifact) -> Result<()> {
    let stat = fs::metadata(&artifact.prepared_path)?;
    if artifact.prepared_kind == "directory" {
        if !stat.is_dir() {
            return Err(format!(
                "prepared artifact path is not a directory: {}",
                artifact.prepared_path.display()
            )
            .into());
        }
        let size = directory_size(&artifact.prepared_path)?;
        if size != artifact.size {
            return Err(format!(
                "prepared directory size mismatch: expected {}, got {size}",
                artifact.size
            )
            .into());
        }
        let actual = sha256_directory(&artifact.prepared_path)?;
        if !actual.eq_ignore_ascii_case(&artifact.sha256) {
            return Err(format!(
                "prepared directory sha256 mismatch: expected {}, got {actual}",
                artifact.sha256
            )
            .into());
        }
        return Ok(());
    }
    if !stat.is_file() {
        return Err(format!(
            "prepared artifact path is not a file: {}",
            artifact.prepared_path.display()
        )
        .into());
    }
    if stat.len() != artifact.size {
        return Err(format!(
            "prepared artifact size mismatch: expected {}, got {}",
            artifact.size,
            stat.len()
        )
        .into());
    }
    let actual = sha256_file(&artifact.prepared_path)?;
    if !actual.eq_ignore_ascii_case(&artifact.sha256) {
        return Err(format!(
            "prepared artifact sha256 mismatch: expected {}, got {actual}",
            artifact.sha256
        )
        .into());
    }
    Ok(())
}

fn backup_target(artifact: &TransactionArtifact) -> Result<&'static str> {
    if !artifact.target_path.exists() {
        return Ok("missing");
    }
    if artifact.backup_path.exists() {
        return Err(format!(
            "backup path already exists: {}",
            artifact.backup_path.display()
        )
        .into());
    }
    if let Some(parent) = artifact.backup_path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(&artifact.target_path, &artifact.backup_path)?;
    Ok("created")
}

fn ensure_backup_path_available(artifact: &TransactionArtifact) -> Result<()> {
    if artifact.backup_path.exists() {
        return Err(format!(
            "backup path already exists: {}",
            artifact.backup_path.display()
        )
        .into());
    }
    Ok(())
}

fn find_extracted_directory(temp_dir: &Path, target_path: &Path) -> Result<PathBuf> {
    let target_name = target_path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    let mut root_directories = Vec::new();

    let mut pending = vec![temp_dir.to_path_buf()];
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            if directory == temp_dir {
                root_directories.push(path.clone());
            }
            if entry.file_name().to_string_lossy() == target_name {
                return Ok(path);
            }
            pending.push(path);
        }
    }

    if root_directories.len() == 1 {
        return Ok(root_directories.remove(0));
    }

    Ok(temp_dir.to_path_buf())
}

fn replace_bootstrapper(
    artifact: &TransactionArtifact,
    target_existed: bool,
) -> Result<&'static str> {
    // Both temporary files live in the transaction workspace. Publish only
    // complete copies, so even an interrupted self-update leaves a launcher.
    let staging = artifact
        .prepared_path
        .with_file_name(format!("swap-{}", uuid::Uuid::new_v4()));
    if target_existed {
        ensure_backup_path_available(artifact)?;
        if let Some(parent) = artifact.backup_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(&artifact.target_path, &staging)?;
        fs::rename(&staging, &artifact.backup_path)?;
    }
    fs::copy(&artifact.prepared_path, &staging)?;
    ensure_executable(&staging)?;
    if !sha256_file(&staging)?.eq_ignore_ascii_case(&artifact.sha256) {
        return Err("staged bootstrapper sha256 mismatch".into());
    }
    fs::rename(&staging, &artifact.target_path)?;
    Ok(if target_existed { "created" } else { "missing" })
}

fn apply_file_artifact(artifact: &TransactionArtifact, target_existed: bool) -> Result<Value> {
    if let Some(parent) = artifact.target_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let backup_status = if artifact.key == "bootstrapper" {
        replace_bootstrapper(artifact, target_existed)?
    } else {
        let status = backup_target(artifact)?;
        fs::copy(&artifact.prepared_path, &artifact.target_path)?;
        status
    };
    artifact_journal_entry(
        artifact,
        target_existed,
        backup_status,
        "applied",
        "File artifact applied",
    )
}

fn apply_directory_artifact(artifact: &TransactionArtifact, target_existed: bool) -> Result<Value> {
    if artifact.prepared_kind != "directory" {
        return Err("directory artifact must have preparedKind=directory".into());
    }

    let backup_status = backup_target(artifact)?;
    if let Some(parent) = artifact.target_path.parent() {
        fs::create_dir_all(parent)?;
    }
    if let Err(rename_error) = fs::rename(&artifact.prepared_path, &artifact.target_path) {
        if let Err(copy_error) = copy_directory(&artifact.prepared_path, &artifact.target_path) {
            return Err(format!(
                "directory artifact move failed ({rename_error}); copy fallback failed: {copy_error}"
            )
            .into());
        }
        let copied_sha = sha256_directory(&artifact.target_path)?;
        if !copied_sha.eq_ignore_ascii_case(&artifact.sha256) {
            return Err(format!(
                "copied directory sha256 mismatch: expected {}, got {copied_sha}",
                artifact.sha256
            )
            .into());
        }
        let _ = fs::remove_dir_all(&artifact.prepared_path);
    }
    artifact_journal_entry(
        artifact,
        target_existed,
        backup_status,
        "applied",
        "Prepared directory moved to transaction-recorded target path",
    )
}

fn apply_directory_archive_artifact(
    artifact: &TransactionArtifact,
    transaction_dir: &Path,
    target_existed: bool,
) -> Result<Value> {
    if artifact.prepared_kind != "archive" {
        return Err("directory archive artifact must have preparedKind=archive".into());
    }

    let temp_dir = transaction_dir.join(format!(
        "apply-temp-{}-{}",
        sanitize_path_segment(&artifact.key)?,
        std::process::id()
    ));
    if temp_dir.exists() {
        fs::remove_dir_all(&temp_dir)?;
    }
    fs::create_dir_all(&temp_dir)?;

    let apply_result = (|| -> Result<Value> {
        extract_zip_to(&artifact.prepared_path, &temp_dir)?;
        let extracted = find_extracted_directory(&temp_dir, &artifact.target_path)?;
        let backup_status = backup_target(artifact)?;
        if let Some(parent) = artifact.target_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::rename(extracted, &artifact.target_path)?;
        artifact_journal_entry(
            artifact,
            target_existed,
            backup_status,
            "applied",
            "Directory archive extracted and moved to transaction-recorded target path",
        )
    })();
    let _ = fs::remove_dir_all(&temp_dir);
    apply_result
}

fn apply_artifact(
    artifact: &TransactionArtifact,
    transaction_dir: &Path,
    target_existed: bool,
) -> Result<Value> {
    match artifact.action.as_str() {
        "replace-file" => apply_file_artifact(artifact, target_existed),
        "replace-directory" => apply_directory_artifact(artifact, target_existed),
        "replace-directory-archive" => {
            apply_directory_archive_artifact(artifact, transaction_dir, target_existed)
        }
        _ => Err(format!("unsupported artifact action: {}", artifact.action).into()),
    }
}

fn artifact_journal_entry(
    artifact: &TransactionArtifact,
    target_existed: bool,
    backup_status: &str,
    status: &str,
    message: &str,
) -> Result<Value> {
    let mut value = serde_json::to_value(artifact)?;
    value["targetExisted"] = json!(target_existed);
    value["backupStatus"] = json!(backup_status);
    value["status"] = json!(status);
    value["message"] = json!(message);
    Ok(value)
}

fn applying_artifact(artifact: &TransactionArtifact, target_existed: bool) -> Result<Value> {
    artifact_journal_entry(
        artifact,
        target_existed,
        "pending",
        "applying",
        "Artifact journaled before target mutation",
    )
}

fn verify_result_content(transaction: &Value, artifact: &TransactionArtifact) -> Result<()> {
    if artifact.prepared_kind == "directory" {
        return Ok(());
    }
    let expected = if artifact.key == "host" {
        transaction.get("hostContentSha256").and_then(Value::as_str)
    } else if let Some(name) = artifact.key.strip_prefix("module:") {
        transaction
            .get("componentContentSha256s")
            .and_then(Value::as_object)
            .and_then(|values| values.get(name))
            .and_then(Value::as_str)
    } else {
        None
    };
    let Some(expected) = expected else {
        return Ok(());
    };
    let actual = sha256_directory(&artifact.target_path)?;
    if !actual.eq_ignore_ascii_case(expected) {
        return Err(format!(
            "{} result content sha256 mismatch: expected {expected}, got {actual}",
            artifact.key
        )
        .into());
    }
    Ok(())
}

pub fn apply_transaction_file(transaction_file: &Path) -> Result<Value> {
    let payload = fs::read_to_string(transaction_file)?;
    let mut transaction: Value = serde_json::from_str(&payload)?;
    if transaction.get("state").and_then(Value::as_str) != Some("prepared") {
        return Err("transaction state must be prepared".into());
    }

    let transaction_dir = PathBuf::from(
        transaction
            .get("transactionDir")
            .and_then(Value::as_str)
            .ok_or("transactionDir is required")?,
    );
    let install_dir = PathBuf::from(
        transaction
            .get("installDir")
            .and_then(Value::as_str)
            .ok_or("installDir is required")?,
    );
    let backup_dir = PathBuf::from(
        transaction
            .get("backupDir")
            .and_then(Value::as_str)
            .ok_or("backupDir is required")?,
    );
    let artifacts = transaction_artifacts(&transaction)?;
    validate_complete_versioned_runtime_slot(&transaction, &artifacts, &install_dir)?;
    // Validate and capture the current runtime before replacing any component.
    // A bootstrapper self-update changes the file referenced by the current
    // snapshot, so reading the state after the replacement would incorrectly
    // reject the old snapshot because its recorded hash no longer matches.
    let host_bundle = transaction
        .get("hostBundle")
        .and_then(Value::as_str)
        .map(PathBuf::from);
    let mut install_state = if host_bundle.is_some() {
        read_install_state_with_host(&install_dir, host_bundle.as_deref())?
    } else {
        read_install_state(&install_dir)?
    };
    transaction["installStateBefore"] = serde_json::to_value(&install_state)?;
    let next_snapshot = next_runtime_snapshot(
        &transaction,
        &artifacts,
        &install_dir,
        install_state.latest.clone(),
    )?;
    // A channel rollback can leave the shared launcher on another version
    // while the requested runtime is already installed and confirmed.
    let same_runtime = matches!(artifacts.as_slice(), [artifact] if artifact.key == "bootstrapper")
        && transaction["omittedComponents"]
            .as_array()
            .is_some_and(Vec::is_empty)
        && next_snapshot.release_channel() == install_state.latest.release_channel()
        && next_snapshot.metadata_version == install_state.latest.metadata_version;
    install_state.latest = next_snapshot;
    install_state.generation = install_state
        .generation
        .checked_add(1)
        .ok_or("install-state generation overflow")?;
    if same_runtime {
        if install_state.activation.launch_owner.is_some() {
            return Err("cannot replace bootstrapper during runtime activation".into());
        }
        install_state.activation.generation = install_state.generation;
    } else {
        install_state.running = install_state.known_good.clone();
        install_state.activation = RuntimeActivationV3 {
            state: ActivationState::Pending,
            generation: install_state.generation,
            launch_owner: None,
        };
    }
    // Reject invalid metadata before moving any installed files to backup.
    validate_lifecycle(&install_state)?;
    write_transaction(transaction_file, &transaction)?;
    let mut applied = Vec::new();

    for artifact in &artifacts {
        assert_inside(
            &transaction_dir,
            &artifact.prepared_path,
            "prepared artifact",
        )?;
        assert_inside(&install_dir, &artifact.target_path, "target artifact")?;
        assert_inside(&backup_dir, &artifact.backup_path, "backup artifact")?;
        verify_artifact(artifact)?;
        ensure_backup_path_available(artifact)?;

        let target_existed = artifact.target_path.exists();
        applied.push(applying_artifact(artifact, target_existed)?);
        transaction["state"] = json!("applying");
        transaction["applied"] = json!(false);
        transaction["artifacts"] = Value::Array(applied.clone());
        write_transaction(transaction_file, &transaction)?;

        match apply_artifact(artifact, &transaction_dir, target_existed)
            .and_then(|value| verify_result_content(&transaction, artifact).map(|_| value))
        {
            Ok(value) => {
                *applied
                    .last_mut()
                    .ok_or("applying artifact journal is missing")? = value;
                transaction["artifacts"] = Value::Array(applied.clone());
                write_transaction(transaction_file, &transaction)?;
            }
            Err(error) => {
                if let Some(value) = applied.last_mut() {
                    value["status"] = json!("failed");
                    value["message"] = json!(error.to_string());
                }
                transaction["state"] = json!("failed");
                transaction["applied"] = json!(false);
                transaction["error"] = json!(error.to_string());
                transaction["artifacts"] = Value::Array(applied);
                write_transaction(transaction_file, &transaction)?;
                return Ok(transaction);
            }
        }
    }

    transaction["state"] = json!("applied");
    transaction["applied"] = json!(true);
    transaction["artifacts"] = Value::Array(applied);
    for snapshot in [
        &mut install_state.running,
        &mut install_state.last_successful,
        &mut install_state.known_good,
    ] {
        preserve_snapshot_backups(snapshot, &artifacts, &install_dir)?;
    }
    if let Some(pinned) = install_state.pinned.as_mut() {
        preserve_snapshot_backups(pinned, &artifacts, &install_dir)?;
    }
    if let Some(bootstrapper) = install_state.latest.components.get("bootstrapper").cloned() {
        synchronize_mutable_bootstrapper(&mut install_state, &bootstrapper);
    }
    let install_state_file = write_install_state(&install_dir, &install_state)?;
    transaction["installStateFile"] = json!(install_state_file);
    transaction["runtimeGeneration"] = json!(install_state.generation);
    write_transaction(transaction_file, &transaction)?;
    Ok(transaction)
}

fn next_runtime_snapshot(
    transaction: &Value,
    artifacts: &[TransactionArtifact],
    install_dir: &Path,
    mut next_snapshot: RuntimeSnapshotV3,
) -> Result<RuntimeSnapshotV3> {
    next_snapshot.channel = transaction
        .get("channel")
        .and_then(Value::as_str)
        .filter(|channel| !channel.is_empty())
        .map(str::to_string)
        .or(next_snapshot.channel);
    let component_versions = transaction
        .get("componentVersions")
        .and_then(Value::as_object)
        .ok_or("componentVersions is required")?;
    let component_electron_abis = transaction
        .get("componentElectronAbis")
        .and_then(Value::as_object)
        .ok_or("componentElectronAbis is required")?;
    let component_revisions = transaction
        .get("componentRevisions")
        .and_then(Value::as_object)
        .ok_or("componentRevisions is required")?;
    let component_disk_names = transaction
        .get("componentDiskNames")
        .and_then(Value::as_object)
        .ok_or("componentDiskNames is required")?;
    let component_content_sha256s = transaction
        .get("componentContentSha256s")
        .and_then(Value::as_object);
    let component_artifact_sha256s = transaction
        .get("componentArtifactSha256s")
        .and_then(Value::as_object);
    let omitted_values = transaction
        .get("omittedComponents")
        .and_then(Value::as_array)
        .ok_or("omittedComponents is required")?;
    let mut omitted_components = Vec::with_capacity(omitted_values.len());
    for value in omitted_values {
        omitted_components.push(
            value
                .as_str()
                .ok_or("omittedComponents must contain strings")?,
        );
    }
    for artifact in artifacts {
        let relative_path = artifact
            .target_path
            .strip_prefix(install_dir)?
            .to_path_buf();
        if artifact.key == "host" {
            next_snapshot.host.version = transaction
                .get("hostVersion")
                .and_then(Value::as_str)
                .ok_or("hostVersion is required")?
                .to_string();
            next_snapshot.host.path = relative_path;
            next_snapshot.host.sha256 = transaction
                .get("hostContentSha256")
                .and_then(Value::as_str)
                .ok_or("hostContentSha256 is required")?
                .to_string();
            next_snapshot.host.artifact_sha256 = transaction
                .get("hostArtifactSha256")
                .and_then(Value::as_str)
                .map(str::to_string);
            next_snapshot.host.electron_abi = transaction
                .get("hostElectronAbi")
                .and_then(Value::as_str)
                .map(str::to_string);
        } else if artifact.key == "bootstrapper" {
            next_snapshot.components.insert(
                "bootstrapper".to_string(),
                RuntimeComponentV3 {
                    version: transaction
                        .get("bootstrapperVersion")
                        .and_then(Value::as_str)
                        .ok_or("bootstrapperVersion is required")?
                        .to_string(),
                    location: RuntimeLocation::StateRoot,
                    revision: None,
                    disk_name: None,
                    path: relative_path,
                    sha256: artifact.sha256.to_ascii_lowercase(),
                    required: artifact.required,
                    artifact_sha256: transaction
                        .get("bootstrapperArtifactSha256")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    electron_abi: None,
                },
            );
        } else if let Some(name) = artifact.key.strip_prefix("module:") {
            let version = component_versions
                .get(name)
                .and_then(Value::as_str)
                .ok_or("component version is required")?
                .to_string();
            let sha256 = component_content_sha256s
                .and_then(|values| values.get(name))
                .and_then(Value::as_str)
                .ok_or("component content sha256 is required")?
                .to_string();
            next_snapshot.components.insert(
                name.to_string(),
                RuntimeComponentV3 {
                    version,
                    location: RuntimeLocation::StateRoot,
                    revision: component_revisions.get(name).and_then(Value::as_u64),
                    disk_name: component_disk_names
                        .get(name)
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    path: relative_path,
                    sha256,
                    required: artifact.required,
                    artifact_sha256: component_artifact_sha256s
                        .and_then(|values| values.get(name))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    electron_abi: component_electron_abis
                        .get(name)
                        .and_then(Value::as_str)
                        .map(str::to_string),
                },
            );
        }
    }
    for name in omitted_components {
        if name == "desktopCore" || name == "bootstrapper" {
            return Err(format!("protected runtime component cannot be omitted: {name}").into());
        }
        next_snapshot.components.remove(name);
    }
    next_snapshot.metadata_version = transaction
        .get("metadataVersion")
        .and_then(Value::as_u64)
        .ok_or("metadataVersion is required")?;
    next_snapshot.bundle_version = transaction
        .get("bundleVersion")
        .and_then(Value::as_str)
        .ok_or("bundleVersion is required")?
        .to_string();
    if next_snapshot.bundle_version != next_snapshot.metadata_version.to_string() {
        return Err("bundleVersion must equal metadataVersion".into());
    }
    Ok(next_snapshot)
}
