param(
  [Parameter(Mandatory=$true)][string]$Clicks,
  [ValidateRange(0, 2000)][int]$GapMs = 0,
  [switch]$NoFocus
)
$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CS {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte s, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
}
"@

$p = Get-Process RWPP -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { Write-Host "NO_WINDOW"; exit 1 }
$h = $p.MainWindowHandle

if (-not $NoFocus -and [CS]::GetForegroundWindow() -ne $h) {
  # Use the Alt-key foreground workaround only when the game is not already active.
  [void][CS]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 10
  [void][CS]::ShowWindow($h, 9)
  [void][CS]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 50
  [void][CS]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 20
}
$fg = [CS]::GetForegroundWindow()
Write-Host ("foreground=" + $fg + " game=" + $h + " match=" + ($fg -eq $h))
if ($fg -ne $h) { Write-Host "FOCUS_FAILED: refusing to click another window"; exit 2 }

foreach ($pair in $Clicks.Split(';')) {
  $xy = $pair.Split(',')
  $x = [int]$xy[0]; $y = [int]$xy[1]
  $right = $false
  $ctrl = $false
  if ($xy.Length -gt 2) {
    if ($xy[2] -eq 'r') { $right = $true }
    if ($xy[2] -eq 'c') { $ctrl = $true }
  }
  # Set the pointer directly; the old off-target move and 80 ms wait added latency.
  if (-not [CS]::SetCursorPos($x, $y)) { throw "SetCursorPos failed for $x,$y" }
  if ($ctrl) { [CS]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero) }
  $down = if ($right) { 0x0008 } else { 0x0002 }
  $up = if ($right) { 0x0010 } else { 0x0004 }
  [CS]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  # Keep a short press so the game reliably receives the button-down/up pair.
  Start-Sleep -Milliseconds 20
  [CS]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  if ($ctrl) { [CS]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero) }
  $tag = ""
  if ($right) { $tag = " right" }
  if ($ctrl) { $tag = $tag + " ctrl" }
  Write-Host ("click " + $x + "," + $y + $tag)
  if ($GapMs -gt 0) { Start-Sleep -Milliseconds $GapMs }
}
Write-Host "done"
