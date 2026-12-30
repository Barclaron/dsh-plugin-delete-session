#Requires -Version 5.1
<#
.SYNOPSIS
  Contract test for install.ps1's path-adaptive install and repair.

.DESCRIPTION
  Runs the real installer against throwaway profiles that reproduce every
  profile-manifest shape it must edit, and checks the resulting manifest parses
  and says what was intended. The installer is always run as a child process
  because its failure paths exit the process.

  One scenario per shape:

    fresh        no `dependencies` block at all;
    appended     a `dependencies` block that already holds another package;
    stale-link   the failure this script exists for — a `link:` left pointing at
                 a folder the package has since moved away from;
    empty        empty `dependencies` and empty `bundles` containers.

  Run it with:  powershell -NoProfile -File .\test\install.test.ps1
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent (Resolve-Path -LiteralPath $PSCommandPath).Path
$installer = Join-Path (Split-Path -Parent $here) 'install.ps1'
$packageName = 'dsh-plugin-delete-session'
$pluginDirectory = (Split-Path -Parent $here)
$expectedSpecifier = 'link:' + $pluginDirectory.Replace('\', '/')

$root = Join-Path ([System.IO.Path]::GetTempPath()) ("dsh-install-test-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$failures = 0

# The assertions write to the host and count failures; they must never emit a
# value, or their booleans would join a caller's return value.
function Assert-Equal {
  param($Actual, $Expected, [string] $What)
  if ($Actual -ne $Expected) {
    Write-Host "    FAIL $What`: expected '$Expected', got '$Actual'"
    $script:failures++
  }
}

function Assert-True {
  param([bool] $Condition, [string] $What)
  if (-not $Condition) {
    Write-Host "    FAIL $What"
    $script:failures++
  }
}

<#
.SYNOPSIS
  Run the installer as a child process and capture everything it says.

.DESCRIPTION
  A refused install writes its reason to stderr, which Windows PowerShell would
  otherwise turn into a terminating error under $ErrorActionPreference = 'Stop';
  a refusal is a result this test asserts on, not a failure of the test.
#>
function Invoke-Installer {
  param([string[]] $Arguments)
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $lines = & powershell -NoProfile -ExecutionPolicy Bypass -File $installer @Arguments 2>&1
    return [pscustomobject]@{ Output = @($lines); Code = $LASTEXITCODE }
  } finally {
    $ErrorActionPreference = $previous
  }
}

<#
.SYNOPSIS
  Lay out one throwaway profile and run the installer over it.
#>
function Invoke-Scenario {
  param(
    [Parameter(Mandatory)][string] $Name,
    [Parameter(Mandatory)][string] $Manifest,
    [string[]] $ExtraArguments = @()
  )

  $profileDirectory = Join-Path (Join-Path (Join-Path $root 'profiles') $Name) ''
  New-Item -ItemType Directory -Path $profileDirectory -Force | Out-Null
  $manifestPath = Join-Path $profileDirectory 'package.json'
  Set-Content -LiteralPath $manifestPath -Value $Manifest -Encoding UTF8 -NoNewline

  Write-Host "  scenario: $Name"
  $arguments = @('-DshHome', $root, '-Profile', $Name, '-SkipInstall') + $ExtraArguments
  $run = Invoke-Installer -Arguments $arguments
  $run.Output | ForEach-Object { Write-Host "    | $_" }
  $code = $run.Code

  $result = $null
  try {
    $result = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  } catch {
    Assert-True $false "the manifest is still valid JSON after the edit ($($_.Exception.Message))"
    return $null
  }

  Assert-Equal $code 0 'the installer succeeds'
  $dependencies = $result.PSObject.Properties['dependencies']
  $actual = if ($dependencies) { $dependencies.Value.PSObject.Properties[$packageName].Value } else { $null }
  Assert-Equal $actual $expectedSpecifier 'the dependency points at this package''s current folder'

  $bundles = @($result.dsh.profile.bundles)
  Assert-True ($bundles -contains $packageName) 'the bundle list contains the package'
  return [pscustomobject]@{ Manifest = $result; Bundles = $bundles; Path = $manifestPath }
}

try {
  Write-Host ''
  Write-Host 'install.ps1 contract test'
  Write-Host "  plugin: $pluginDirectory"
  Write-Host ''

  # 1. No `dependencies` block at all: one must be created around the entry.
  $fresh = Invoke-Scenario -Name 'fresh' -Manifest @'
{
  "name": "dsh-profile-fresh",
  "private": true,
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app"
      ]
    }
  }
}
'@
  if ($fresh) {
    Assert-Equal $fresh.Bundles.Count 3 'the existing bundles are preserved'
    Assert-Equal $fresh.Bundles[0] '@deepseek-ai/dsh-base' 'bundle order is preserved'
  }

  # 2. A populated `dependencies` block: the new entry must join it, not replace it.
  $appended = Invoke-Scenario -Name 'appended' -Manifest @'
{
  "name": "dsh-profile-appended",
  "private": true,
  "dependencies": {
    "some-other-plugin": "link:D:/somewhere/else"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base"
      ]
    }
  }
}
'@
  if ($appended) {
    Assert-Equal $appended.Manifest.dependencies.'some-other-plugin' 'link:D:/somewhere/else' 'the other dependency survives'
    Assert-Equal $appended.Bundles.Count 2 'the bundle entry was appended'
  }

  # 3. The regression this installer exists for: a stale absolute link.
  $stale = Invoke-Scenario -Name 'stale-link' -Manifest @'
{
  "name": "dsh-profile-stale",
  "private": true,
  "dependencies": {
    "dsh-plugin-delete-session": "link:C:/old/location/dsh-plugin-delete-session"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "dsh-plugin-delete-session"
      ]
    }
  }
}
'@
  if ($stale) {
    Assert-Equal $stale.Bundles.Count 2 'an already-listed bundle is not duplicated'
  }

  # 4. Empty containers must stay valid JSON.
  $empty = Invoke-Scenario -Name 'empty' -Manifest @'
{
  "name": "dsh-profile-empty",
  "private": true,
  "dependencies": {},
  "dsh": {
    "profile": {
      "bundles": []
    }
  }
}
'@
  if ($empty) {
    Assert-Equal $empty.Bundles.Count 1 'the empty bundle list gains exactly one entry'
  }

  # 5. A profile with no bundle list at all is refused instead of half-edited.
  $profileDirectory = Join-Path (Join-Path (Join-Path $root 'profiles') 'no-bundles') ''
  New-Item -ItemType Directory -Path $profileDirectory -Force | Out-Null
  $manifestPath = Join-Path $profileDirectory 'package.json'
  $untouched = '{ "name": "dsh-profile-nobundles", "private": true }'
  Set-Content -LiteralPath $manifestPath -Value $untouched -Encoding UTF8 -NoNewline
  Write-Host '  scenario: no-bundles'
  $run = Invoke-Installer -Arguments @('-DshHome', $root, '-Profile', 'no-bundles', '-SkipInstall')
  $run.Output | ForEach-Object { Write-Host "    | $_" }
  Assert-True ($run.Code -ne 0) 'a profile without a bundle list fails loudly'
  Assert-Equal (Get-Content -LiteralPath $manifestPath -Raw) $untouched 'a refused install leaves the manifest byte-identical'

  Write-Host ''
  if ($failures -eq 0) {
    Write-Host 'PASS: all installer scenarios hold.'
    exit 0
  }
  Write-Host "FAIL: $failures assertion(s) failed."
  exit 1
} finally {
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
