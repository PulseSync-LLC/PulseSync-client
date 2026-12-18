$ErrorActionPreference = 'Stop'

$rsa = [System.Security.Cryptography.RSA]::Create(3072)
try {
    $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
        'CN=PulseSync PR build', $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256,
        [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true))
    $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new('DigitalSignature', $true))
    $eku = [System.Security.Cryptography.OidCollection]::new()
    $eku.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3')) | Out-Null
    $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($eku, $true))
    $now = [DateTimeOffset]::UtcNow
    $certificate = $request.CreateSelfSigned($now.AddMinutes(-5), $now.AddDays(1))
    try {
        $password = [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
        $pfxBase64 = [Convert]::ToBase64String($certificate.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $password))
    } finally { $certificate.Dispose() }
} finally { $rsa.Dispose() }

# Keep the certificate in memory and provide it only to the packaging process tree.
try {
    $env:PULSESYNC_WINDOWS_PFX_BASE64 = $pfxBase64
    $env:PULSESYNC_WINDOWS_PFX_PASSWORD = $password
    & yarn build:package --nativeModules
    exit $LASTEXITCODE
} finally {
    Remove-Item Env:PULSESYNC_WINDOWS_PFX_BASE64, Env:PULSESYNC_WINDOWS_PFX_PASSWORD -ErrorAction SilentlyContinue
}
