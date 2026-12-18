# relay.ps1  (꽃시세 노트북 중계)
#
# aT가 구글 서버를 막아서, 이 노트북이 aT 경매 자료를 대신 받아 시트 웹 앱으로 보냅니다.
# 작업 스케줄러가 SYSTEM 계정으로 실행합니다. 직접 열어 고칠 일은 없습니다.
#   -Mode main  : 정해진 시각 (매일 8, 11, 14, 18시 / 금 12, 16시 / 월 5시). 오늘과 이번 주 월·수·금 + 시트가 부탁한 날짜
#   -Mode check : 10분마다. 시트가 부탁한 날짜만 (없으면 바로 끝)
#
# 비밀 값(aT 키, 입구 비밀번호)은 C:\ProgramData\FlowerRelay\secrets.json 에
# 윈도우 DPAPI(이 컴퓨터 범위)로 암호화돼 있고, 그 폴더는 SYSTEM 과 관리자만 열 수 있습니다.
# 기록: C:\ProgramData\FlowerRelay\relay.log

param([ValidateSet('main', 'check')][string]$Mode = 'check')

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Security

$Dir = 'C:\ProgramData\FlowerRelay'
$LogFile = Join-Path $Dir 'relay.log'
$AtEndpoint = 'http://flower.at.or.kr/api/returnData.api'

$script:Hide = @()
function Hide-Secret([string]$text) {
    foreach ($s in $script:Hide) { if ($s) { $text = $text.Replace($s, '***') } }
    return $text
}

function Write-Log([string]$msg) {
    try {
        if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 1MB) {
            Move-Item $LogFile ($LogFile + '.old') -Force
        }
        $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + " [$Mode] " + (Hide-Secret $msg)
        Add-Content -Path $LogFile -Value $line -Encoding UTF8
    } catch { }
}

function Unprotect([string]$b64) {
    $bytes = [Convert]::FromBase64String($b64)
    $plain = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null,
        [Security.Cryptography.DataProtectionScope]::LocalMachine)
    return [Text.Encoding]::UTF8.GetString($plain)
}

function Call-Sheet($body) {
    $body.token = $script:Token
    $json = $body | ConvertTo-Json -Compress -Depth 5
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    return Invoke-RestMethod -Uri $script:Url -Method Post -Body $bytes `
        -ContentType 'application/json; charset=utf-8' -TimeoutSec 180 -UseBasicParsing
}

function Get-AtXml([string]$date) {
    $url = $AtEndpoint + '?kind=f001&serviceKey=' + [Uri]::EscapeDataString($script:AtKey) +
        '&baseDate=' + $date + '&flowerGubn=1&dataType=xml&countPerPage=5000'
    $res = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 120 `
        -UserAgent 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
    $bytes = $res.RawContentStream.ToArray()
    $head = [Text.Encoding]::ASCII.GetString($bytes, 0, [Math]::Min(300, $bytes.Length))
    $enc = 'utf-8'
    if ($head -match 'encoding="([^"]+)"') { $enc = $Matches[1] }
    return [Text.Encoding]::GetEncoding($enc).GetString($bytes)
}

try {
    $conf = Get-Content (Join-Path $Dir 'config.json') -Raw | ConvertFrom-Json
    $secret = Get-Content (Join-Path $Dir 'secrets.json') -Raw | ConvertFrom-Json
    $script:Url = $conf.url
    $script:AtKey = Unprotect $secret.atKey
    $script:Token = Unprotect $secret.token
    $script:Hide = @($script:AtKey, [Uri]::EscapeDataString($script:AtKey), $script:Token)
} catch {
    Write-Log ('설정 읽기 실패: ' + $_.Exception.Message)
    exit 1
}

try {
    $need = Call-Sheet @{ action = 'need'; mode = $Mode }
} catch {
    Write-Log ('시트에 연결 못 함: ' + $_.Exception.Message)
    exit 1
}
if (-not $need.ok) {
    Write-Log ('시트가 거절함: ' + $need.error)
    exit 1
}
$dates = @($need.dates)
if ($dates.Count -eq 0) { exit 0 }

$sent = @()
$failed = @()
foreach ($d in $dates) {
    try {
        $xml = Get-AtXml $d
        $r = Call-Sheet @{ action = 'push'; date = $d; xml = $xml }
        if ($r.ok) {
            $sent += $d
            Write-Log ("$d 보냄 " + $r.rows + '행')
        } else {
            $failed += ("$d " + $r.error)
            Write-Log ("$d 시트가 거절함: " + $r.error)
        }
    } catch {
        $msg = Hide-Secret $_.Exception.Message
        if ($msg.Length -gt 150) { $msg = $msg.Substring(0, 150) }
        $failed += ("$d " + $msg)
        Write-Log ("$d 실패: " + $msg)
    }
}

try {
    $null = Call-Sheet @{ action = 'done'; mode = $Mode; sent = $sent; failed = $failed }
} catch {
    Write-Log ('결과 보고 실패: ' + $_.Exception.Message)
    exit 1
}
if ($failed.Count -gt 0) { exit 2 }
exit 0
