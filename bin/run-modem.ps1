# run-modem.ps1 - the modem, in the console "Start Ortoo" opened for it (conhost, minimized):
#
#   conhost.exe powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<bin>\run-modem.ps1"
#
# Reads the data folder's station.json (ortoo-common.ps1: ORTOO_SETTINGS, else the layout's data
# folder), titles the window "Ortoo modem - <call>", turns QuickEdit off (DECISIONS 2b #2), and runs
#   vardefm.exe modem --mode --audio-in --audio-out --ptt --txdelay --port --kiss-port [--tx-gain] [extraArgs]
# attached to this console, so Ctrl+C in the window (or Stop Ortoo's) reaches it: it releases PTT
# and exits 0. If the modem can't start or ends with an error, the window is restored and stays
# open until Enter is pressed, so the reason can be read.
#
# The modem's output is shown in the window AND written to <data>\logs\modem-<yyyyMMdd-HHmmss>.txt
# (each line with the time of day in UTC, HH:mm:ss.fffZ as in ortoo-debug.log; modem-*.txt older than 30 days are deleted at each start).
# Neither may ever make the modem wait: vardefm prints from its main loop, the one that also runs
# the audio and PTT, so a stalled write would stall the modem. Its stdout / stderr therefore go to
# a pipe read here by two reader threads that do nothing but hand each line to two bounded
# in-memory queues (TryAdd: never waits; a full queue drops the line and counts it); a console
# writer thread and a file writer thread each drain their own queue. A paused window (or a slow,
# locked or failing file) only fills its own queue.

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ortoo-common.ps1')

$OrtooModemRunSource = @'
using System; using System.IO; using System.Text; using System.Threading; using System.Diagnostics;
using System.Collections.Concurrent; using System.Runtime.InteropServices; using System.Globalization;
public static class OrtooModemRun {
  // One output (the window or the file): a bounded queue the readers never wait on, and the
  // thread that drains it.
  class Sink {
    public readonly BlockingCollection<string> Queue = new BlockingCollection<string>(new ConcurrentQueue<string>(), 20000);
    public long Dropped;
    public void Put(string line) { if (!Queue.TryAdd(line)) Interlocked.Increment(ref Dropped); }
    public string DroppedNote(string where) {
      long n = Interlocked.Exchange(ref Dropped, 0);
      return n == 0 ? null : "[" + n + " modem line(s) not written to " + where + ": it was too slow]";
    }
  }

