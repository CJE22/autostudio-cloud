# AutoStudio performance benchmark (read-only: it only loads pages and images, changes nothing).
# Measures on this PC: server response time per page, the app server's CPU and memory, responsiveness while a heavy
# page is being built, and thumbnail delivery. Results: Documents\AutoStudio benchmark\benchmark-<time>.txt
param([string]$Label = 'run')
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$out  = Join-Path (Split-Path -Parent $root) 'AutoStudio benchmark'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$file = Join-Path $out ("benchmark-{0}-{1}.txt" -f $Label, (Get-Date -Format 'yyyyMMdd-HHmmss'))
function Log($s) { $s | Out-File -LiteralPath $file -Append -Encoding utf8; Write-Host $s }

Add-Type -AssemblyName System.Net.Http
$handler = New-Object System.Net.Http.HttpClientHandler
$handler.UseCookies = $false
$handler.UseProxy = $false
$client = [System.Net.Http.HttpClient]::new($handler)
$client.Timeout = [TimeSpan]::FromSeconds(60)
$base = 'http://127.0.0.1:3000'
function Get-Ms([string]$path, [string]$etag = $null) {
  $req = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, [Uri]($base + $path))
  [void]$req.Headers.TryAddWithoutValidation('Cookie', 'as_ui=v2')
  if ($etag) { [void]$req.Headers.TryAddWithoutValidation('If-None-Match', $etag) }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $res = $client.SendAsync($req).GetAwaiter().GetResult()
  $bytes = $res.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
  $sw.Stop()
  $tag = $null; if ($res.Headers.ETag) { $tag = $res.Headers.ETag.ToString() }
  return [pscustomobject]@{ ms = $sw.Elapsed.TotalMilliseconds; bytes = $bytes.Length; status = [int]$res.StatusCode; etag = $tag; body = $bytes }
}
function Median($xs) { $s = @($xs | Sort-Object); if ($s.Count -eq 0) { return 0 }; return $s[[int][math]::Floor(($s.Count - 1) / 2)] }

function Get-Server {
  $line = netstat -ano | Select-String '127\.0\.0\.1:3000\s+\S+\s+LISTENING' | Select-Object -First 1
  if (-not $line) { return $null }
  return Get-Process -Id ([int](($line -split '\s+')[-1])) -ErrorAction SilentlyContinue
}
function Sample-Cpu($p, [int]$seconds) {
  $p.Refresh(); $c0 = $p.TotalProcessorTime.TotalMilliseconds; $t0 = Get-Date
  Start-Sleep -Seconds $seconds
  $p.Refresh(); $c1 = $p.TotalProcessorTime.TotalMilliseconds
  return [math]::Round(100 * ($c1 - $c0) / ((Get-Date) - $t0).TotalMilliseconds / [Environment]::ProcessorCount, 1)
}

$cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1)
$os  = Get-CimInstance Win32_OperatingSystem
Log "AutoStudio benchmark '$Label'  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Log "PC: $($cpu.Name.Trim()), $([Environment]::ProcessorCount) logical processors, $([math]::Round($os.TotalVisibleMemorySize/1MB,1)) GB RAM ($([math]::Round($os.FreePhysicalMemory/1MB,1)) GB free)"
$h = Get-Ms '/api/health'; $hj = [Text.Encoding]::UTF8.GetString($h.body) | ConvertFrom-Json
Log "App build: $($hj.build)  database: $($hj.database)  node $($hj.node)  jobs queued/running: $($hj.jobs.queued)/$($hj.jobs.running)"
$mode = if (Test-Path (Join-Path $root '.next\BUILD_ID')) { 'optimized production build (next start)' } else { 'NO production build found' }
Log "Mode: $mode"
$srv = Get-Server
if (-not $srv) { Log 'The app is not running.'; exit 1 }
Log ""
Log ("Server process idle: {0} MB working set, {1} MB private, CPU {2}% (10 s, all cores)" -f [math]::Round($srv.WorkingSet64/1MB), [math]::Round($srv.PrivateMemorySize64/1MB), (Sample-Cpu $srv 10))

