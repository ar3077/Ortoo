# conpty-run.ps1 - runs a console program attached to a pseudoconsole (ConPTY), so a test can
# send it a REAL console Ctrl+C: the same CTRL_C_EVENT a person pressing Ctrl+C in its window
# sends, which Node turns into SIGINT. (child.kill('SIGINT') on Windows terminates the process
# without running any handler.)
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\conpty-run.ps1 <exe> [args...]
#
# The program's stdout and stderr are this script's own (the caller's pipes), unchanged; its
# stdin is NUL. Lines on this script's stdin:
#   ctrlc   types Ctrl+C into the pseudoconsole (CTRL_C_EVENT for the program)
# The script exits with the program's exit code once it has exited. The program is in a job
# object that ends it if this script is ended first (the caller's kill() never leaves it running).
# Nothing is shown on screen. Used by tools/logio-test.js (exit-flush).
param([Parameter(Mandatory = $true)][string]$Exe, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest)

$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Threading.Tasks;
public static class ConPtyRun {
  [StructLayout(LayoutKind.Sequential)] struct COORD { public short X, Y; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
    public int cb; public string r, d, t; public int x, y, w, h, cx, cy, fill, flags; public short show, r2;
    public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO s; public IntPtr attr; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr hp, ht; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long a, b; public uint LimitFlags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION Basic; public IO_COUNTERS Io; public UIntPtr a, b, c, d; }
  [DllImport("kernel32.dll")] static extern int CreatePseudoConsole(COORD c, IntPtr i, IntPtr o, uint f, out IntPtr h);
  [DllImport("kernel32.dll")] static extern void ClosePseudoConsole(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool CreatePipe(out IntPtr r, out IntPtr w, IntPtr a, int n);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool ReadFile(IntPtr h, byte[] b, int n, out int got, IntPtr o);
  [DllImport("kernel32.dll")] static extern bool WriteFile(IntPtr h, byte[] b, int n, out int put, IntPtr o);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr t);
  [DllImport("kernel32.dll")] static extern bool InitializeProcThreadAttributeList(IntPtr l, int n, int f, ref IntPtr size);
  [DllImport("kernel32.dll")] static extern bool UpdateProcThreadAttribute(IntPtr l, uint f, IntPtr a, IntPtr v, IntPtr n, IntPtr p, IntPtr r);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(
    string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFOEX si, out PI pi);
  [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr h, bool add);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr a, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  static IntPtr hpc, inW, proc, job;

  // Starts cmd attached to a new pseudoconsole, with this process's stdout/stderr as its own.
  public static void Start(string cmd) {
    // Children inherit "ignore Ctrl+C" (set when this process was started in a new process
    // group): clear it, so Ctrl+C reaches the program as in a normal console.
    SetConsoleCtrlHandler(IntPtr.Zero, false);
    IntPtr inR, outR, outW;
    CreatePipe(out inR, out inW, IntPtr.Zero, 0); CreatePipe(out outR, out outW, IntPtr.Zero, 0);
    if (CreatePseudoConsole(new COORD { X = 120, Y = 30 }, inR, outW, 0, out hpc) != 0) throw new Exception("CreatePseudoConsole failed");
    CloseHandle(inR); CloseHandle(outW);
    var drain = outR; // what the pseudoconsole renders: not needed (the program writes to our pipes)
    Task.Run(() => { var b = new byte[4096]; int n; while (ReadFile(drain, b, b.Length, out n, IntPtr.Zero) && n > 0) { } });
    IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
    var si = new STARTUPINFOEX(); si.s.cb = Marshal.SizeOf<STARTUPINFOEX>(); si.attr = Marshal.AllocHGlobal(size);
    InitializeProcThreadAttributeList(si.attr, 1, 0, ref size);
    UpdateProcThreadAttribute(si.attr, 0, (IntPtr)0x20016, hpc, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero); // PSEUDOCONSOLE
    // stdin NUL; stdout / stderr: ours (inheritable), so the caller reads the program directly.
    IntPtr nul = CreateFileW("NUL", 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    IntPtr o = GetStdHandle(-11), e = GetStdHandle(-12);
    foreach (var h in new[] { nul, o, e }) SetHandleInformation(h, 1, 1);
    si.s.flags = 0x100; // STARTF_USESTDHANDLES
    si.s.i = nul; si.s.o = o; si.s.e = e;
    // The job: when this script ends (killed or not), the program ends with it.
    job = CreateJobObjectW(IntPtr.Zero, null);
    var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION(); info.Basic.LimitFlags = 0x2000; // KILL_ON_JOB_CLOSE
    SetInformationJobObject(job, 9, ref info, Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>());
    PI pi;
    // EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED: in the job before it runs.
    if (!CreateProcessW(null, cmd, IntPtr.Zero, IntPtr.Zero, true, 0x80000 | 0x4, IntPtr.Zero, null, ref si, out pi))
      throw new Exception("CreateProcess failed: " + Marshal.GetLastWin32Error());
    AssignProcessToJobObject(job, pi.hp);
    ResumeThread(pi.ht);
    CloseHandle(pi.ht); CloseHandle(nul);
    proc = pi.hp;
  }
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr h);
  // Types Ctrl+C into the pseudoconsole: CTRL_C_EVENT for the program.
  public static void CtrlC() { int n; WriteFile(inW, new byte[] { 3 }, 1, out n, IntPtr.Zero); }
  // Waits up to ms; returns the exit code, or -1 if still running.
  public static long Wait(uint ms) {
    if (WaitForSingleObject(proc, ms) != 0) return -1;
    uint code; GetExitCodeProcess(proc, out code); return code;
  }
  public static void Close() { var h = hpc; Task.Run(() => ClosePseudoConsole(h)); }
}
'@

$quote = { param($a) if ($a -match '[\s"]') { '"' + ($a -replace '"', '\"') + '"' } else { $a } }
$cmd = (@($Exe) + @($Rest) | ForEach-Object { & $quote $_ }) -join ' '
[ConPtyRun]::Start($cmd)

# Commands from the caller on stdin, read on a background runspace so the wait below stays free.
$reader = [PowerShell]::Create().AddScript({
  while ($null -ne ($line = [Console]::In.ReadLine())) { if ($line.Trim() -eq 'ctrlc') { [ConPtyRun]::CtrlC() } }
})
$null = $reader.BeginInvoke()

while (($code = [ConPtyRun]::Wait(200)) -eq -1) { }
[ConPtyRun]::Close()
if ($code -gt [int]::MaxValue) { $code -= 4294967296 } # NTSTATUS codes such as 0xC000013A
[Environment]::Exit([int]$code)
