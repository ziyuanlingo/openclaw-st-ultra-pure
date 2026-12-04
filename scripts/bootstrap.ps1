$ForwardArgs = @($args)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$PortableNodeDir = Join-Path $RepoRoot 'runtime\node'
$PortableNodeExe = Join-Path $PortableNodeDir 'node.exe'
$TargetNodeVersion = 'v24.23.0'

# Exact OpenClaw 2026.12.1 engine requirement: >=24.16.0 <25 || >=26.1.0 (excludes v25.x, v26.0.x, and <=26 pre-releases)
function Test-NodeCompatible([string]$ExePath) {
  try {
    $ver = (& $ExePath -v 2>$null).Trim()
    if ($ver -match '^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$') {
      $maj = [int]$Matches[1]
      $min = [int]$Matches[2]
      $pre = $Matches[4]
      if ($pre -and $maj -le 26) {
        return $false
      }
      if (($maj -eq 24 -and $min -ge 16) -or ($maj -eq 26 -and $min -ge 1) -or ($maj -ge 27)) {
        return $true
      }
    }
  } catch {}
  return $false
}

function Resolve-BootstrapCurlProxyArgs([string[]]$CliArgs) {
  $hasCliProxy = $false
  $rawProxy = ''
  if ($CliArgs -and $CliArgs.Count -gt 0) {
    for ($i = 0; $i -lt $CliArgs.Count; $i++) {
      $a = $CliArgs[$i]
      if ($a -eq '--') { break }
      if ($a -like '--proxy=*') {
        $hasCliProxy = $true
        $rawProxy = $a.Substring(8).Trim()
      } elseif ($a -eq '--proxy') {
        if (($i + 1) -ge $CliArgs.Count) {
          throw 'Missing value for CLI option --proxy'
        }
        $hasCliProxy = $true
        $i++
        $rawProxy = $CliArgs[$i].Trim()
      }
    }
  }

  if ($hasCliProxy) {
    if (-not $rawProxy -or $rawProxy -match '^(?i)(none|direct|off|false)$') {
      return @('--noproxy', '*')
    }
    if ($rawProxy -notmatch '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
      $rawProxy = "http://$rawProxy"
    }
    if ($rawProxy -notmatch '^(?i)https?://') {
      throw "Unsupported proxy scheme in `"$rawProxy`": OpenClaw requires http://, https://, or `"none`"."
    }
    return @('--proxy', $rawProxy)
  }

  $envProxy = ''
  foreach ($candidate in @($env:HTTPS_PROXY, $env:HTTP_PROXY)) {
    if ($candidate -and $candidate.Trim()) {
      $envProxy = $candidate.Trim()
      break
    }
  }
  if ($envProxy) {
    if ($envProxy -match '^(?i)(none|direct|off|false)$') {
      return @('--noproxy', '*')
    }
    if ($envProxy -notmatch '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
      $envProxy = "http://$envProxy"
    }
    if ($envProxy -match '^(?i)https?://') {
      return @('--proxy', $envProxy)
    }
  }
  return @()
}

$SelectedNode = $null
if (Test-Path -LiteralPath $PortableNodeExe) {
  if (Test-NodeCompatible $PortableNodeExe) {
    $SelectedNode = $PortableNodeExe
  }
}

if (-not $SelectedNode) {
  $sysNode = Get-Command node -ErrorAction SilentlyContinue
  if ($sysNode -and (Test-NodeCompatible $sysNode.Source)) {
    $SelectedNode = $sysNode.Source
  }
}

if (-not $SelectedNode) {
  $arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
  if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arch = 'arm64' }
  $zipName = "node-$TargetNodeVersion-win-$arch.zip"
  $url = "https://nodejs.org/dist/$TargetNodeVersion/$zipName"
  $shaUrl = "https://nodejs.org/dist/$TargetNodeVersion/SHASUMS256.txt"
  $runtimeBase = Join-Path $RepoRoot 'runtime'
  [System.IO.Directory]::CreateDirectory($runtimeBase) | Out-Null
  $zipPath = Join-Path $runtimeBase $zipName
  $shaFile = Join-Path $runtimeBase 'SHASUMS256.txt'
  $sysCurl = Join-Path $env:SystemRoot 'System32\curl.exe'
  $curlExe = if (Test-Path -LiteralPath $sysCurl) { $sysCurl } else { 'curl.exe' }
  $curlProxyArgs = @(Resolve-BootstrapCurlProxyArgs $ForwardArgs)

  Write-Host "[Bootstrap] OpenClaw requires Node.js >=24.16.0 <25 || >=26.1.0." -ForegroundColor Cyan
  Write-Host "[Bootstrap] Downloading portable Node.js $TargetNodeVersion ($arch) into ./runtime/node ..." -ForegroundColor Cyan
  & $curlExe -fL --retry 3 @curlProxyArgs -o $zipPath $url
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to download portable Node.js from $url"
  }

  Write-Host "[Bootstrap] Verifying official Node.js SHA-256 checksum ..." -ForegroundColor Cyan
  & $curlExe -fsSL --retry 3 @curlProxyArgs -o $shaFile $shaUrl
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $shaFile)) {
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    throw "Failed to download official checksum file from $shaUrl"
  }
  $expectedHash = $null
  foreach ($line in (Get-Content -LiteralPath $shaFile -Encoding UTF8)) {
    if ($line -match '^([0-9a-fA-F]{64})\s+\*?(\S+)$' -and $Matches[2] -eq $zipName) {
      $expectedHash = $Matches[1].ToLowerInvariant()
      break
    }
  }
  Remove-Item -LiteralPath $shaFile -Force -ErrorAction SilentlyContinue
  if (-not $expectedHash) {
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    throw "Could not find official SHA-256 entry for $zipName in $shaUrl"
  }
  $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) {
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    throw "SHA-256 verification failed for $zipName! Expected $expectedHash, got $actualHash"
  }
  Write-Host "[Bootstrap] SHA-256 verified OK ($actualHash)." -ForegroundColor Green

  $extractTmp = Join-Path $runtimeBase '_extract_tmp'
  if (Test-Path -LiteralPath $extractTmp) { Remove-Item -LiteralPath $extractTmp -Recurse -Force }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractTmp)
  $innerFolder = Join-Path $extractTmp "node-$TargetNodeVersion-win-$arch"
  if (Test-Path -LiteralPath $PortableNodeDir) { Remove-Item -LiteralPath $PortableNodeDir -Recurse -Force }
  [System.IO.Directory]::Move($innerFolder, $PortableNodeDir)
  Remove-Item -LiteralPath $extractTmp -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
  $SelectedNode = $PortableNodeExe
  Write-Host "[Bootstrap] Portable Node.js ready: $(& $SelectedNode -v)" -ForegroundColor Green
}

$env:PATH = "$(Split-Path -Parent $SelectedNode);$env:PATH"
if ($ForwardArgs -and $ForwardArgs.Count -gt 0) {
  & $SelectedNode (Join-Path $PSScriptRoot 'setup.mjs') @ForwardArgs
} else {
  & $SelectedNode (Join-Path $PSScriptRoot 'setup.mjs')
}
exit $LASTEXITCODE
