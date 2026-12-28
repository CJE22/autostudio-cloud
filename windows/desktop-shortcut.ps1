# Tidies the AutoStudio desktop shortcuts and checks the result.
# 1) Lists every AutoStudio shortcut on the desktop and what it opens.
# 2) Keeps the one that opens AutoStudio Cloud, renames it "AutoStudio", gives it the AutoStudio icon and points it at
#    the single-instance launcher. Outdated or duplicate shortcuts are MOVED (not deleted) to
#    Documents\AutoStudio shortcut backup. Nothing is uninstalled; no app data is touched.
# 3) Verifies: clicks the shortcut while the app runs, then stops the app and clicks it three times quickly,
#    and checks that exactly one copy of the app starts and answers.
# Everything is written to Documents\AutoStudio shortcut backup\shortcut-log.txt.
$ErrorActionPreference = 'Continue'
$root   = Split-Path -Parent $PSScriptRoot                  # ...\Documents\AutoStudioCloud
$docs   = Split-Path -Parent $root                          # ...\Documents
$backup = Join-Path $docs 'AutoStudio shortcut backup'
New-Item -ItemType Directory -Force -Path $backup | Out-Null
$log = Join-Path $backup 'shortcut-log.txt'
"AutoStudio shortcut tidy-up  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" | Out-File -LiteralPath $log -Encoding utf8
function Log($s) { $s | Out-File -LiteralPath $log -Append -Encoding utf8; Write-Host $s }

$sh = New-Object -ComObject WScript.Shell
$desks = @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:USERPROFILE 'Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory')) | Where-Object { Test-Path -LiteralPath $_ } | Where-Object { $_ } | Select-Object -Unique
Log "Desktops: $($desks -join ' | ')"

function Describe($f) {
  $o = [ordered]@{ Path = $f.FullName; Name = $f.Name; Kind = $f.Extension; Target = ''; Args = ''; WorkDir = ''; Icon = ''; Url = ''; Content = ''; Modified = $f.LastWriteTime }
  if ($f.Extension -eq '.lnk') {
    $l = $sh.CreateShortcut($f.FullName)
    $o.Target = $l.TargetPath; $o.Args = $l.Arguments; $o.WorkDir = $l.WorkingDirectory; $o.Icon = $l.IconLocation
  } elseif ($f.Extension -eq '.url') {
    $o.Url = ((Get-Content -LiteralPath $f.FullName -ErrorAction SilentlyContinue | Where-Object { $_ -like 'URL=*' }) -replace '^URL=', '') -join ' '
  } elseif ($f.Extension -in '.cmd', '.bat', '.ps1', '.vbs' -and $f.Length -lt 65536) {
    $o.Target = $f.FullName
    $o.Content = (Get-Content -LiteralPath $f.FullName -Raw -ErrorAction SilentlyContinue)
  }
  $text = "$($o.Target) $($o.Args) $($o.WorkDir) $($o.Url) $($o.Content)"
  $o.Cloud = ($text -match 'AutoStudioCloud|AutoStudio Cloud|127\.0\.0\.1:3000|localhost:3000')
  $o.OldApp = ($text -match '\\AutoStudio(\\|"|\s|$)') -and -not $o.Cloud
  return [pscustomobject]$o
}

# ---------- 1) inventory ----------
$all = @(foreach ($d in $desks) { Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } })
Log "Everything on the desktop ($($all.Count) items):"
foreach ($f in $all) { Log ("    {0}  [{1}]" -f $f.Name, $(if ($f.PSIsContainer) { 'folder' } else { $f.Extension })) }
$described = @($all | Where-Object { -not $_.PSIsContainer } | ForEach-Object { Describe $_ })
$items = @($described | Where-Object { $_.Name -match 'auto\s*studio' -or $_.Cloud -or $_.OldApp })
Log ""; Log "BEFORE: $($items.Count) AutoStudio shortcut(s) on the desktop"
foreach ($i in $items) {
  Log "- $($i.Name)  [$($i.Path)]"
  Log "    opens: $($i.Target) $($i.Args) $($i.Url)"
  Log "    start in: $($i.WorkDir)   icon: $($i.Icon)   modified: $($i.Modified)"
  Log "    -> $(if ($i.Cloud) { 'AutoStudio Cloud (latest)' } elseif ($i.OldApp) { 'original AutoStudio (outdated)' } else { 'unrecognised' })"
}