  delegate bool CtrlHandler(uint ev);
  [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(CtrlHandler h, bool add);
  static CtrlHandler handler;
  static Process proc;
  // Ctrl+C / Ctrl+Break reach the modem too and it ends by itself: this process stays to read
  // its last lines ("Stopped; PTT released."). Window closed / logoff / shutdown: Windows ends
  // every process on the console within seconds; wait for the modem (it releases PTT) first, so
  // it never writes into a closed pipe.
  static bool OnCtrl(uint ev) {
    if (ev == 0 || ev == 1) return true;
    try { if (proc != null) proc.WaitForExit(4000); Thread.Sleep(300); } catch { }
    return false;
  }

  static Thread Pump(TextReader r, Sink a, Sink b) {
    Thread t = new Thread(() => {
      // Whatever Put does, the pipe is read to its end: a reader that stopped would let the pipe
      // fill, and then vardefm would wait in println.
      try { string l; while ((l = r.ReadLine()) != null) { try { a.Put(l); b.Put(l); } catch { } } } catch { }
    });
    t.IsBackground = true;
    t.Start();
    return t;
  }

  public static int Run(string exe, string args, string logFile, string header) {
    Sink win = new Sink(), file = new Sink();
    Thread winT = new Thread(() => {
      foreach (string l in win.Queue.GetConsumingEnumerable()) {
        try { string d = win.DroppedNote("this window"); if (d != null) Console.Out.WriteLine(d); Console.Out.WriteLine(l); } catch { }
      }
    });
    winT.IsBackground = true;
    winT.Start();
    Thread fileT = new Thread(() => {
      StreamWriter w = null;
      DateTime retry = DateTime.MinValue;
      bool openFailed = false;
      foreach (string l in file.Queue.GetConsumingEnumerable()) {
        if (w == null && DateTime.Now >= retry) {
          try {
            FileStream fs = new FileStream(logFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
            w = new StreamWriter(fs, new UTF8Encoding(false));
            w.AutoFlush = true;
          } catch (Exception ex) {
            retry = DateTime.Now.AddSeconds(5);
            if (!openFailed) { openFailed = true; win.Put("Note: the modem log " + logFile + " can't be written (" + ex.Message + "); retrying every 5 s."); }
          }
        }
        if (w == null) { Interlocked.Increment(ref file.Dropped); continue; }
        try {
          string d = file.DroppedNote("the log file");
          string t = DateTime.UtcNow.ToString("HH:mm:ss.fff", CultureInfo.InvariantCulture) + "Z";   // UTC, as ortoo-debug.log
          if (d != null) w.WriteLine(t + " " + d);
          w.WriteLine(t + " " + l);
        } catch {
          Interlocked.Increment(ref file.Dropped);
          try { w.Dispose(); } catch { }
          w = null;
          retry = DateTime.Now.AddSeconds(5);
        }
      }
      if (w != null) { try { w.Dispose(); } catch { } }
    });
    fileT.IsBackground = true;
    fileT.Start();

    file.Put(header);
    int code;
    handler = OnCtrl;
    SetConsoleCtrlHandler(handler, true);
    try {
      ProcessStartInfo si = new ProcessStartInfo(exe, args);
      si.UseShellExecute = false;                 // on this console: Ctrl+C and the window's X reach it
      si.RedirectStandardOutput = true;
      si.RedirectStandardError = true;
      si.StandardOutputEncoding = new UTF8Encoding(false);
      si.StandardErrorEncoding = new UTF8Encoding(false);
      proc = Process.Start(si);
      Thread o = Pump(proc.StandardOutput, win, file), e = Pump(proc.StandardError, win, file);
      proc.WaitForExit();
      o.Join(2000); e.Join(2000);
      code = proc.ExitCode;
      file.Put("--- the modem ended, exit code " + code);
    } catch (Exception ex) {
      string m = "The modem could not be started: " + ex.Message;
      win.Put(m); file.Put(m);
      code = -1;
    }
    win.Queue.CompleteAdding(); file.Queue.CompleteAdding();
    fileT.Join(15000); winT.Join(3000);   // the file's tail (the modem's last lines) matters most
    SetConsoleCtrlHandler(handler, false);
    return code;
  }
}
'@

# One argument as Windows programs parse their command line (quotes, backslashes before quotes).
function ConvertTo-OrtooArgument([string]$s) {
    if ($s -ne '' -and $s -notmatch '[\s"]') { return $s }
    $b = New-Object Text.StringBuilder '"'
    $bs = 0
    foreach ($ch in $s.ToCharArray()) {
        if ($ch -eq [char]92) { $bs++; continue }
        if ($ch -eq [char]34) { [void]$b.Append([char]92, 2 * $bs + 1).Append([char]34); $bs = 0; continue }
        if ($bs) { [void]$b.Append([char]92, $bs); $bs = 0 }
        [void]$b.Append($ch)
    }
    [void]$b.Append([char]92, 2 * $bs).Append([char]34)
    $b.ToString()
}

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
    $line = ($modemArgs | ForEach-Object { ConvertTo-OrtooArgument $_ }) -join ' '

    # The log: logs\modem-<start time>.txt; modem logs older than 30 days go.
    $logs = Join-Path $paths.DataDir 'logs'
    $null = New-Item -ItemType Directory -Force -Path $logs
    $limit = (Get-Date).AddDays(-30)
    Get-ChildItem -LiteralPath $logs -Filter 'modem-*.txt' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^modem-\d{8}-\d{6}\.txt$' -and $_.LastWriteTime -lt $limit } |
        ForEach-Object { try { Remove-Item -LiteralPath $_.FullName -Force } catch { } }
    $log = Join-Path $logs ('modem-{0:yyyyMMdd-HHmmss}.txt' -f (Get-Date))

    Write-Host ("{0} {1}" -f $paths.Vardefm, $line)
    Write-Host "Log: $log"
    if (-not ('OrtooModemRun' -as [type])) { Add-Type -TypeDefinition $OrtooModemRunSource }
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false   # the modem's UTF-8 lines, shown as they are
    $code = [OrtooModemRun]::Run($paths.Vardefm, $line, $log, "--- Ortoo modem log, $((Get-Date).ToString('yyyy-MM-dd HH:mm:ss zzz', [Globalization.CultureInfo]::InvariantCulture)) (times below in UTC): $($paths.Vardefm) $line")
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
