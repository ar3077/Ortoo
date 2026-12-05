# run-ortoo.ps1 - Ortoo (node server.js), in the console "Start Ortoo" opened for it (conhost,
# minimized):
#
#   conhost.exe powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<bin>\run-ortoo.ps1"
#
# Start sets ORTOO_SETTINGS (the data folder's settings.json) and ORTOO_DOCUMENTS (Windows'
# Documents folder) for it. Titles the window "Ortoo - <call>", turns QuickEdit off (DECISIONS 2b
# #2) and runs node server.js in this console, so Ctrl+C in the window (or Stop Ortoo's) reaches
# it. If Ortoo can't start or ends with an error, the window is restored and stays open until
# Enter is pressed, so the reason can be read.

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')

$code = 0
$why = $null
try {
    $paths = Get-OrtooPaths
    $call = Get-OrtooCallsign $paths
    $Host.UI.RawUI.WindowTitle = if ($call) { "Ortoo - $call" } else { 'Ortoo' }
    Initialize-OrtooConsole
    if ([OrtooConsole]::QuickEditOff() -lt 0) { Write-Host 'Note: QuickEdit could not be turned off in this window: do not click into it.' }
    if (-not $paths.Node) { throw "node.exe was not found ($($paths.Layout) layout)." }
    Set-Location -LiteralPath (Split-Path -Parent $paths.Server)
    & $paths.Node $paths.Server
    $code = $LASTEXITCODE
    if ($code -ne 0) { $why = "Ortoo ended with exit code $code (the reason is above)." }
} catch {
    $code = 1
    $why = "Ortoo could not be started: $($_.Exception.Message)"
}
if ($why) {
    try { [OrtooConsole]::Restore() } catch { }
    Write-Host ''
    Write-Host $why -ForegroundColor Red
    try { $null = Read-Host 'Press Enter to close this window' } catch { }
}
exit $code
