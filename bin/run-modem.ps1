# run-modem.ps1 - the modem, in the console "Start Ortoo" opened for it (conhost, minimized):
#
#   conhost.exe powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<bin>\run-modem.ps1"
#
# Reads the data folder's station.json (ortoo-common.ps1: ORTOO_SETTINGS, else the layout's data
# folder), titles the window "Ortoo modem - <call>", turns QuickEdit off (DECISIONS 2b #2), and runs
#   vardefm.exe modem --mode --audio-in --audio-out --ptt --txdelay --port --kiss-port [--tx-gain] [extraArgs]
# in this console, so Ctrl+C in the window (or Stop Ortoo's) reaches it: it releases PTT and exits 0.
# If the modem can't start or ends with an error, the window is restored and stays open until
# Enter is pressed, so the reason can be read.

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')

$code = 0
$why = $null
try {
    $paths = Get-OrtooPaths
    $call = Get-OrtooCallsign $paths
    $Host.UI.RawUI.WindowTitle = if ($call) { "Ortoo modem - $call" } else { 'Ortoo modem' }
    Initialize-OrtooConsole
    if ([OrtooConsole]::QuickEditOff() -lt 0) { Write-Host 'Note: QuickEdit could not be turned off in this window: do not click into it.' }
    $st = Read-OrtooStation $paths
    if ($st.Error) { throw $st.Error }
    if (-not $paths.Vardefm) { throw "vardefm.exe was not found ($($paths.Layout) layout)." }
    $modemArgs = Get-OrtooModemArgs $st.Station
    Write-Host ("{0} {1}" -f $paths.Vardefm, ($modemArgs -join ' '))
    & $paths.Vardefm @modemArgs
    $code = $LASTEXITCODE
    if ($code -ne 0) { $why = "The modem ended with exit code $code (the reason is above)." }
} catch {
    $code = 1
    $why = "The modem could not be started: $($_.Exception.Message)"
}
if ($why) {
    try { [OrtooConsole]::Restore() } catch { }
    Write-Host ''
    Write-Host $why -ForegroundColor Red
    try { $null = Read-Host 'Press Enter to close this window' } catch { }
}
exit $code
