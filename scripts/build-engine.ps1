param(
    [ValidateSet("Release", "Debug")]
    [string]$Config = "Release",
    [switch]$Test,
    [switch]$Clean
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EngineDir = Join-Path $RepoRoot "engine"
$BuildDir = Join-Path $EngineDir "build\$Config"

if ($Clean -and (Test-Path $BuildDir)) {
    Remove-Item -Recurse -Force $BuildDir
}

# Locate Visual Studio via vswhere (prefer newest installation)
$VsWhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $VsWhere)) {
    throw "vswhere.exe not found at $VsWhere. Please install Visual Studio with Desktop C++ workload."
}

$VsPath = & $VsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $VsPath) {
    throw "No Visual Studio installation with C++ x64 tools found."
}

$VcVars = Join-Path $VsPath "VC\Auxiliary\Build\vcvars64.bat"
if (-not (Test-Path $VcVars)) {
    throw "vcvars64.bat not found at $VcVars"
}

$CmakeExe = Join-Path $VsPath "Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe"
$CtestExe = Join-Path $VsPath "Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\ctest.exe"
$NinjaExe = Join-Path $VsPath "Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe"

if (-not (Test-Path $CmakeExe)) { throw "cmake.exe not found at $CmakeExe" }
if (-not (Test-Path $NinjaExe)) { throw "ninja.exe not found at $NinjaExe" }

$NinjaDir = Split-Path -Parent $NinjaExe
$CmakeDir = Split-Path -Parent $CmakeExe

Write-Host "Using Visual Studio: $VsPath"
Write-Host "Configuring and building vb-engine ($Config)..."

$CmdScript = @"
call "$VcVars" >nul
set "PATH=$CmakeDir;$NinjaDir;%PATH%"
cmake -S "$EngineDir" -B "$BuildDir" -G Ninja -DCMAKE_BUILD_TYPE=$Config -DCMAKE_C_COMPILER=cl -DCMAKE_CXX_COMPILER=cl || exit /b 1
cmake --build "$BuildDir" --parallel || exit /b 1
"@

if ($Test) {
    $CmdScript += @"

ctest --test-dir "$BuildDir" --output-on-failure || exit /b 1
"@
}

$TempBat = [System.IO.Path]::GetTempFileName() + ".cmd"
try {
    [System.IO.File]::WriteAllText($TempBat, "@echo off`r`n" + $CmdScript, [System.Text.Encoding]::ASCII)
    & cmd.exe /c "`"$TempBat`""
    if ($LASTEXITCODE -ne 0) {
        throw "Engine build/test failed with exit code $LASTEXITCODE"
    }
} finally {
    if (Test-Path $TempBat) { Remove-Item -Force $TempBat }
}

Write-Host "vb-engine ($Config) completed successfully."
