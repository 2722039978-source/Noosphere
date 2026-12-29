#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Browser, [switch]$Rust, [switch]$LiveRuntimeInstall, [string]$PackagedRoot,
  [switch]$Fresh, [string]$BuiltFrontendManifest)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$Root = Split-Path -Parent $PSScriptRoot
$Frontend = Join-Path $Root 'frontend'
$Backend = Join-Path $Root 'backend'
$PythonSource = Join-Path $Backend 'python/codelens'
& (Join-Path $PSScriptRoot 'doctor.ps1') -Profile Desktop
$Node = Resolve-NoosphereCommand 'node'
$Go = Resolve-NoosphereCommand 'go'
$Python = Join-Path $Root '.local/venv/Scripts/python.exe'
$Receipt = $null
$Check = Join-Path $PSScriptRoot 'local-check.mjs'
$Result = 1
$Local = !$env:CI -and !$env:GITHUB_ACTIONS -and (Test-Path (Join-Path $Root '.git'))
$OldTools = @($env:NOOSPHERE_CHECK_GO, $env:NOOSPHERE_CHECK_PYTHON, $env:NOOSPHERE_CHECK_CARGO, $env:NOOSPHERE_PARENT_SUITE)
$Temp = New-Item -ItemType Directory -Force -Path (Join-Path $Root 'test/cache/suite')
$Previous = @{ TEMP = $env:TEMP; TMP = $env:TMP; TMPDIR = $env:TMPDIR; GOTOOLCHAIN = $env:GOTOOLCHAIN; NOOSPHERE_TEST_GO = $env:NOOSPHERE_TEST_GO }
try {
  $env:TEMP = $env:TMP = $env:TMPDIR = $Temp.FullName
  if (-not $env:GOTOOLCHAIN) { $env:GOTOOLCHAIN = 'local' }
  if ($Local) {
    $env:NOOSPHERE_CHECK_GO = $Go
    $env:NOOSPHERE_CHECK_PYTHON = $Python
    if ($Rust) { $env:NOOSPHERE_CHECK_CARGO = Resolve-NoosphereCommand 'cargo' }
    $env:NOOSPHERE_PARENT_SUITE = '1'
    $Command = @('scripts/test.ps1')
    if ($Browser) { $Command += '-Browser' }
    if ($Rust) { $Command += '-Rust' }
    if ($LiveRuntimeInstall) { $Command += '-LiveRuntimeInstall' }
    if ($PackagedRoot) { $Command += @('-PackagedRoot', [IO.Path]::GetFullPath($PackagedRoot)) }
    $Receipt = & $Node $Check begin $Fresh.ToString() @Command
    if ($LASTEXITCODE) { $Receipt = $null; throw 'Could not record local inputs' }
    if ($Receipt -eq 'hit') { Write-Host 'Reusing verified local tests. Use -Fresh to repeat.'; return }
  }
  if ($BuiltFrontendManifest) {
    $Build = Get-Content -LiteralPath $BuiltFrontendManifest -Raw | ConvertFrom-Json
    $Source = Get-NoosphereSourceIdentity $Root
    if (!$env:GITHUB_ACTIONS -or $Source.dirty -or $Build.source_dirty -ne $false -or
      $Build.source_revision -ne $Source.revision -or $Build.source_fingerprint -ne $Source.fingerprint -or
      $Build.target -ne 'windows-x64' -or $Build.version -ne (Get-NoosphereVersion $Root) -or
      $Build.frontend_sha256 -ne (Get-NoosphereFrontendHash $Root)) { throw 'Frontend package inputs differ' }
    Write-Host 'Using the verified frontend from this Windows packaging job'
  } else {
    Invoke-NoosphereCommand (Resolve-NoosphereCommand 'npm') @('run', 'build') $Frontend
  }
  $Tests = @(Get-ChildItem -LiteralPath (Join-Path $Frontend 'tests') -Filter '*.test.mjs' |
    ForEach-Object { $_.FullName })
  if (-not $Tests) { throw 'Frontend test files were not found.' }
  Invoke-NoosphereCommand $Node (@('--test') + $Tests) $Frontend
  # The WASI fixtures compile a fresh toolchain cache under a strict deadline.
  # Serialize test packages to avoid contention between independent compilers.
  Invoke-NoosphereCommand $Go @('test', '-p', '1', '-count=1', './...') $Backend
  Invoke-NoosphereCommand $Go @('vet', './...') $Backend
  Invoke-NoosphereCommand $Go @('build', './...') $Backend
  Invoke-NoosphereCommand $Python @('-B', (Join-Path $PSScriptRoot 'verify-grammars.py')) $PythonSource
  if (Get-ChildItem -LiteralPath $PythonSource -File -Filter 'test_*.py' | Select-Object -First 1) {
    Invoke-NoosphereCommand $Python @('-m', 'unittest', 'discover', '-s', '.', '-p', 'test_*.py') $PythonSource
  }
  if ($Browser) { Invoke-NoosphereCommand $Node @((Join-Path $PSScriptRoot 'verify-browser.cjs')) $Frontend }
  if ($Rust) {
    $env:NOOSPHERE_TEST_GO = $Go
    $Cargo = Resolve-NoosphereCommand 'cargo'
    $RustArgs = @('test', '--locked', '--lib')
    if ($LiveRuntimeInstall) { $RustArgs += @('--features', 'live-runtime-install') }
    Invoke-NoosphereCommand $Cargo $RustArgs (Join-Path $Root 'desktop/src-tauri')
  }
  if ($PackagedRoot) {
    Invoke-NoosphereCommand $Node @((Join-Path $PSScriptRoot 'verify-desktop.cjs'), [IO.Path]::GetFullPath($PackagedRoot)) $Root
  }
  $Result = 0
} finally {
  $env:TEMP = $Previous.TEMP
  $env:TMP = $Previous.TMP
  $env:TMPDIR = $Previous.TMPDIR
  $env:NOOSPHERE_TEST_GO = $Previous.NOOSPHERE_TEST_GO
  if ($Receipt -and $Receipt -ne 'hit') {
    & $Node $Check finish $Receipt $Result
    if ($LASTEXITCODE) { Write-Warning 'Local result not cached' }
  }
  $env:NOOSPHERE_CHECK_GO, $env:NOOSPHERE_CHECK_PYTHON, $env:NOOSPHERE_CHECK_CARGO, $env:NOOSPHERE_PARENT_SUITE = $OldTools
  $env:GOTOOLCHAIN = $Previous.GOTOOLCHAIN
}
