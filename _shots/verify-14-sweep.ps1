$ErrorActionPreference = 'Continue'
$log = '_shots/verify-14-sweep.txt'
'SWEEP START ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | Out-File $log -Encoding utf8
$probes = New-Object System.Collections.ArrayList
[void]$probes.Add(@{n='i18n-count'; a=@()})
[void]$probes.Add(@{n='gesture-check'; a=@('--dist=official-chat-demo/dist','--allow-dist')})
[void]$probes.Add(@{n='pointer-mode-check'; a=@()})
[void]$probes.Add(@{n='mobile-enter-check'; a=@()})
[void]$probes.Add(@{n='input-click-enter-check'; a=@()})
[void]$probes.Add(@{n='single-file-e2e'; a=@()})
[void]$probes.Add(@{n='freeze-window-check'; a=@()})
[void]$probes.Add(@{n='katex-overlap-check'; a=@('--port','9411')})
[void]$probes.Add(@{n='attachment-viewer-e2e'; a=@()})
[void]$probes.Add(@{n='school-vision-e2e'; a=@()})
[void]$probes.Add(@{n='vision-policy-e2e'; a=@()})
[void]$probes.Add(@{n='vision-settings-e2e'; a=@()})
[void]$probes.Add(@{n='document-extract-e2e'; a=@()})
foreach ($p in $probes) {
  $t0 = Get-Date
  $out = & node ('_shots/' + $p.n + '.mjs') $p.a 2>&1 | Out-String
  $code = $LASTEXITCODE
  $keep = @()
  foreach ($ln in ($out -split "`n")) {
    if ($ln -match 'RESULT|passed|failed|OK=|FAIL ') { $keep += $ln.Trim() }
  }
  $tailText = ($keep | Select-Object -Last 2) -join ' ;; '
  if ($tailText.Length -gt 150) { $tailText = $tailText.Substring(0,150) }
  $line = '{0,-26} exit={1}  {2,5:N0}s  {3}' -f $p.n, $code, ((Get-Date) - $t0).TotalSeconds, $tailText
  $line | Out-File $log -Append -Encoding utf8
  Write-Output $line
}
'SWEEP DONE ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding utf8