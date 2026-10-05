# Pins a window always-on-top by its caption. Used by widget.cmd so the portfolio
# sits above other windows the way a desktop widget should.
#
# Browsers have no switch for this, so it goes through the Win32 window manager
# directly. Nothing is installed and nothing is changed permanently — the flag lives
# only on that window and disappears when it closes.
param(
  [string]$TitleLike = "Portfolio Widget",
  [int]$TimeoutSeconds = 40,
  [switch]$Unpin
)

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinTop {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(
    IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
}
"@

$HWND_TOPMOST   = [IntPtr](-1)
$HWND_NOTOPMOST = [IntPtr](-2)
$SWP_NOMOVE     = 0x0002
$SWP_NOSIZE     = 0x0001
$SWP_NOACTIVATE = 0x0010

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$proc = $null
do {
  $proc = Get-Process |
    Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle -like "*$TitleLike*" } |
    Select-Object -First 1
  if (-not $proc) { Start-Sleep -Milliseconds 700 }
} while (-not $proc -and (Get-Date) -lt $deadline)

if (-not $proc) {
  Write-Output "no window matching '$TitleLike' appeared within $TimeoutSeconds s"
  exit 1
}

$target = if ($Unpin) { $HWND_NOTOPMOST } else { $HWND_TOPMOST }
$ok = [WinTop]::SetWindowPos($proc.MainWindowHandle, $target, 0, 0, 0, 0,
        ($SWP_NOMOVE -bor $SWP_NOSIZE -bor $SWP_NOACTIVATE))

if ($ok) {
  Write-Output $(if ($Unpin) { "unpinned: $($proc.MainWindowTitle)" } else { "pinned on top: $($proc.MainWindowTitle)" })
} else {
  Write-Output "SetWindowPos failed"
  exit 1
}
