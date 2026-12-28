# AutoStudio desktop launcher.
# Opens AutoStudio Cloud (new interface) in the browser, starting the app first only if it is not running.
# Only one copy of the app can ever run: extra clicks while it is starting are ignored, and a running app is reused.
$ErrorActionPreference = 'Stop'
$root   = Split-Path -Parent $PSScriptRoot
$health = 'http://127.0.0.1:3000/api/health'
$open   = 'http://127.0.0.1:3000/api/ui?mode=v2'
Set-Location -LiteralPath $root

function Test-Healthy {
  try { return ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri $health).StatusCode -eq 200) } catch { return $false }
}
function Test-PortInUse {
  return [bool](netstat -ano | Select-String -Pattern '127\.0\.0\.1:3000\s+\S+\s+LISTENING')
}

# One launcher at a time: a second click while the first is still starting the app simply exits.
$mutex = New-Object System.Threading.Mutex($false, 'Local\AutoStudioCloudLauncher')
if (-not $mutex.WaitOne(0)) { exit 0 }
try {
  if (Test-Healthy) { Start-Process $open; exit 0 }

  if (-not (Test-PortInUse)) {
    if (-not (Test-Path 'node_modules\next\package.json') -or -not (Test-Path '.next\BUILD_ID')) {
      # First-time installation needs its visible window; the regular start script handles it.
      Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$root\Start AutoStudio Cloud.cmd`"" -WorkingDirectory $root
      exit 0
    }
    # Same server window title as "Start AutoStudio Cloud.cmd", so "Stop AutoStudio Cloud.cmd" works the same way.
    Start-Process -FilePath 'cmd.exe' -WorkingDirectory $root -WindowStyle Minimized `
      -ArgumentList '/c', 'title AutoStudio Cloud - server (minimize; closing this window stops the app) & npm start'
  }

  for ($i = 0; $i -lt 120; $i++) {
    if (Test-Healthy) { Start-Process $open; exit 0 }
    Start-Sleep -Seconds 1
  }
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show(
    "AutoStudio did not start within 2 minutes.`n`nLook at the minimized 'AutoStudio Cloud - server' window for the reason, or double-click 'Start AutoStudio Cloud' in the AutoStudioCloud folder.",
    'AutoStudio', 'OK', 'Warning') | Out-Null
  exit 1
} finally {
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
