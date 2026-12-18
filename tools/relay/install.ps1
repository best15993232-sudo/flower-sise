# install.ps1  (꽃시세 노트북 중계 설치)
#
# 관리자 PowerShell 에서 아래 한 줄로 실행합니다.
#   irm https://raw.githubusercontent.com/best15993232-sudo/flower-sise/main/tools/relay/install.ps1 | iex
#
# 하는 일
#  1. C:\ProgramData\FlowerRelay 폴더를 만들고 SYSTEM·관리자만 열 수 있게 잠급니다.
#  2. relay.ps1 을 내려받아 그 폴더에 둡니다.
#  3. aT 키를 물어보고(화면에 안 보임), 입구 비밀번호는 새로 만들어
#     둘 다 윈도우 DPAPI(이 컴퓨터 범위)로 암호화해서 저장합니다.
#  4. 작업 스케줄러에 두 작업을 SYSTEM 계정으로 등록합니다.
#     FlowerRelay Main  : 매일 8, 11, 14, 18시 / 금 12, 16시 / 월 5시
#     FlowerRelay Check : 10분마다 (시트가 부탁한 날짜만)
#     로그온 여부와 관계없이 실행, 절전 모드 해제, 놓친 실행은 바로 실행, 배터리여도 실행
#  5. 입구 비밀번호를 화면에 한 번 보여 주고 클립보드에 복사합니다. (Apps Script 스크립트 속성 RELAY_TOKEN 에 붙여 넣기)
# 다시 실행하면 저장된 비밀 값을 그대로 쓸지 물어봅니다.

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Security

$Dir = 'C:\ProgramData\FlowerRelay'
$Raw = 'https://raw.githubusercontent.com/best15993232-sudo/flower-sise/main'
$WebApp = 'https://script.google.com/macros/s/AKfycby-1gJpGq0LCEElClwnqWNcODmryI2nTRHpvwplnkIj6iP-iT5G3n4sC2Yhs5OaBKyZ/exec'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
    Write-Host '관리자 권한이 아닙니다. 시작 버튼 > PowerShell 오른쪽 클릭 > 관리자 권한으로 실행 후 다시 붙여 넣으세요.' -ForegroundColor Red
    return
}

function Protect([string]$text) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($text)
    $enc = [Security.Cryptography.ProtectedData]::Protect($bytes, $null,
        [Security.Cryptography.DataProtectionScope]::LocalMachine)
    return [Convert]::ToBase64String($enc)
}

function Read-Hidden([string]$prompt) {
    $sec = Read-Host -Prompt $prompt -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

# 1. 폴더와 권한 (SYSTEM = S-1-5-18, Administrators = S-1-5-32-544)
Write-Host '1/5 폴더 만들기...'
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
& icacls $Dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw '폴더 권한 설정 실패' }

# 2. relay.ps1
Write-Host '2/5 프로그램 내려받기...'
$code = Invoke-RestMethod -Uri ($Raw + '/tools/relay/relay.ps1') -UseBasicParsing
[IO.File]::WriteAllText((Join-Path $Dir 'relay.ps1'), $code, (New-Object Text.UTF8Encoding $true))
$conf = @{ url = $WebApp } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $Dir 'config.json'), $conf, (New-Object Text.UTF8Encoding $false))

# 3. 비밀 값
Write-Host '3/5 비밀 값 저장...'
$secretFile = Join-Path $Dir 'secrets.json'
$keep = $false
if (Test-Path $secretFile) {
    $ans = Read-Host '이미 저장된 aT 키와 입구 비밀번호가 있습니다. 그대로 쓸까요? (Y = 그대로, N = 새로 입력)'
    $keep = ($ans -notmatch '^[Nn]')
}
$token = $null
if (-not $keep) {
    $atKey = Read-Hidden 'aT 키를 붙여 넣고 Enter (화면에 보이지 않아요)'
    if ($atKey.Length -lt 10) { throw 'aT 키가 너무 짧습니다. 다시 실행해 주세요.' }
    $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $buf = New-Object byte[] 32
    $rng.GetBytes($buf)
    $token = -join ($buf | ForEach-Object { $chars[$_ % $chars.Length] })
    $secret = @{ atKey = (Protect $atKey); token = (Protect $token) } | ConvertTo-Json
    [IO.File]::WriteAllText($secretFile, $secret, (New-Object Text.UTF8Encoding $false))
    $atKey = $null
}

# 4. 작업 스케줄러
Write-Host '4/5 작업 스케줄러 등록...'
$ps = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$script = Join-Path $Dir 'relay.ps1'
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)

$main = @()
foreach ($h in 8, 11, 14, 18) { $main += New-ScheduledTaskTrigger -Daily -At ('{0}:00' -f $h) }
foreach ($h in 12, 16) { $main += New-ScheduledTaskTrigger -Weekly -DaysOfWeek Friday -At ('{0}:00' -f $h) }
$main += New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At '5:00'
$mainAction = New-ScheduledTaskAction -Execute $ps `
    -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $script + '" -Mode main')
Register-ScheduledTask -TaskName 'FlowerRelay Main' -Action $mainAction -Trigger $main `
    -Principal $principal -Settings $settings -Description '꽃시세: aT 경매 자료를 받아 시트로 보냄 (정해진 시각)' -Force | Out-Null

$check = New-ScheduledTaskTrigger -Daily -At '0:03'
$check.Repetition = (New-ScheduledTaskTrigger -Once -At '0:03' -RepetitionInterval (New-TimeSpan -Minutes 10) `
    -RepetitionDuration (New-TimeSpan -Hours 24)).Repetition
$checkAction = New-ScheduledTaskAction -Execute $ps `
    -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $script + '" -Mode check')
Register-ScheduledTask -TaskName 'FlowerRelay Check' -Action $checkAction -Trigger $check `
    -Principal $principal -Settings $settings -Description '꽃시세: 시트가 부탁한 aT 날짜만 받아 보냄 (10분마다)' -Force | Out-Null

# 5. 끝
Write-Host '5/5 설치 끝.' -ForegroundColor Green
if ($token) {
    try { Set-Clipboard -Value $token; $copied = ' (클립보드에 복사해 두었어요)' } catch { $copied = '' }
    Write-Host ''
    Write-Host ('입구 비밀번호' + $copied + ':') -ForegroundColor Yellow
    Write-Host $token -ForegroundColor Yellow
    Write-Host 'Apps Script 프로젝트 설정 > 스크립트 속성 > RELAY_TOKEN 값에 붙여 넣으세요.'
    Write-Host '이 비밀번호는 채팅이나 다른 곳에 붙여 넣지 마세요.'
} else {
    Write-Host '저장된 비밀 값을 그대로 씁니다. (RELAY_TOKEN 은 바꾸지 않아도 됩니다)'
}
