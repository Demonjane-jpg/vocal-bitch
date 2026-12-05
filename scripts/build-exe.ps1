param(
    [switch]$SkipEngine
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineExe = Join-Path $RepoRoot "engine\build\Release\vb-engine.exe"
$StudioDir = Join-Path $RepoRoot "studio"

if (-not $SkipEngine -or -not (Test-Path $EngineExe)) {
    Write-Host "Ensuring Release vb-engine.exe is up to date..."
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "build-engine.ps1") -Config Release
    if ($LASTEXITCODE -ne 0) { throw "Failed to build vb-engine.exe" }
}

Push-Location $StudioDir
try {
    pnpm package:win
    if ($LASTEXITCODE -ne 0) { throw "electron-builder packaging failed" }
} finally {
    Pop-Location
}

$PortableSrc = Get-ChildItem (Join-Path $StudioDir "dist") -Filter "VocalBitch-*-Portable.exe" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
if (-not $PortableSrc) {
    throw "Expected portable executable in studio/dist was not found."
}

$RootExe = Join-Path $RepoRoot "Vocal Bitch.exe"
Copy-Item -Path $PortableSrc.FullName -Destination $RootExe -Force

Write-Host "Packaging complete. Outputs:"
Get-ChildItem (Join-Path $StudioDir "dist") | Select-Object Name, Length | Format-Table -AutoSize
Write-Host "Root portable executable updated: $RootExe ($($PortableSrc.Length) bytes)"
