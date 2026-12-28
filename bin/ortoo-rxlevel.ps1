# ortoo-rxlevel.ps1 - the Windows recording level of station.json's recording device (audioIn), read
# or set, for switching the level between Ortoo and another program (VARA FM) on one radio interface.
# Ortoo's server runs it, hidden, and reads its one line of output:
#
#   powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ortoo-rxlevel.ps1 -Name <audioIn>
#       [-Set <0..100> [-Unmute] | -SetScalar <0..1>] [-DevicesFile <json>]
#
# Only RECORDING devices (Core Audio capture endpoints, active) are listed: a speaker, headphones or
# any playback device is never looked at, whatever its name. The device: the one named exactly -Name
# (case ignored); none, then the one whose name differs only in Windows' "N- " prefix (a re-plug,
# as Start's Find-OrtooRenamedDevice); none or two: nothing is changed, and the output says why.
# -Set: the level as Windows' Recording slider shows it (0-100), then read back (a USB codec with
# coarse steps may give 64 for 65); -Unmute also unmutes. -SetScalar (tests: put a level back
# exactly): the endpoint's scalar as read (0..1). Nothing else is ever changed (no Microphone Boost,
# no AGC, no other device).
# The output (UTF-8): {"ok":true,"name","id","level","scalar","muted"[,"was","wasMuted"]} or
# {"ok":false,"error"}. Exit code 0 ok, 1 not.
# -DevicesFile (tests): a JSON file stands for the devices, {"capture":[{name,id,level,muted}],
# "render":[...]}; Core Audio is never used then. -Set writes the file back; every run adds 1 to its
# "calls".

param([string]$Name = '', [int]$Set = -1, [switch]$Unmute, [string]$SetScalar = '', [string]$DevicesFile = '')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

function Out-Result($Object) {
    $json = $Object | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($json)
}
function Stop-Result([string]$Why) {
    Out-Result ([ordered]@{ ok = $false; error = $Why })
    exit 1
}

