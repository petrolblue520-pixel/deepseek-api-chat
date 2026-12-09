$ErrorActionPreference = 'Continue'
$cut = (Get-Date).AddMinutes(-45)
$log = '_shots/cleanup-14.log'
'CLEANUP START ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Encoding utf8
$before = (Get-ChildItem _shots -Recurse -File -EA SilentlyContinue | Measure-Object Length -Sum).Sum
'BEFORE ' + [math]::Round($before/1MB,1) + ' MB' | Out-File $log -Append -Encoding utf8
$del = 0
$fail = 0
$targets = @(Get-ChildItem _shots -Directory | Where-Object { $_.Name -like '*profile*' -and $_.LastWriteTime -lt $cut })
'A1 targets ' + $targets.Count | Out-File $log -Append -Encoding utf8
foreach ($d in $targets) {
  try { Remove-Item $d.FullName -Recurse -Force -EA Stop; $del++ } catch { $fail++ }
}
'A1 removed ' + $del + ' profile dirs, locked ' + $fail | Out-File $log -Append -Encoding utf8
$p = 0
foreach ($f in @(Get-ChildItem _shots -File -Filter '*.png' | Where-Object { $_.LastWriteTime -lt $cut })) {
  try { Remove-Item $f.FullName -Force -EA Stop; $p++ } catch { $fail++ }
}
'B1 removed ' + $p + ' screenshots' | Out-File $log -Append -Encoding utf8
$l = 0
$logs = @(Get-ChildItem _shots -File | Where-Object { ($_.Name -match '\.(log|txt|exit)$' -or $_.Name -like 'run-*' -or $_.Name -like 'tmp-*' -or $_.Name -like 'regression-*') -and $_.Name -notlike 'verify-14-sweep*' -and $_.Name -notlike 'cleanup-14*' -and $_.Name -notlike 'document-extract-e2e-result*' })
foreach ($f in $logs) { try { Remove-Item $f.FullName -Force -EA Stop; $l++ } catch { $fail++ } }
'A2A3 removed ' + $l + ' logs/scratch' | Out-File $log -Append -Encoding utf8
$t = 0
foreach ($f in @(Get-ChildItem official-chat-demo -File -Filter '_test-run*.txt')) { try { Remove-Item $f.FullName -Force -EA Stop; $t++ } catch { $fail++ } }
'A4 removed ' + $t + ' test-run files' | Out-File $log -Append -Encoding utf8
if (Test-Path '_shots/gesture-dist/dist') { Remove-Item '_shots/gesture-dist/dist' -Recurse -Force -EA SilentlyContinue; 'A5 removed nested gesture-dist/dist' | Out-File $log -Append -Encoding utf8 }
$after = (Get-ChildItem _shots -Recurse -File -EA SilentlyContinue | Measure-Object Length -Sum).Sum
'AFTER ' + [math]::Round($after/1MB,1) + ' MB, reclaimed ' + [math]::Round(($before-$after)/1MB,1) + ' MB, locked total ' + $fail | Out-File $log -Append -Encoding utf8
'CLEANUP DONE ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding utf8