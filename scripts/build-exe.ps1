$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineExe = Join-Path $RepoRoot "engine\build\Release\vb-engine.exe"
$StudioDir = Join-Path $RepoRoot "studio"

if (-not (Test-Path $EngineExe)) {
    Write-Host "vb-engine.exe not found; building Release engine first..."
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

Write-Host "Packaging complete. Outputs:"
Get-ChildItem (Join-Path $StudioDir "dist") | Select-Object Name, Length | Format-Table -AutoSize
