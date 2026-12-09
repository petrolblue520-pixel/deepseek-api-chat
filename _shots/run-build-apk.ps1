$log = '_shots/build-apk-141.log'
'BUILD START ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Encoding utf8
$out = & powershell -ExecutionPolicy Bypass -File ./android/build-apk.ps1 2>&1 | Out-String
('EXIT=' + $LASTEXITCODE) | Out-File $log -Append -Encoding utf8
$out | Out-File $log -Append -Encoding utf8
'BUILD DONE ' + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding utf8
