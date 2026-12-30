#Requires -Version 5.1
<#
.SYNOPSIS
  Install or repair dsh-plugin-delete-session in a DeepSeek Harness profile,
  adapting to wherever this package and the running harness actually live.

.DESCRIPTION
  Nothing here is pinned to one machine. Every path is discovered:

    * the plugin directory is the directory holding this script;
    * the profile comes from the harness's own environment
      ($env:DSH_HOME, $env:DSH_PROFILE, $env:DSH_PROFILE_DIR);
    * the bundled Node and pnpm come from the running harness installation,
      found through the running process (or -InstallRoot).

  The profile records the plugin as a `link:` dependency, and a `link:` target is
  an absolute path — so moving this folder breaks the installation, which is the
  one failure this script repairs. Re-running it rewrites the dependency to the
  current location, refreshes the package link and leaves the rest of the
  profile byte-for-byte alone.

.PARAMETER Profile
  Profile to install into. Defaults to $env:DSH_PROFILE, then "desktop".

.PARAMETER DshHome
  Harness home holding `profiles`. Defaults to $env:DSH_HOME, then ~/.dsh.

.PARAMETER InstallRoot
  DeepSeek Harness installation directory (the one holding `resources\runtime`).
  Discovered automatically when omitted.

.PARAMETER DryRun
  Report what would change without writing anything or running pnpm.

.PARAMETER SkipInstall
  Edit the profile manifest, but do not run pnpm. Use it to prepare a profile
  whose packages are installed later.

.EXAMPLE
  powershell -NoProfile -File .\install.ps1

.EXAMPLE
  # See what a web-profile install would change, without touching anything.
  powershell -NoProfile -File .\install.ps1 -Profile web -DryRun
#>
[CmdletBinding()]
param(
  [string] $Profile,
  [string] $DshHome,
  [string] $InstallRoot,
  [switch] $DryRun,
  [switch] $SkipInstall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$PackageName = 'dsh-plugin-delete-session'
$script:Changes = New-Object System.Collections.Generic.List[string]

function Write-Line {
  param([string] $Message = '')
  Write-Host $Message
}

function Write-Change {
  param([string] $Message)
  $script:Changes.Add($Message) | Out-Null
  Write-Host "  * $Message"
}

function Write-Utf8NoBom {
  param([Parameter(Mandatory)][string] $Path, [Parameter(Mandatory)][string] $Text)
  $encoding = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Text, $encoding)
}

#region path discovery

<#
.SYNOPSIS
  The directory holding this script, i.e. the package being installed.
#>
function Resolve-PluginDirectory {
  $scriptPath = $PSCommandPath
  if (-not $scriptPath) { $scriptPath = $MyInvocation.MyCommand.Path }
  if (-not $scriptPath) { throw 'cannot determine this script''s own path' }
  $directory = Split-Path -Parent (Resolve-Path -LiteralPath $scriptPath).Path
  $manifest = Join-Path $directory 'package.json'
  if (-not (Test-Path -LiteralPath $manifest)) {
    throw "no package.json beside this script; run it from inside the plugin folder ($directory)"
  }
  $declared = (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).name
  if ($declared -ne $PackageName) {
    throw "package.json beside this script declares '$declared', expected '$PackageName'"
  }
  return $directory
}

<#
.SYNOPSIS
  The harness home, preferring the harness's own environment over the default.
#>
function Resolve-HarnessHome {
  param([string] $Explicit)
  if ($Explicit) {
    if (-not (Test-Path -LiteralPath $Explicit)) { throw "DSH home not found: $Explicit" }
    return (Resolve-Path -LiteralPath $Explicit).Path
  }
  if ($env:DSH_HOME) { return (Resolve-Path -LiteralPath $env:DSH_HOME).Path }
  return (Join-Path $HOME '.dsh')
}

<#
.SYNOPSIS
  The profile name: explicit, then the running harness's own, then desktop.
#>
function Resolve-ProfileName {
  param([string] $Explicit)
  if ($Explicit) { return $Explicit }
  if ($env:DSH_PROFILE) { return $env:DSH_PROFILE }
  return 'desktop'
}

<#
.SYNOPSIS
  The profile directory, preferring the harness's own reported path.

.DESCRIPTION
  $env:DSH_PROFILE_DIR is trusted only when it belongs to the profile actually
  being installed into and lives under the resolved harness home, so a stale
  variable cannot redirect the install somewhere else.
