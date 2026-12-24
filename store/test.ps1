# GitHub only: installs the package with a throwaway certificate, starts it as Windows does and checks it stays up.
param([Parameter(Mandatory)][string]$Package)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'Only for a test computer: it trusts a new certificate' }
# A copy, so the file for the Store stays unsigned.
$signed = Join-Path $env:RUNNER_TEMP 'store-test.msix'
Copy-Item $Package $signed -Force
$cert = New-SelfSignedCertificate -Type Custom -Subject 'CN=Maqto Test' -KeyUsage DigitalSignature `
  -CertStoreLocation 'Cert:\CurrentUser\My' `
  -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
$file = Join-Path $env:RUNNER_TEMP 'store-test.cer'
Export-Certificate -Cert $cert -FilePath $file | Out-Null
Import-Certificate $file -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}/Windows Kits/10/bin/*/x64/signtool.exe" | Sort-Object FullName | Select-Object -Last 1
& $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $signed
if ($LASTEXITCODE) { throw "signtool exited $LASTEXITCODE" }
Add-AppxPackage $signed
$installed = Get-AppxPackage 'Maqto.Test'
if (-not $installed) { throw 'The package is not installed' }
foreach ($f in 'ffmpeg.exe', 'ffprobe.exe', 'rnnoise.rnnn') {
  if (-not (Test-Path (Join-Path $installed.InstallLocation $f))) { throw "$f missing from the package" }
}
Start-Process "shell:AppsFolder\$($installed.PackageFamilyName)!Maqto"
Start-Sleep 15
$p = Get-Process maqto -ErrorAction SilentlyContinue
if (-not $p) { throw 'Maqto did not stay running' }
Write-Host "Maqto runs from the package (pid $($p.Id))"
$p | Stop-Process -Force
Remove-AppxPackage $installed.PackageFullName
