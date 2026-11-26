# Run a command and report wall time and the process's peak working set.
# Usage: powershell -File bench/measure.ps1 <exe> "<arguments as one string>"
param([Parameter(Mandatory = $true)][string]$Exe, [string]$ArgLine = "")
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process -FilePath $Exe -ArgumentList $ArgLine -NoNewWindow -PassThru -RedirectStandardError ([IO.Path]::GetTempFileName()) -RedirectStandardOutput ([IO.Path]::GetTempFileName())
$peak = 0
while (-not $p.HasExited) {
  try { $p.Refresh(); if ($p.PeakWorkingSet64 -gt $peak) { $peak = $p.PeakWorkingSet64 } } catch {}
  Start-Sleep -Milliseconds 20
}
$p.WaitForExit()
try { if ($p.PeakWorkingSet64 -gt $peak) { $peak = $p.PeakWorkingSet64 } } catch {}
$sw.Stop()
"{0:N2} s  peak {1:N0} MB  exit {2}" -f $sw.Elapsed.TotalSeconds, ($peak / 1MB), $p.ExitCode