#>
function Resolve-ProfileDirectory {
  param(
    [Parameter(Mandatory)][string] $HarnessHome,
    [Parameter(Mandatory)][string] $Name
  )
  if ($Name -match '[\\/]' -or $Name -eq '.' -or $Name -eq '..') {
    throw "invalid profile name: $Name"
  }
  $under = Join-Path (Join-Path $HarnessHome 'profiles') $Name
  $reported = $env:DSH_PROFILE_DIR
  if ($reported -and $env:DSH_PROFILE -eq $Name -and (Test-Path -LiteralPath $reported)) {
    $resolved = (Resolve-Path -LiteralPath $reported).Path
    $prefix = (Join-Path $HarnessHome 'profiles').TrimEnd([char[]]@('\', '/')) + [System.IO.Path]::DirectorySeparatorChar
    if ($resolved.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and (Split-Path -Leaf $resolved) -eq $Name) { return $resolved }
  }
  return $under
}

<#
.SYNOPSIS
  The harness installation directory, or $null when it cannot be found.

.DESCRIPTION
  Tried in order: an explicit -InstallRoot, the variable the runtime's own `node`
  shim uses, and the command line of the running desktop process. Nothing is
  assumed about a drive letter or a folder name.
#>
function Resolve-InstallRoot {
  param([string] $Explicit)
  if ($Explicit) {
    if (-not (Test-Path -LiteralPath $Explicit)) { throw "install directory not found: $Explicit" }
    return (Resolve-Path -LiteralPath $Explicit).Path
  }

  $fromShim = $env:DSH_DESKTOP_NODE_EXECUTABLE
  if ($fromShim -and (Test-Path -LiteralPath $fromShim)) { return (Split-Path -Parent (Resolve-Path -LiteralPath $fromShim).Path) }

  try {
    $running = Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction Stop |
      Where-Object { $_.CommandLine -like '*dsh-desktop-host*' } |
      Select-Object -First 1
    if ($running) {
      $match = [regex]::Match($running.CommandLine, '"([^"]*DeepSeek Harness\.exe)"')
      if ($match.Success -and (Test-Path -LiteralPath $match.Groups[1].Value)) {
        return (Split-Path -Parent (Resolve-Path -LiteralPath $match.Groups[1].Value).Path)
      }
    }
  } catch {
    # A harness that is not running is not an error; fall through to the PATH.
  }

  return $null
}

<#
.SYNOPSIS
  The pnpm invocation to use, preferring the harness's own bundled pair.
#>
function Resolve-Pnpm {
  param([string] $Root)
  if ($Root) {
    $node = Join-Path $Root 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
    $pnpm = Join-Path $Root 'resources\runtime\pnpm\bin\pnpm.mjs'
    if ((Test-Path -LiteralPath $node) -and (Test-Path -LiteralPath $pnpm)) {
      return [pscustomobject]@{ Node = $node; Script = $pnpm; Label = "bundled in $Root" }
    }
  }
  $onPath = Get-Command pnpm -ErrorAction SilentlyContinue
  if ($onPath) {
    return [pscustomobject]@{ Node = $null; Script = $onPath.Source; Label = "on PATH ($($onPath.Source))" }
  }
  return $null
}

#endregion

#region manifest editing

<#
.SYNOPSIS
  Read one property that may be absent, without tripping StrictMode.
#>
function Get-Property {
  param($Object, [string] $Name)
  if ($null -eq $Object) { return $null }
  $property = $Object.PSObject.Properties[$Name]
  if ($null -eq $property) { return $null }
  return $property.Value
}

<#
.SYNOPSIS
  True when a quoted JSON string appears in a text fragment.
#>
function Test-QuotedValue {
  param([string] $Text, [string] $Value)
  return [regex]::IsMatch($Text, '"' + [regex]::Escape($Value) + '"')
}

<#
.SYNOPSIS
  Replace one substring by exact span, so no replacement text is ever re-read as
  a pattern.
#>
function Replace-Span {
  param([string] $Text, [int] $Index, [int] $Length, [string] $Value)
  return $Text.Substring(0, $Index) + $Value + $Text.Substring($Index + $Length)
}

<#
.SYNOPSIS
  The whitespace indenting the line that contains a given offset.
#>
function Get-LineIndent {
  param([string] $Text, [int] $Offset)
  $lineStart = $Text.LastIndexOf("`n", [Math]::Max($Offset - 1, 0)) + 1
  $prefix = $Text.Substring($lineStart, $Offset - $lineStart)
  return ([regex]::Match($prefix, '^[ \t]*')).Value
}

<#
.SYNOPSIS
  The whole body of an object or array that opens at a given brace, matched to
  its own closer. Used only to decide whether a container is empty.
#>
function Test-ContainerEmpty {
  param([string] $AfterOpen, [char] $Open, [char] $Close)
  $depth = 1
  $index = 0
  $inString = $false
  while ($index -lt $AfterOpen.Length) {
    $character = $AfterOpen[$index]
    if ($inString) {
      if ($character -eq '\') { $index += 2; continue }
      if ($character -eq '"') { $inString = $false }
    } elseif ($character -eq '"') {
      $inString = $true
    } elseif ($character -eq $Open) {
      $depth++
    } elseif ($character -eq $Close) {
      $depth--
      if ($depth -eq 0) { return ($AfterOpen.Substring(0, $index).Trim().Length -eq 0) }
    }
    $index++
  }
  throw "unbalanced '$Open' in the profile manifest"
}

<#
.SYNOPSIS
  Point the profile's dependency at this package's current directory and make
  sure the profile's bundle list contains it.

.DESCRIPTION
  The edit is deliberately narrow: the existing dependency value (or the one
  insertion point that needs one) and the bundle list's closing bracket are the
  only spans touched, so the rest of the manifest keeps its exact formatting.
  The result is parsed and re-checked before it is written; a shape this script
  cannot edit safely fails loudly instead of producing a broken profile.

  @returns the manifest text that should be written.
#>
function Update-ProfileManifest {
  param(
    [Parameter(Mandatory)][string] $Text,
    [Parameter(Mandatory)][string] $Directory
  )

  $newline = if ($Text.Contains("`r`n")) { "`r`n" } else { "`n" }
  $specifier = 'link:' + $Directory.Replace('\', '/')
  $quotedSpecifier = '"' + $specifier + '"'

  # --- the dependency entry -------------------------------------------------
  $dependencyPattern = '("' + [regex]::Escape($PackageName) + '"\s*:\s*)"(?:[^"\\]|\\.)*"'
  $dependencyMatch = [regex]::Match($Text, $dependencyPattern)
  if ($dependencyMatch.Success) {
    $valueGroup = $dependencyMatch.Groups[1]
    $valueIndex = $dependencyMatch.Index + $valueGroup.Length
    $valueLength = $dependencyMatch.Length - $valueGroup.Length
    $Text = Replace-Span -Text $Text -Index $valueIndex -Length $valueLength -Value $quotedSpecifier
    Write-Change "dependency dsh-plugin-delete-session -> $specifier"
  } else {
    $entryIndent = $null
    $dependencyObject = [regex]::Match($Text, '"dependencies"\s*:\s*\{')
    if ($dependencyObject.Success) {
      $afterOpen = $Text.Substring($dependencyObject.Index + $dependencyObject.Length)
      $entryIndent = Get-LineIndent -Text $Text -Offset ($dependencyObject.Index + $dependencyObject.Length)
      $entryIndent = $entryIndent + '  '
      $entry = $newline + $entryIndent + '"' + $PackageName + '": ' + $quotedSpecifier
      if (Test-ContainerEmpty -AfterOpen $afterOpen -Open '{' -Close '}') {
        $entry = $entry + $newline + (Get-LineIndent -Text $Text -Offset $dependencyObject.Index)
      } else {
        $entry = $entry + ','
      }
      $insertAt = $dependencyObject.Index + $dependencyObject.Length
      $Text = $Text.Substring(0, $insertAt) + $entry + $Text.Substring($insertAt)
    } else {
      $rootBrace = $Text.IndexOf('{')
      if ($rootBrace -lt 0) { throw 'the profile manifest has no JSON object' }
      $rootIndent = Get-LineIndent -Text $Text -Offset ($rootBrace + 1)
      $rootIndent = $rootIndent + '  '
      $block = $newline + $rootIndent + '"dependencies": {' +
        $newline + $rootIndent + '  "' + $PackageName + '": ' + $quotedSpecifier +
        $newline + $rootIndent + '},'
      $Text = $Text.Substring(0, $rootBrace + 1) + $block + $Text.Substring($rootBrace + 1)
    }
    Write-Change "dependency dsh-plugin-delete-session -> $specifier (added)"
  }

  # --- the bundle entry ----------------------------------------------------
  $bundlePattern = '("bundles"\s*:\s*\[)([\s\S]*?)(\r?\n?[ \t]*)(\])'
  $bundleMatch = [regex]::Match($Text, $bundlePattern)
  if (-not $bundleMatch.Success) {
    throw 'the profile manifest has no dsh.profile.bundles list; install through the harness''s own plugin manager instead'
  }
  if (-not (Test-QuotedValue -Text $bundleMatch.Groups[2].Value -Value $PackageName)) {
    $baseIndent = Get-LineIndent -Text $Text -Offset $bundleMatch.Groups[1].Index
    $entryIndent = $baseIndent + '  '
    $existing = [regex]::Matches($bundleMatch.Groups[2].Value, '(?m)^([ \t]*)"')
    if ($existing.Count -gt 0) { $entryIndent = $existing[$existing.Count - 1].Groups[1].Value }
    $body = $bundleMatch.Groups[2].Value.TrimEnd()
    $entry = '"' + $PackageName + '"'
    # Insert at one point only — after the last entry, or right after the opening
    # bracket when the list is empty. No span is ever rebuilt from substrings, so
    # a mismeasured offset cannot duplicate or truncate a line.
    $arrayStart = $bundleMatch.Groups[1].Index + $bundleMatch.Groups[1].Length
    if ($body.Length -eq 0) {
      $bundleInsertAt = $arrayStart
      $bundleInsertion = $newline + $entryIndent + $entry + $newline + $baseIndent
    } else {
      $bundleInsertAt = $arrayStart + $body.Length
      $bundleInsertion = ',' + $newline + $entryIndent + $entry
    }
    $Text = $Text.Substring(0, $bundleInsertAt) + $bundleInsertion + $Text.Substring($bundleInsertAt)
    Write-Change "bundle list gains $PackageName"
  }

  return $Text
}

<#
.SYNOPSIS
  Parse a candidate manifest and prove it says what this script intended.
#>
function Assert-ManifestIsSound {
  param(
    [Parameter(Mandatory)][string] $Text,
    [Parameter(Mandatory)][string] $Specifier,
    [string] $Path = '<candidate>'
  )
  try {
    $parsed = $Text | ConvertFrom-Json
  } catch {
    throw "the edited profile manifest is not valid JSON, so nothing was written: $($_.Exception.Message)"
  }
  $actual = Get-Property (Get-Property $parsed 'dependencies') $PackageName
  if ($actual -ne $Specifier) {
    throw "the edited profile manifest does not record '$Specifier' (found '$actual'); nothing was written"
  }
  $bundles = @(Get-Property (Get-Property (Get-Property $parsed 'dsh') 'profile') 'bundles')
  if ($bundles -notcontains $PackageName) {
    throw "the edited profile manifest does not list '$PackageName' as a bundle; nothing was written"
  }
}

#endregion

#region main

Write-Line 'dsh-plugin-delete-session installer'
Write-Line ''

$pluginDirectory = Resolve-PluginDirectory
$harnessHome = Resolve-HarnessHome -Explicit $DshHome
$profileName = Resolve-ProfileName -Explicit $Profile
$profileDirectory = Resolve-ProfileDirectory -HarnessHome $harnessHome -Name $profileName
$manifestPath = Join-Path $profileDirectory 'package.json'
$specifier = 'link:' + $pluginDirectory.Replace('\', '/')

Write-Line "  plugin    $pluginDirectory"
Write-Line "  harness   $harnessHome"
Write-Line "  profile   $profileName ($profileDirectory)"

if (-not (Test-Path -LiteralPath $manifestPath)) {
  throw "no profile manifest at $manifestPath; let the harness create the '$profileName' profile first"
}

$current = $null
$currentBundles = @()
try {
  $parsedCurrent = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $current = Get-Property (Get-Property $parsedCurrent 'dependencies') $PackageName
  $currentBundles = @(Get-Property (Get-Property (Get-Property $parsedCurrent 'dsh') 'profile') 'bundles')
} catch {
  throw "cannot read $manifestPath as JSON: $($_.Exception.Message)"
}

$linkPath = Join-Path (Join-Path $profileDirectory 'node_modules') $PackageName
$linkTarget = $null
$linkItem = Get-Item -LiteralPath $linkPath -Force -ErrorAction SilentlyContinue
if ($linkItem -and $linkItem.LinkType) {
  $linkTarget = @($linkItem.Target)[0]
}

Write-Line "  recorded  $(if ($current) { $current } else { '<not a dependency>' })"
Write-Line "  linked    $(if ($linkTarget) { $linkTarget } else { '<no package link>' })"
if ($current -and $current -ne $specifier) { Write-Line "  stale     the recorded path is not where this package is now" }
if ($current -and $current -eq $specifier -and ($linkTarget -eq $pluginDirectory)) {
  Write-Line '  already installed from this location'
}
Write-Line ''

$needsManifest = ($current -ne $specifier) -or ($currentBundles -notcontains $PackageName)
$manifestBackup = $null
$installRoot = $null
$pnpm = $null

# Resolve the package toolchain before touching the profile manifest, so a
# missing pnpm fails without leaving a bundle entry that cannot be installed.
if (-not $DryRun -and -not $SkipInstall) {
  $installRoot = Resolve-InstallRoot -Explicit $InstallRoot
  $pnpm = Resolve-Pnpm -Root $installRoot
  if (-not $pnpm) {
    Write-Line 'Could not find pnpm. Install it, or re-run with -InstallRoot pointing at the harness installation.'
    exit 2
  }
}

if ($needsManifest) {
  Write-Line 'Profile manifest:'
  $edited = Update-ProfileManifest -Text (Get-Content -LiteralPath $manifestPath -Raw) -Directory $pluginDirectory
  # A candidate that cannot be proven is never written; keep it for inspection.
  try {
    Assert-ManifestIsSound -Text $edited -Specifier $specifier
  } catch {
    if (-not $DryRun) {
      $candidate = "$manifestPath.candidate"
      Write-Utf8NoBom -Path $candidate -Text $edited
      Write-Line "  the rejected candidate was saved for inspection: $candidate"
    }
    throw
  }
  if ($DryRun) {
    Write-Line '  (dry run: the manifest was not written)'
  } else {
    $manifestBackup = "$manifestPath.bak-$([DateTime]::Now.ToString('yyyyMMdd-HHmmss'))"
    Copy-Item -LiteralPath $manifestPath -Destination $manifestBackup -Force
    Write-Utf8NoBom -Path $manifestPath -Text $edited
    Write-Line "  manifest updated (previous copy: $manifestBackup)"
  }
  Write-Line ''
} else {
  Write-Line 'Profile manifest already records this location and bundle; nothing to edit.'
  Write-Line ''
}

if ($DryRun -or $SkipInstall) {
  if ($SkipInstall -and -not $DryRun) { Write-Line 'Skipping pnpm (-SkipInstall); run it later to materialize the link.' }
} else {
  Write-Line "Materializing the package link with pnpm ($($pnpm.Label)):"
  if ($pnpm.Node) {
    & $pnpm.Node $pnpm.Script install --dir $profileDirectory
  } else {
    & $pnpm.Script install --dir $profileDirectory
  }
  if ($LASTEXITCODE -ne 0) {
    if ($manifestBackup) {
      Copy-Item -LiteralPath $manifestBackup -Destination $manifestPath -Force
      Write-Line "pnpm failed with exit code $LASTEXITCODE; the previous profile manifest was restored."
    } else {
      Write-Line "pnpm failed with exit code $LASTEXITCODE; the profile manifest was not changed by this run."
    }
    exit $LASTEXITCODE
  }
  Write-Line ''
}

# Verify what the harness will actually resolve, asked from the profile
# directory itself — that is the resolution root the loader uses.
$verdict = '<not verified>'
if (-not $DryRun) {
  $toolchain = Resolve-Pnpm -Root (Resolve-InstallRoot -Explicit $InstallRoot)
  if ($toolchain -and $toolchain.Node) {
    $previousLocation = (Get-Location).Path
    try {
      Set-Location -LiteralPath $profileDirectory
      $resolveScript = "console.log(import.meta.resolve('$PackageName'))"
      $resolved = & $toolchain.Node --input-type=module --eval $resolveScript 2>$null
      if ($LASTEXITCODE -eq 0 -and $resolved) { $verdict = @($resolved)[0] }
    } catch {
      $verdict = '<not verified>'
    } finally {
      Set-Location -LiteralPath $previousLocation
    }
  }
  if ($verdict -eq '<not verified>') {
    $linkItem = Get-Item -LiteralPath $linkPath -Force -ErrorAction SilentlyContinue
    if ($linkItem -and $linkItem.LinkType) { $verdict = "package link -> $(@($linkItem.Target)[0])" }
  }
}

Write-Line "Resolves to: $verdict"
Write-Line ''
Write-Line 'Done. Restart DeepSeek Harness so the profile loads the Host half.'
Write-Line 'The browser half is re-read from disk, so a page refresh is enough for client-side changes.'

#endregion