$CoreAudioSource = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class OrtooRxLevel {
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorCo { }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
    }
    [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int Item(uint index, out IMMDevice device);
    }
    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PropertyKey { public Guid fmtid; public int pid; }
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PropVariant { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; }
    [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetAt(int prop, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
    }
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioEndpointVolume {
        [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int GetChannelCount(out uint count);
        [PreserveSig] int SetMasterVolumeLevel(float levelDB, ref Guid context);
        [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
        [PreserveSig] int GetMasterVolumeLevel(out float levelDB);
        [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
        [PreserveSig] int SetChannelVolumeLevel(uint channel, float levelDB, ref Guid context);
        [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
        [PreserveSig] int GetChannelVolumeLevel(uint channel, out float levelDB);
        [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant pv);

    const int eCapture = 1;
    const int DEVICE_STATE_ACTIVE = 1;
    const int CLSCTX_ALL = 23;

    static void Check(int hr, string what) { if (hr != 0) throw new Exception(what + " failed (0x" + hr.ToString("X8") + ")"); }

    static IMMDevice[] Capture() {
        IMMDeviceEnumerator en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCo());
        IMMDeviceCollection col;
        Check(en.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, out col), "Listing the recording devices");
        uint n;
        Check(col.GetCount(out n), "Counting the recording devices");
        IMMDevice[] list = new IMMDevice[n];
        for (uint i = 0; i < n; i++) Check(col.Item(i, out list[i]), "Opening a recording device");
        return list;
    }
    static string FriendlyName(IMMDevice d) {
        IPropertyStore store;
        Check(d.OpenPropertyStore(0, out store), "Reading a device's name");
        PropertyKey key = new PropertyKey();
        key.fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0");
        key.pid = 14;
        PropVariant v;
        Check(store.GetValue(ref key, out v), "Reading a device's name");
        string s = v.vt == 31 ? Marshal.PtrToStringUni(v.p) : "";
        PropVariantClear(ref v);
        return s;
    }
    // Every active recording device: "id\tname" lines.
    public static string[] List() {
        List<string> r = new List<string>();
        foreach (IMMDevice d in Capture()) {
            string id;
            Check(d.GetId(out id), "Reading a device's id");
            r.Add(id + "\t" + FriendlyName(d));
        }
        return r.ToArray();
    }
    static IAudioEndpointVolume Volume(string id) {
        foreach (IMMDevice d in Capture()) {
            string did;
            Check(d.GetId(out did), "Reading a device's id");
            if (did != id) continue;
            Guid iid = typeof(IAudioEndpointVolume).GUID;
            object o;
            Check(d.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o), "Opening the device's volume");
            return (IAudioEndpointVolume)o;
        }
        throw new Exception("the device is gone");
    }
    public static float GetScalar(string id) { float f; Check(Volume(id).GetMasterVolumeLevelScalar(out f), "Reading the level"); return f; }
    public static bool GetMute(string id) { bool m; Check(Volume(id).GetMute(out m), "Reading mute"); return m; }
    public static void SetScalar(string id, float f) { Guid g = Guid.Empty; Check(Volume(id).SetMasterVolumeLevelScalar(f, ref g), "Setting the level"); }
    public static void SetMute(string id, bool m) { Guid g = Guid.Empty; Check(Volume(id).SetMute(m, ref g), "Unmuting"); }
}
'@

# The one device named $Name (exactly, case ignored; else the only one differing in "N- "), or $null.
function Select-RxDevice($List, [string]$Want) {
    $exact = @($List | Where-Object { $_.name -ieq $Want })
    if ($exact.Count -gt 1) { Stop-Result "two recording devices are named '$Want'" }
    if ($exact.Count -eq 1) { return $exact[0] }
    $norm = { param($n) ([string]$n -replace '(^|\()\d+- ', '$1').ToLowerInvariant() }
    $w = & $norm $Want
    $c = @($List | Where-Object { (& $norm $_.name) -eq $w })
    if ($c.Count -eq 1) { return $c[0] }
    if ($c.Count -gt 1) { Stop-Result "two recording devices are named like '$Want'" }
    Stop-Result "no recording device named '$Want'"
}

try {
    if (-not $Name.Trim()) { Stop-Result 'no recording device named (station.json audioIn)' }
    if ($Set -ne -1 -and ($Set -lt 0 -or $Set -gt 100)) { Stop-Result "the level $Set is not 0 to 100" }
    $scalarWanted = $null
    if ($SetScalar) {
        $f = 0.0
        if (-not [double]::TryParse($SetScalar, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$f) -or $f -lt 0 -or $f -gt 1) {
            Stop-Result "the scalar $SetScalar is not 0 to 1"
        }
        $scalarWanted = [single]$f
    }
    if ($Set -ne -1) { $scalarWanted = [single]($Set / 100.0) }

    if ($DevicesFile) {
        $text = [IO.File]::ReadAllText($DevicesFile)
        $file = $text | ConvertFrom-Json
        $calls = 0
        if ($file.PSObject.Properties['calls']) { $calls = [int]$file.calls }
        if ($file.PSObject.Properties['calls']) { $file.calls = $calls + 1 } else { $file | Add-Member -NotePropertyName calls -NotePropertyValue 1 }
        $save = { [IO.File]::WriteAllText($DevicesFile, ($file | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false)) }
        & $save
        if ($file.PSObject.Properties['fail']) { Stop-Result ([string]$file.fail) }
        $list = @($file.capture | Where-Object { $_ })
        $dev = Select-RxDevice $list $Name
        $was = [int]$dev.level
        $wasMuted = [bool]$dev.muted
        if ($null -ne $scalarWanted) {
            $step = 1
            if ($dev.PSObject.Properties['step']) { $step = [int]$dev.step }
            $dev.level = [int]([Math]::Round([Math]::Round($scalarWanted * 100) / $step) * $step)
            if ($Unmute) { $dev.muted = $false }
        }
        & $save
        $r = [ordered]@{ ok = $true; name = [string]$dev.name; id = [string]$dev.id; level = [int]$dev.level; scalar = ([double]$dev.level / 100).ToString('R', [Globalization.CultureInfo]::InvariantCulture); muted = [bool]$dev.muted }
        if ($null -ne $scalarWanted) { $r.was = $was; $r.wasMuted = $wasMuted }
        Out-Result $r
        exit 0
    }

    if (-not ('OrtooRxLevel' -as [type])) { Add-Type -TypeDefinition $CoreAudioSource }
    $list = @([OrtooRxLevel]::List() | ForEach-Object { $p = $_ -split "`t", 2; [pscustomobject]@{ id = $p[0]; name = $p[1] } })
    $dev = Select-RxDevice $list $Name
    $before = [OrtooRxLevel]::GetScalar($dev.id)
    $beforeMuted = [OrtooRxLevel]::GetMute($dev.id)
    if ($null -ne $scalarWanted) {
        [OrtooRxLevel]::SetScalar($dev.id, $scalarWanted)
        if ($Unmute -and $beforeMuted) { [OrtooRxLevel]::SetMute($dev.id, $false) }
    }
    $now = [OrtooRxLevel]::GetScalar($dev.id)
    $r = [ordered]@{ ok = $true; name = [string]$dev.name; id = [string]$dev.id; level = [int][Math]::Round($now * 100); scalar = ([single]$now).ToString('R', [Globalization.CultureInfo]::InvariantCulture); muted = [OrtooRxLevel]::GetMute($dev.id) }
    if ($null -ne $scalarWanted) { $r.was = [int][Math]::Round($before * 100); $r.wasMuted = $beforeMuted }
    Out-Result $r
    exit 0
} catch {
    Stop-Result ($_.Exception.Message -replace '\s+', ' ').Trim()
}
