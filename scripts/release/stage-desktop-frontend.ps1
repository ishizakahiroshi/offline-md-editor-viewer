# stage-desktop-frontend.ps1
# Copies dist/browser/offline-md-editor-viewer.html into the Tauri staging
# directory (apps/desktop/src-tauri/desktop-frontend-dist/) so the desktop
# release build embeds the same single HTML as the browser release.
#
# The only change made to the copy is the meta Content-Security-Policy's
# connect-src. The browser HTML uses connect-src 'none'. In the desktop WebView
# that meta policy applies on top of the Tauri policy (tauri.conf.json), so it
# would block Tauri's own IPC endpoint and push every invoke onto the slower
# postMessage fallback, where file bytes travel as JSON number arrays. The
# desktop copy allows the IPC endpoint only (the same connect-src as
# tauri.conf.json); it still allows no network host.
#
# Prerequisite:
#   scripts/release/build-browser-single-html.ps1 has been run, producing
#   dist/browser/offline-md-editor-viewer.html.
#
# Usage:
#   ./scripts/release/stage-desktop-frontend.ps1
#   (-SourceHtml / -StageDir override the default paths; used by the CI test.)

param(
  [string]$SourceHtml,
  [string]$StageDir
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot  = Resolve-Path (Join-Path $ScriptDir '..\..')

$Source = if ($SourceHtml) { $SourceHtml } else { Join-Path $RepoRoot 'dist\browser\offline-md-editor-viewer.html' }
if (-not $StageDir) { $StageDir = Join-Path $RepoRoot 'apps\desktop\src-tauri\desktop-frontend-dist' }

$BrowserConnectSrc = "connect-src 'none';"
$DesktopConnectSrc = 'connect-src ipc: http://ipc.localhost;'

if (-not (Test-Path -LiteralPath $Source)) {
  throw "Source HTML not found: $Source. Run scripts/release/build-browser-single-html.ps1 first."
}

$html = [System.IO.File]::ReadAllText($Source, [System.Text.UTF8Encoding]::new($false))
$metaPattern = '<meta http-equiv="Content-Security-Policy" content="[^"]*">'
$metaMatches = [regex]::Matches($html, $metaPattern)
if ($metaMatches.Count -ne 1) {
  throw "Expected exactly one Content-Security-Policy meta in $Source, found $($metaMatches.Count)."
}
$meta = $metaMatches[0].Value
$occurrences = ([regex]::Matches($meta, [regex]::Escape($BrowserConnectSrc))).Count
if ($occurrences -ne 1) {
  throw "Expected the CSP meta to contain ""$BrowserConnectSrc"" once, found $occurrences."
}
$desktopMeta = $meta.Replace($BrowserConnectSrc, $DesktopConnectSrc)
$staged = $html.Substring(0, $metaMatches[0].Index) + $desktopMeta + $html.Substring($metaMatches[0].Index + $meta.Length)

$stagedMetas = [regex]::Matches($staged, $metaPattern)
if ($stagedMetas.Count -ne 1 -or
    -not $stagedMetas[0].Value.Contains($DesktopConnectSrc) -or
    $stagedMetas[0].Value.Contains($BrowserConnectSrc)) {
  throw "The desktop CSP meta was not rewritten to ""$DesktopConnectSrc""."
}

if (Test-Path -LiteralPath $StageDir) {
  Remove-Item -Recurse -Force $StageDir
}
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

$dest = Join-Path $StageDir 'offline-md-editor-viewer.html'
[System.IO.File]::WriteAllText($dest, $staged, [System.Text.UTF8Encoding]::new($false))

$bytes = (Get-Item -LiteralPath $dest).Length
Write-Host ("Staged: {0} ({1:N0} bytes, CSP meta: {2})" -f $dest, $bytes, $DesktopConnectSrc)
