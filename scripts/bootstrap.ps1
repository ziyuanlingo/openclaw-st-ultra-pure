$ForwardArgs = @($args)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$PortableNodeDir = [System.IO.Path]::Combine($RepoRoot, 'runtime', 'node')
$PortableNodeExe = [System.IO.Path]::Combine($PortableNodeDir, 'node.exe')
$TargetNodeVersion = 'v24.23.0'

# Exact OpenClaw 2026.12+ engine requirement: >=24.16.0 <25 || >=26.1.0 (excludes v25.x, v26.0.x, and pre-releases)
function Test-NodeCompatible([string]$ExePath) {
  try {
    if (-not [System.IO.File]::Exists($ExePath)) { return $false }
    $ver = (& $ExePath -v 2>$null)
    if ($null -eq $ver) { return $false }
    $verStr = ([string]$ver).Trim()
    if ($verStr -match '^v(\d+)\.(\d+)\.(\d+)$') {
      $maj = [int]$Matches[1]
      $min = [int]$Matches[2]
      if (($maj -eq 24 -and $min -ge 16) -or ($maj -eq 26 -and $min -ge 1) -or ($maj -gt 26)) {
        return $true
      }
    }
  } catch {}
  return $false
}

function Resolve-BootstrapProxy([object[]]$CliArgs) {
  $cliProxy = $null
  for ($i = 0; $i -lt $CliArgs.Count; $i++) {
    $a = [string]$CliArgs[$i]
    if ($a -eq '--') { continue }
    if ($a.StartsWith('--proxy=')) {
      $cliProxy = $a.Substring(8).Trim()
    } elseif ($a -eq '--proxy' -and ($i + 1) -lt $CliArgs.Count) {
      $cliProxy = ([string]$CliArgs[$i + 1]).Trim()
      $i++
    }
  }
  if ($null -ne $cliProxy) {
    if ($cliProxy -ieq 'none' -or $cliProxy -ieq 'direct' -or $cliProxy -eq '') { return 'none' }
    if ($cliProxy -notmatch '^[a-zA-Z][a-zA-Z0-9+.-]*://') { return "http://$cliProxy" }
    return $cliProxy
  }
  $envP = ($env:HTTPS_PROXY, $env:HTTP_PROXY | Where-Object { $_ -and $_ -notmatch '^socks' } | Select-Object -First 1)
  if ($envP) {
    $envStr = ([string]$envP).Trim()
    if ($envStr -notmatch '^[a-zA-Z][a-zA-Z0-9+.-]*://') { return "http://$envStr" }
    return $envStr
  }
  return ''
}

$SelectedNode = $null
if ([System.IO.File]::Exists($PortableNodeExe) -and (Test-NodeCompatible $PortableNodeExe)) {
  $SelectedNode = $PortableNodeExe
}

if (-not $SelectedNode) {
  $sysNode = Get-Command node -ErrorAction SilentlyContinue
  if ($sysNode -and $sysNode.Source -and (Test-NodeCompatible $sysNode.Source)) {
    $SelectedNode = $sysNode.Source
  }
}

if (-not $SelectedNode) {
  $arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
  $rawArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($rawArch -eq 'ARM64') { $arch = 'arm64' }
  $zipName = "node-$TargetNodeVersion-win-$arch.zip"
  $url = "https://nodejs.org/dist/$TargetNodeVersion/$zipName"
  $shaUrl = "https://nodejs.org/dist/$TargetNodeVersion/SHASUMS256.txt"
  $runtimeBase = [System.IO.Path]::Combine($RepoRoot, 'runtime')
  [void][System.IO.Directory]::CreateDirectory($runtimeBase)
  $zipPath = [System.IO.Path]::Combine($runtimeBase, $zipName)
  $shaFile = [System.IO.Path]::Combine($runtimeBase, 'SHASUMS256.txt')

  $bootProxy = Resolve-BootstrapProxy $ForwardArgs
  $curlProxyArgs = @()
  if ($bootProxy -eq 'none') {
    $curlProxyArgs = @('--noproxy', '*')
  } elseif ($bootProxy) {
    $curlProxyArgs = @('--proxy', $bootProxy)
  }

  $extractTmp = [System.IO.Path]::Combine($runtimeBase, '_extract_tmp')
  try {
    Write-Host '[Bootstrap] OpenClaw requires Node.js >=24.16.0 <25 || >=26.1.0.' -ForegroundColor Cyan
    Write-Host "[Bootstrap] Downloading portable Node.js $TargetNodeVersion ($arch) into ./runtime/node ..." -ForegroundColor Cyan
    & curl.exe -fL --connect-timeout 20 --retry 3 --retry-delay 2 @curlProxyArgs -o $zipPath $url
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to download portable Node.js from $url"
    }

    Write-Host '[Bootstrap] Verifying official Node.js SHA-256 checksum ...' -ForegroundColor Cyan
    & curl.exe -fsSL --connect-timeout 20 --retry 3 --retry-delay 2 @curlProxyArgs -o $shaFile $shaUrl
    if ($LASTEXITCODE -ne 0 -or -not [System.IO.File]::Exists($shaFile)) {
      throw "Failed to download official checksum file from $shaUrl"
    }
    $expectedHash = $null
    foreach ($line in [System.IO.File]::ReadAllLines($shaFile, [System.Text.Encoding]::UTF8)) {
      if ($line -match '^([0-9a-fA-F]{64})\s+\*?(\S+)$' -and $Matches[2] -eq $zipName) {
        $expectedHash = $Matches[1].ToLowerInvariant()
        break
      }
    }
    if (-not $expectedHash) {
      throw "Could not find official SHA-256 entry for $zipName in $shaUrl"
    }
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
      $stream = [System.IO.File]::OpenRead($zipPath)
      try {
        $actualHash = ([System.BitConverter]::ToString($sha256.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
      } finally {
        $stream.Dispose()
      }
    } finally {
      $sha256.Dispose()
    }
    if ($actualHash -ne $expectedHash) {
      throw "SHA-256 verification failed for $zipName! Expected $expectedHash, got $actualHash"
    }
    Write-Host "[Bootstrap] SHA-256 verified OK ($actualHash)." -ForegroundColor Green

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if ([System.IO.Directory]::Exists($extractTmp)) { [System.IO.Directory]::Delete($extractTmp, $true) }
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractTmp)
    $innerFolder = [System.IO.Path]::Combine($extractTmp, "node-$TargetNodeVersion-win-$arch")
    if ([System.IO.Directory]::Exists($PortableNodeDir)) { [System.IO.Directory]::Delete($PortableNodeDir, $true) }
    [System.IO.Directory]::Move($innerFolder, $PortableNodeDir)
    $SelectedNode = $PortableNodeExe
    Write-Host "[Bootstrap] Portable Node.js ready: $(& $SelectedNode -v)" -ForegroundColor Green
  } finally {
    if ([System.IO.Directory]::Exists($extractTmp)) { [System.IO.Directory]::Delete($extractTmp, $true) }
    if ([System.IO.File]::Exists($shaFile)) { [System.IO.File]::Delete($shaFile) }
    if ([System.IO.File]::Exists($zipPath)) { [System.IO.File]::Delete($zipPath) }
  }
}

$nodeDir = [System.IO.Path]::GetDirectoryName($SelectedNode)
$env:PATH = "$nodeDir;$env:PATH"
$setupMjs = [System.IO.Path]::Combine($PSScriptRoot, 'setup.mjs')
& $SelectedNode $setupMjs @ForwardArgs
exit $LASTEXITCODE
