# Signs files with a PFX certificate and an RFC 3161 timestamp.
# Legacy/internal certificates only: a public code-signing certificate issued
# after 2023-06-01 must live in certified hardware and cannot be exported to a
# PFX. See RELEASE.md. Reads the certificate from the environment:
#   SIGNING_CERTIFICATE_BASE64, SIGNING_CERTIFICATE_PASSWORD, SIGNING_CERTIFICATE_SHA1 (optional)
param([Parameter(Mandatory = $true)][string[]]$Files)
$ErrorActionPreference = 'Stop'

if (-not $env:SIGNING_CERTIFICATE_BASE64) { throw 'SIGNING_CERTIFICATE_BASE64 is not set' }
$signtool = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe' -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
if (-not $signtool) { throw 'signtool.exe not found in the Windows SDK' }

$pfx = Join-Path $env:RUNNER_TEMP ("ql-" + [guid]::NewGuid() + '.pfx')
try {
  [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:SIGNING_CERTIFICATE_BASE64))
  foreach ($file in $Files) {
    $file = $file.Trim()
    if (-not (Test-Path $file)) { throw "Not found: $file" }
    $signArgs = @('sign', '/fd', 'SHA256', '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256', '/f', $pfx, '/p', $env:SIGNING_CERTIFICATE_PASSWORD)
    if ($env:SIGNING_CERTIFICATE_SHA1) { $signArgs += @('/sha1', $env:SIGNING_CERTIFICATE_SHA1) }
    & $signtool @($signArgs + $file)
    if ($LASTEXITCODE -ne 0) { throw "signtool failed with $LASTEXITCODE on $file" }
  }
} finally {
  if (Test-Path $pfx) { Remove-Item $pfx -Force }
}
