# Makes Maqto.msix from the last `tauri build --no-bundle -- --no-default-features` (no updater: the Store updates it).
# The Store signs the package, so it has no signature here. The identity values come from Partner Center; defaults are for tests.
param(
  [Parameter(Mandatory)][string]$Out,
  [string]$Name = 'Maqto.Test',
  [string]$Publisher = 'CN=Maqto Test',
  [string]$PublisherName = 'Maqto Test'
)
$ErrorActionPreference = 'Stop'
$tauri = Join-Path $PSScriptRoot '../src-tauri'
$release = Join-Path $tauri 'target/release'
$version = (Get-Content (Join-Path $tauri 'tauri.conf.json') -Raw | ConvertFrom-Json).version
$files = Join-Path $Out 'files'
if (Test-Path $files) { Remove-Item $files -Recurse -Force }
New-Item $files -ItemType Directory -Force | Out-Null
# Same layout as the installed app: sidecars and resources sit next to maqto.exe.
foreach ($f in 'maqto.exe', 'ffmpeg.exe', 'ffprobe.exe') { Copy-Item (Join-Path $release $f) $files }
Copy-Item (Join-Path $tauri 'resources/rnnoise.rnnn') $files
Copy-Item (Join-Path $tauri 'icons/doc/maqto-doc.ico') $files
Copy-Item (Join-Path $PSScriptRoot 'Assets') (Join-Path $files 'Assets') -Recurse
$manifest = Get-Content (Join-Path $PSScriptRoot 'AppxManifest.xml') -Raw
$values = @{ NAME = $Name; PUBLISHER = $Publisher; PUBLISHER_NAME = $PublisherName; VERSION = "$version.0" }
foreach ($key in $values.Keys) {
  $manifest = $manifest.Replace("{{$key}}", [Security.SecurityElement]::Escape($values[$key]))
}
Set-Content (Join-Path $files 'AppxManifest.xml') $manifest -Encoding utf8
$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}/Windows Kits/10/bin/*/x64/makeappx.exe" | Sort-Object FullName | Select-Object -Last 1
if (-not $makeappx) { throw 'makeappx.exe not found: install the Windows SDK' }
& $makeappx.FullName pack /d $files /p (Join-Path $Out 'Maqto.msix') /o | Select-Object -Last 5
if ($LASTEXITCODE) { throw "makeappx exited $LASTEXITCODE" }