$cloud = @($items | Where-Object { $_.Cloud })
if ($cloud.Count -eq 0) { Log ""; Log "STOPPED: no shortcut opens AutoStudio Cloud, so nothing was changed."; exit 1 }

# ---------- 2) tidy ----------
# Keep a .lnk on the user's own desktop if possible; prefer one that starts the app (not Update/Stop/Install).
$rank = { param($i) $s = 0
  if ($i.Kind -eq '.lnk') { $s += 4 }
  if ($i.Path -like "$([Environment]::GetFolderPath('Desktop'))*") { $s += 2 }
  if ("$($i.Target) $($i.Args)" -match 'Start AutoStudio Cloud|launch\.ps1') { $s += 8 }
  if ("$($i.Target) $($i.Args)" -match 'Update|Stop|Install|Edit API') { $s -= 16 }
  $s }
$keep = $cloud | Sort-Object { & $rank $_ } -Descending | Select-Object -First 1
Log ""; Log "KEEP: $($keep.Name)"

foreach ($i in @($items | Where-Object { $_.Path -ne $keep.Path })) {
  $dest = Join-Path $backup $i.Name
  $n = 1; while (Test-Path -LiteralPath $dest) { $dest = Join-Path $backup ("{0} ({1}){2}" -f [IO.Path]::GetFileNameWithoutExtension($i.Name), $n, $i.Kind); $n++ }
  try { Move-Item -LiteralPath $i.Path -Destination $dest -ErrorAction Stop; Log "MOVED to backup: $($i.Name)" }
  catch { Log "COULD NOT MOVE $($i.Name): $($_.Exception.Message)" }
}

