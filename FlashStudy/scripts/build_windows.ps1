param(
  [string]$Python = "python",
  [string]$Npm = "npm",
  [string]$Node = "node",
  [switch]$SkipFrontend
)
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  if (-not $SkipFrontend) {
    if ($Npm.EndsWith('.js')) { & $Node $Npm ci } else { & $Npm ci }
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось установить зависимости интерфейса.' }
    if ($Npm.EndsWith('.js')) { & $Node $Npm run build } else { & $Npm run build }
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать интерфейс.' }
  }
  & $Python 'scripts/make_icon.py'
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось подготовить значок.' }
  $source = (Get-Location).Path
  & $Python -m PyInstaller --clean --noconfirm --onefile --windowed --name FlashStudy --icon "$source/build/flashstudy.ico" --distpath 'release' --workpath 'build/package' --specpath 'build' --add-data "$source/dist:dist" --paths $source "$source/launcher.py"
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать FlashStudy.exe.' }
} finally {
  Pop-Location
}

