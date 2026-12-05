$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$UvCmd = Get-Command uv -ErrorAction SilentlyContinue
if ($UvCmd) {
    $UvExe = $UvCmd.Source
} else {
    $UvExe = "C:\Users\user\AppData\Local\Microsoft\WinGet\Packages\astral-sh.uv_Microsoft.Winget.Source_8wekyb3d8bbwe\uv.exe"
}
if (-not (Test-Path $UvExe)) {
    throw "uv executable not found on PATH or default WinGet location."
}

Write-Host "====================================================="
Write-Host " VOCAL BITCH v1.0.0 - MASTER REGRESSION SUITE (1-6)"
Write-Host "====================================================="

Write-Host "`n[1/9] C++ Audio Engine Release Build & CTest Suites..."
& powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "build-engine.ps1") -Config Release -Test
if ($LASTEXITCODE -ne 0) { throw "Engine build/tests failed" }

Write-Host "`n[2/9] Studio Vitest, TypeScript Check & Production Vite Build..."
Push-Location (Join-Path $RepoRoot "studio")
try {
    pnpm test
    if ($LASTEXITCODE -ne 0) { throw "Studio Vitest failed" }
    pnpm typecheck
    if ($LASTEXITCODE -ne 0) { throw "Studio TypeScript check failed" }
    pnpm build
    if ($LASTEXITCODE -ne 0) { throw "Studio Vite build failed" }
} finally {
    Pop-Location
}

Write-Host "`n[3/9] AI Worker Pytest Suite..."
Push-Location (Join-Path $RepoRoot "ai-worker")
try {
    & $UvExe run pytest -v
    if ($LASTEXITCODE -ne 0) { throw "AI Worker Pytest failed" }
} finally {
    Pop-Location
}

$E2EScripts = @(
    "verify-stage1-e2e.ps1",
    "verify-stage2-e2e.ps1",
    "verify-stage3-e2e.ps1",
    "verify-stage4-e2e.ps1",
    "verify-stage5-e2e.ps1",
    "verify-stage6-e2e.ps1"
)

for ($i = 0; $i -lt $E2EScripts.Count; $i++) {
    $stepNum = $i + 4
    $scriptName = $E2EScripts[$i]
    Write-Host "`n[$stepNum/9] Running $scriptName..."
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot $scriptName)
    if ($LASTEXITCODE -ne 0) { throw "$scriptName failed with exit code $LASTEXITCODE" }
}

Write-Host "`n====================================================="
Write-Host " ALL 9 FULL-STACK SUITES PASSED 100%!"
Write-Host "====================================================="