$userDesk = [Environment]::GetFolderPath('Desktop')
$final = Join-Path $userDesk 'AutoStudio.lnk'
$ps = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$keepIsLnkOnUserDesk = ($keep.Kind -eq '.lnk' -and $keep.Path -like "$userDesk*")
$lnkPath = if ($keepIsLnkOnUserDesk) { $keep.Path } else { $final }
$l = $sh.CreateShortcut($lnkPath)
$l.TargetPath = $ps
$l.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\windows\launch.ps1`""
$l.WorkingDirectory = $root
$l.IconLocation = "$root\windows\AutoStudio.ico,0"
$l.WindowStyle = 7
$l.Description = 'Open AutoStudio (starts it if needed; never runs twice)'
$l.Save()
if ($keepIsLnkOnUserDesk -and $keep.Path -ne $final) {
  if (Test-Path -LiteralPath $final) { Log "NOTE: AutoStudio.lnk already existed and was moved to backup"; Move-Item -LiteralPath $final -Destination (Join-Path $backup 'AutoStudio (existing).lnk') -Force }
  Rename-Item -LiteralPath $keep.Path -NewName 'AutoStudio.lnk'
}
if (-not $keepIsLnkOnUserDesk -and (Test-Path -LiteralPath $keep.Path)) {
  try { Move-Item -LiteralPath $keep.Path -Destination (Join-Path $backup $keep.Name) -ErrorAction Stop; Log "Replaced $($keep.Name) with AutoStudio.lnk (original kept in backup)" }
  catch { Log "COULD NOT MOVE $($keep.Name): $($_.Exception.Message)" }
}
Start-Process -FilePath 'ie4uinit.exe' -ArgumentList '-show' -WindowStyle Hidden -ErrorAction SilentlyContinue

$after = @(foreach ($d in $desks) { Get-ChildItem -LiteralPath $d -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object { Describe $_ } }) |
  Where-Object { $_.Name -match 'auto\s*studio' -or $_.Cloud -or $_.OldApp }
Log ""; Log "AFTER: $(@($after).Count) AutoStudio shortcut(s) on the desktop"
foreach ($i in $after) { Log "- $($i.Name): $($i.Target) $($i.Args)  icon: $($i.Icon)" }

# ---------- 3) verify ----------
function Healthy { try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri 'http://127.0.0.1:3000/api/health').StatusCode -eq 200 } catch { $false } }
function Servers {
  $pids = @(netstat -ano | Select-String '127\.0\.0\.1:3000\s+\S+\s+LISTENING' | ForEach-Object { ($_ -split '\s+')[-1] } | Select-Object -Unique)
  $nexts = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'next(\.js)?["\s]+start|next\\dist\\bin\\next.*start' })
  "listeners on port 3000: $($pids.Count); app server processes: $($nexts.Count)"
}
function Experiment {
  try { $j = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Uri 'http://127.0.0.1:3000/api/environments/guided-test').Content | ConvertFrom-Json
        return @($j.jobs | ForEach-Object { "$($_.id) $($_.label) $($_.status) attempts=$($_.attempts) run_after=$($_.run_after) priority=$($_.priority)" }) }
  catch { return @("could not read the experiment jobs: $($_.Exception.Message)") }
}
$launchLog = Join-Path $env:TEMP 'AutoStudio-launcher.log'
$launchStart = if (Test-Path $launchLog) { @(Get-Content -LiteralPath $launchLog).Count } else { 0 }
function Click { Start-Process -FilePath $final }

Log ""; Log "VERIFY"
$bk = Get-ChildItem -LiteralPath (Join-Path $root 'data\backups') -Filter '*.tar.gz' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Log "Latest database backup: $($bk.Name) ($([math]::Round($bk.Length/1MB,1)) MB, $($bk.LastWriteTime))"
$expBefore = Experiment
Log "Experiment jobs before the restart:"; $expBefore | ForEach-Object { Log "    $_" }
Log "Running app, before clicks: healthy=$(Healthy); $(Servers)"
Click; Start-Sleep 6; Click; Start-Sleep 6
Log "Running app, two clicks: healthy=$(Healthy); $(Servers)"

Log "Stopping the app cleanly for the cold-start test..."
$t0 = Get-Date
& cmd.exe /c "`"$root\Stop AutoStudio Cloud.cmd`" quiet"
Log "Stopped in $([int]((Get-Date) - $t0).TotalSeconds) s: healthy=$(Healthy); $(Servers)"
Click; Start-Sleep -Milliseconds 400; Click; Start-Sleep -Milliseconds 400; Click
$t = 0; while (-not (Healthy) -and $t -lt 150) { Start-Sleep 1; $t++ }
Start-Sleep 5
Log "Cold start, three quick clicks: healthy=$(Healthy) after ~$t s; $(Servers)"
if (-not (Healthy)) {
  Log "The shortcut did not start the app; starting it with Start AutoStudio Cloud.cmd so nothing is left stopped."
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$root\Start AutoStudio Cloud.cmd`"" -WorkingDirectory $root
  $t = 0; while (-not (Healthy) -and $t -lt 150) { Start-Sleep 1; $t++ }
  Log "Fallback: healthy=$(Healthy); $(Servers)"
}
Start-Sleep 5
$expAfter = Experiment
Log "Experiment jobs after the restart:"; $expAfter | ForEach-Object { Log "    $_" }
Log "EXPERIMENT $(if (($expBefore -join '|') -eq ($expAfter -join '|') -and $expBefore.Count -gt 0 -and $expBefore[0] -notlike 'could not*') { 'UNCHANGED BY THE RESTART' } else { 'CHECK: before and after differ' })"
Log ""; Log "Launcher decisions during the test:"
if (Test-Path $launchLog) { @(Get-Content -LiteralPath $launchLog) | Select-Object -Skip $launchStart | ForEach-Object { Log "    $_" } }
Log ""; Log "DONE"
