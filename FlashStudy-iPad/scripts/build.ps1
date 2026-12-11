param(
  [string]$Node = 'node',
  [string]$Npm = 'npm',
  [string]$Go = 'go',
  [switch]$SkipFrontend
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $root
try {
  if (-not $SkipFrontend) {
    if ($Npm.EndsWith('.js')) { & $Node $Npm ci } else { & $Npm ci }
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось подготовить зависимости.' }
    if ($Npm.EndsWith('.js')) { & $Node $Npm run build } else { & $Npm run build }
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать офлайн-приложение.' }
  }
  $destination = Join-Path $root 'installer\web'
  if (Test-Path -LiteralPath $destination) {
    if ((Resolve-Path -LiteralPath $destination).Path -ne $destination) { throw 'Папка встраиваемых файлов изменилась.' }
    $entry = Get-Item -LiteralPath $destination
    if ($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Папка встраиваемых файлов не может быть ссылкой.' }
    Remove-Item -LiteralPath $destination -Recurse -Force
  }
  Copy-Item -LiteralPath (Join-Path $root 'dist') -Destination $destination -Recurse
  $release = Join-Path $root 'release'
  New-Item -ItemType Directory -Force $release | Out-Null
  $env:CGO_ENABLED = '0'
  $env:GOOS = 'windows'
  $env:GOARCH = 'amd64'
  Set-Location (Join-Path $root 'installer')
  & $Go build -trimpath -buildvcs=false -ldflags '-s -w -H windowsgui' -o (Join-Path $release 'FlashStudy-iPad-Setup.exe') .
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать установщик.' }
} finally {
  Pop-Location
}

