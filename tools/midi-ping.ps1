<#
  Sends test notes straight to a MIDI port through Windows (no browser involved).
  Use it to check the MIDI 1U receives anything at all, and to find which channel it listens on.

    .\tools\midi-ping.ps1                 # one note on each channel 1..16, announced as it goes
    .\tools\midi-ping.ps1 -Channel 1      # blink 5 notes on channel 1 only
    .\tools\midi-ping.ps1 -Port "MIDI 1U"

  Watch the GATE and TRIG LEDs on the module while it runs.
#>
param(
  [string]$Port = 'MIDI 1U',
  [int]$Channel = 0
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WinMidi {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct MIDIOUTCAPS { public ushort wMid; public ushort wPid; public uint vDriverVersion;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szPname;
    public ushort wTechnology; public ushort wVoices; public ushort wNotes; public ushort wChannelMask; public uint dwSupport; }
  [DllImport("winmm.dll")] public static extern uint midiOutGetNumDevs();
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)] public static extern uint midiOutGetDevCaps(UIntPtr id, out MIDIOUTCAPS caps, uint size);
  [DllImport("winmm.dll")] public static extern uint midiOutOpen(out IntPtr handle, uint id, IntPtr cb, IntPtr inst, uint flags);
  [DllImport("winmm.dll")] public static extern uint midiOutShortMsg(IntPtr handle, uint msg);
  [DllImport("winmm.dll")] public static extern uint midiOutClose(IntPtr handle);
}
'@

$id = -1
for ($i = 0; $i -lt [WinMidi]::midiOutGetNumDevs(); $i++) {
  $caps = New-Object WinMidi+MIDIOUTCAPS
  [void][WinMidi]::midiOutGetDevCaps([UIntPtr]::new($i), [ref]$caps, [Runtime.InteropServices.Marshal]::SizeOf($caps))
  if ($caps.szPname -like "*$Port*") { $id = $i; break }
}
if ($id -lt 0) { Write-Host "No MIDI output matching '$Port' found." -ForegroundColor Red; exit 1 }

$h = [IntPtr]::Zero
$err = [WinMidi]::midiOutOpen([ref]$h, [uint32]$id, [IntPtr]::Zero, [IntPtr]::Zero, 0)
if ($err -ne 0) {
  Write-Host "Could not open '$Port' (error $err). Close other programs using it (browser tab, Intellijel Config) and retry." -ForegroundColor Red
  exit 1
}

function Send([int]$status, [int]$d1, [int]$d2) {
  [void][WinMidi]::midiOutShortMsg($h, [uint32]($status -bor ($d1 -shl 8) -bor ($d2 -shl 16)))
}

try {
  $channels = if ($Channel -ge 1) { @($Channel) * 5 } else { 1..16 }
  Write-Host "Sending to '$Port'. Watch the GATE LED." -ForegroundColor Cyan
  foreach ($ch in $channels) {
    $c = $ch - 1
    Send (0xE0 -bor $c) 0 64          # pitch bend centre
    Write-Host ("  channel {0,2}: note on" -f $ch) -NoNewline
    Send (0x90 -bor $c) 60 100        # note on, middle C
    Start-Sleep -Milliseconds 700
    Send (0x80 -bor $c) 60 0          # note off
    Write-Host " / off"
    Start-Sleep -Milliseconds 400
  }
} finally {
  [void][WinMidi]::midiOutClose($h)
}
Write-Host "Done."
