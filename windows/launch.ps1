# AutoStudio desktop launcher.
# - If AutoStudio is already open in a browser window, brings that window to the front instead of opening a new tab.
# - Otherwise opens AutoStudio Cloud (new interface), starting the app first only if it is not running.
# - Only one copy of the app can ever run: extra clicks while it is starting are ignored, and a running app is reused.
# Decisions are logged to %TEMP%\AutoStudio-launcher.log (no personal data).
$ErrorActionPreference = 'Stop'
$root   = Split-Path -Parent $PSScriptRoot
$health = 'http://127.0.0.1:3000/api/health'
$open   = 'http://127.0.0.1:3000/api/ui?mode=v2'
$logf   = Join-Path $env:TEMP 'AutoStudio-launcher.log'
Set-Location -LiteralPath $root
function Log($s) { try { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $s" | Out-File -LiteralPath $logf -Append -Encoding utf8 } catch {} }

function Test-Healthy {
  try { return ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri $health).StatusCode -eq 200) } catch { return $false }
}
function Test-PortInUse {
  return [bool](netstat -ano | Select-String -Pattern '127\.0\.0\.1:3000\s+\S+\s+LISTENING')
}

Add-Type -TypeDefinition @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class AsWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  public static List<object[]> List() {
    var r = new List<object[]>();
    EnumProc cb = (h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      if (sb.Length > 0) { uint p; GetWindowThreadProcessId(h, out p); r.Add(new object[] { h, (int)p, sb.ToString() }); }
      return true;
    };
    EnumWindows(cb, IntPtr.Zero); GC.KeepAlive(cb);
    return r;
  }
}
"@

# A browser window whose visible tab is AutoStudio has a title starting with the page title "AutoStudio Cloud".
$browsers = 'chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc', 'iexplore'
function Find-AppWindow {
  foreach ($w in [AsWin]::List()) {
    if ($w[2] -notlike 'AutoStudio Cloud*') { continue }
    $p = Get-Process -Id $w[1] -ErrorAction SilentlyContinue
    if ($p -and ($browsers -contains $p.ProcessName.ToLower())) { return $w }
  }
  return $null
}
function Show-AppWindow {
  $w = Find-AppWindow
  if (-not $w) { return $false }
  $h = [IntPtr]$w[0]
  if ([AsWin]::IsIconic($h)) { [void][AsWin]::ShowWindow($h, 9) }   # restore if minimised
  if (-not [AsWin]::SetForegroundWindow($h)) {
    # Windows sometimes refuses; a harmless Alt tap gives this launcher permission, then retry.
    [AsWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [AsWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][AsWin]::SetForegroundWindow($h)
  }
  Start-Sleep -Milliseconds 150
  $ok = ([AsWin]::GetForegroundWindow() -eq $h)
  Log "existing AutoStudio window found ($($w[2])); brought to front: $ok"
  return $true
}
function Open-App { if (-not (Show-AppWindow)) { Log 'no AutoStudio window open; opening a browser tab'; Start-Process $open } }

# One launcher at a time: a second click while the first is still starting the app simply exits.
$mutex = New-Object System.Threading.Mutex($false, 'Local\AutoStudioCloudLauncher')
if (-not $mutex.WaitOne(0)) { Log 'another launch is in progress; this click ignored'; exit 0 }
try {
  if (Test-Healthy) { Log 'app already running'; Open-App; exit 0 }

  if (-not (Test-PortInUse)) {
    if (-not (Test-Path 'node_modules\next\package.json') -or -not (Test-Path '.next\BUILD_ID')) {
      Log 'first-time setup needed; running Start AutoStudio Cloud.cmd'
      Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$root\Start AutoStudio Cloud.cmd`"" -WorkingDirectory $root
      exit 0
    }
    Log 'starting the app'
    # Same server window title as "Start AutoStudio Cloud.cmd", so "Stop AutoStudio Cloud.cmd" works the same way.
    Start-Process -FilePath 'cmd.exe' -WorkingDirectory $root -WindowStyle Minimized `
      -ArgumentList '/c', 'title AutoStudio Cloud - server (minimize; closing this window stops the app) & npm start'
  } else { Log 'app is starting (port in use); waiting' }

  for ($i = 0; $i -lt 120; $i++) {
    if (Test-Healthy) { Log "app ready after ~$i s"; Open-App; exit 0 }
    Start-Sleep -Seconds 1
  }
  Log 'app did not answer within 2 minutes'
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show(
    "AutoStudio did not start within 2 minutes.`n`nLook at the minimized 'AutoStudio Cloud - server' window for the reason, or double-click 'Start AutoStudio Cloud' in the AutoStudioCloud folder.",
    'AutoStudio', 'OK', 'Warning') | Out-Null
  exit 1
} finally {
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