$routes = '/', '/discover', '/discover/review', '/prospects', '/clients', '/studio/workspace', '/studio/simple', '/studio/galleries',
          '/studio/classify', '/studio/report', '/studio/profiles', '/studio', '/portfolio', '/portfolio?collection=1', '/business', '/settings', '/notifications', '/search?q=honda'
Log ""; Log "Page response (server time incl. transfer; median of 5 after 1 warm-up)"
$srv.Refresh(); $c0 = $srv.TotalProcessorTime.TotalMilliseconds; $t0 = Get-Date; $peak = $srv.WorkingSet64
$total = 0
foreach ($r in $routes) {
  [void](Get-Ms $r)
  $runs = @(); $size = 0
  for ($i = 0; $i -lt 5; $i++) { $x = Get-Ms $r; $runs += $x.ms; $size = $x.bytes; $srv.Refresh(); if ($srv.WorkingSet64 -gt $peak) { $peak = $srv.WorkingSet64 } }
  $m = Median $runs; $total += $m
  Log ("  {0,-26} {1,7:N0} ms  {2,8:N0} KB" -f $r, $m, ($size / 1KB))
}
$srv.Refresh()
$cpuSweep = [math]::Round(100 * ($srv.TotalProcessorTime.TotalMilliseconds - $c0) / ((Get-Date) - $t0).TotalMilliseconds / [Environment]::ProcessorCount, 1)
Log ("  {0,-26} {1,7:N0} ms" -f 'sum of medians', $total)
Log ("Server during the page sweep: CPU {0}% average (all cores), memory peak {1} MB" -f $cpuSweep, [math]::Round($peak/1MB))

# responsiveness: how long a tiny request waits while the heaviest page is being built
Log ""; Log "Responsiveness while the heaviest page (Studio > Galleries) is being built"
$heavy = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, [Uri]"$base/studio/galleries")
[void]$heavy.Headers.TryAddWithoutValidation('Cookie', 'as_ui=v2')
$task = $client.SendAsync($heavy)
$lat = @(); $sw = [Diagnostics.Stopwatch]::StartNew()
while (-not $task.IsCompleted -and $sw.ElapsedMilliseconds -lt 30000) { $lat += (Get-Ms '/api/health').ms }
[void]$task.GetAwaiter().GetResult()
if ($lat.Count) { Log ("  health checks during it: {0}, median {1:N0} ms, worst {2:N0} ms (page took {3:N0} ms)" -f $lat.Count, (Median $lat), ($lat | Measure-Object -Maximum).Maximum, $sw.ElapsedMilliseconds) }
else { Log ("  page finished before a second request could be made ({0:N0} ms)" -f $sw.ElapsedMilliseconds) }

# thumbnails: the filmstrip images of the first gallery shown in the Studio workspace
Log ""; Log "Thumbnails (Studio workspace filmstrip, 240 px)"
$ws = [Text.Encoding]::UTF8.GetString((Get-Ms '/studio/workspace').body)
$thumbs = @([regex]::Matches($ws, '/api/files/[^"?]+\?w=240') | ForEach-Object { $_.Value -replace '&amp;', '&' } | Select-Object -Unique | Select-Object -First 40)
if ($thumbs.Count) {
  $first = @(); $etags = @{}
  foreach ($t in $thumbs) { $x = Get-Ms $t; $first += $x.ms; $etags[$t] = $x.etag }
  $again = @(); foreach ($t in $thumbs) { $again += (Get-Ms $t $etags[$t]).ms }
  $s304 = @($thumbs | Where-Object { $etags[$_] }).Count
  Log ("  {0} thumbnails: first request median {1:N1} ms each; repeat visit median {2:N1} ms; {3} of {0} support 'unchanged' re-checks (ETag)" -f $thumbs.Count, (Median $first), (Median $again), $s304)
} else { Log '  no thumbnails found on the workspace page' }

$srv.Refresh()
Log ""; Log ("Server process after: {0} MB working set" -f [math]::Round($srv.WorkingSet64/1MB))
Log "DONE"
