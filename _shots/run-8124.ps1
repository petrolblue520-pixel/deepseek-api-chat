$log = '_shots/imgfix-8124.txt'
'RUN START ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Encoding utf8
$out = & node _shots/image-status-e2e.mjs --cdp=9591 --mock=9995 --page=http://127.0.0.1:8124/ 2>&1 | Out-String
('EXIT=' + $LASTEXITCODE) | Out-File $log -Append -Encoding utf8
$out | Out-File $log -Append -Encoding utf8
'RUN DONE ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding utf8
