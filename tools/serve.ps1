# CodeVision 로컬 앱 서버 (Windows PowerShell 5.1).
# app/ 폴더만 127.0.0.1 로 내보낸다. 외부 모듈과 컴파일 없이 .NET 소켓과 런스페이스만 쓴다.
param(
    [string]$Root,
    [int]$Port = 3817,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$PingPath = '/__codevision/ping'
$IdHeader = 'X-CodeVision-Local'
$MaxConnections = 128

function Say([string]$Text = '', [ConsoleColor]$Color = [ConsoleColor]::Gray) {
    # 콘솔에는 유니코드로 바로 쓰이므로 코드 페이지(949, 65001)와 무관하다.
    $Host.UI.WriteLine($Color, $Host.UI.RawUI.BackgroundColor, $Text)
}

function Open-App([string]$Url) {
    if ($NoBrowser) { return }
    try { [void][Diagnostics.Process]::Start($Url) }
    catch { Say '  브라우저를 자동으로 열지 못했습니다. 위 주소를 직접 입력하세요.' Yellow }
}

# 이미 떠 있는 서버가 "같은 폴더의 우리 앱"인지 확인한다.
function Test-OwnServer([int]$P, [string]$Id) {
    $c = New-Object Net.Sockets.TcpClient
    try {
        if (-not $c.ConnectAsync('127.0.0.1', $P).Wait(1000)) { return $false }
        $s = $c.GetStream()
        $s.ReadTimeout = 2000
        $s.WriteTimeout = 1000
        $q = [Text.Encoding]::ASCII.GetBytes("GET $PingPath HTTP/1.1`r`nHost: 127.0.0.1:$P`r`nConnection: close`r`n`r`n")
        $s.Write($q, 0, $q.Length)
        $buf = New-Object byte[] 4096
        $text = ''
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while ($text.Length -lt 4096 -and $clock.ElapsedMilliseconds -lt 3000) {
            $n = $s.Read($buf, 0, $buf.Length)
            if ($n -le 0) { break }
            $text += [Text.Encoding]::ASCII.GetString($buf, 0, $n)
        }
        return $text.Contains("${IdHeader}: $Id`r`n")
    }
    catch { return $false }
    finally { $c.Close() }
}

# 연결 하나를 끝까지 처리한다. 연결마다 별도 런스페이스에서 돈다.
$Worker = {
    param($Client, [string]$Root, [int]$Port, [string]$Id, [string]$PingPath, [string]$IdHeader, $Active)
    $ErrorActionPreference = 'Stop'

    $mime = @{
        '.html' = 'text/html; charset=utf-8'; '.css' = 'text/css; charset=utf-8'
        '.js' = 'text/javascript; charset=utf-8'; '.mjs' = 'text/javascript; charset=utf-8'
        '.json' = 'application/json; charset=utf-8'; '.txt' = 'text/plain; charset=utf-8'
        '.wasm' = 'application/wasm'; '.onnx' = 'application/octet-stream'
        '.png' = 'image/png'; '.jpg' = 'image/jpeg'; '.jpeg' = 'image/jpeg'; '.webp' = 'image/webp'
        '.svg' = 'image/svg+xml'; '.ico' = 'image/x-icon'; '.woff2' = 'font/woff2'
    }
    $cacheable = '.wasm', '.onnx', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff2'
    $reason = @{ 200 = 'OK'; 304 = 'Not Modified'; 400 = 'Bad Request'; 403 = 'Forbidden'; 404 = 'Not Found'
        405 = 'Method Not Allowed'; 431 = 'Request Header Fields Too Large'; 500 = 'Internal Server Error' }
    $common = "${IdHeader}: $Id`r`n" + (@(
            'Cross-Origin-Opener-Policy: same-origin'
            'Cross-Origin-Embedder-Policy: require-corp'
            'Cross-Origin-Resource-Policy: same-origin'
            'X-Content-Type-Options: nosniff'
            "Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        ) -join "`r`n") + "`r`n"
    $latin = [Text.Encoding]::GetEncoding(28591)
    $ordinal = [StringComparison]::Ordinal

    function Send-Head([int]$Status, [string]$Extra, [long]$Length, [bool]$Keep, [byte[]]$Body) {
        $h = "HTTP/1.1 $Status $($reason[$Status])`r`nDate: $([DateTime]::UtcNow.ToString('R'))`r`n$common$Extra"
        if ($Status -ne 304) { $h += "Content-Length: $Length`r`n" }
        $h += $(if ($Keep) { "Connection: keep-alive`r`n`r`n" } else { "Connection: close`r`n`r`n" })
        $b = $latin.GetBytes($h)
        if ($Body) { $b = [byte[]]($b + $Body) }
        $stream.Write($b, 0, $b.Length)
    }
    function Send-Text([int]$Status, [string]$Text, [bool]$Head, [bool]$Keep, [string]$Extra = '') {
        $body = [Text.Encoding]::UTF8.GetBytes($Text)
        $x = "Content-Type: text/plain; charset=utf-8`r`nCache-Control: no-store`r`n$Extra"
        Send-Head $Status $x $body.Length $Keep $(if ($Head) { $null } else { $body })
    }
    # 요청 경로를 app/ 안의 실제 파일로 바꾼다. 조금이라도 이상하면 $null.
    function Resolve-AppFile([string]$RawPath) {
        $p = [Uri]::UnescapeDataString($RawPath)
        if ($p -eq '/') { $p = '/index.html' }
        # 역슬래시, 드라이브/대체 스트림(:), 이중 인코딩(%), 와일드카드, 제어 문자
        if ($p -match '[\\:%*?"<>|\x00-\x1f\x7f]') { return $null }
        $current = $Root
        foreach ($seg in $p.Substring(1).Split('/')) {
            if ($seg -eq '' -or $seg[0] -eq '.' -or $seg -match '[. ]$') { return $null }
            if ($seg -match '^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(\.|$)') { return $null }
            $current = $current + '\' + $seg
            $info = New-Object IO.FileInfo $current
            if ([int]$info.Attributes -eq -1) { return $null }
            # 심볼릭 링크와 정션은 모두 거부한다. OneDrive 파일도 ReparsePoint 이지만
            # LinkType 이 비어 있으므로 통과한다.
            if (($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
                (@($info.LinkType) -match 'SymbolicLink|Junction')) { return $null }
        }
        $full = [IO.Path]::GetFullPath($current)
        if (-not $full.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) { return $null }
        if (-not [IO.File]::Exists($full)) { return $null }
        return $full
    }

    try {
        $Client.NoDelay = $true
        $Client.SendBufferSize = 262144
        $stream = $Client.GetStream()
        $stream.WriteTimeout = 60000
        $buf = New-Object byte[] 8192
        $pending = ''
        $keep = $true
        while ($keep) {
            # 요청 헤더 읽기. 말없이 열려 있는 연결은 15초 뒤에 닫는다.
            $clock = [Diagnostics.Stopwatch]::StartNew()
            while (($end = $pending.IndexOf("`r`n`r`n", $ordinal)) -lt 0) {
                if ($pending.Length -gt 32768) { Send-Text 431 'Header too large' $false $false; return }
                $left = 15000 - $clock.ElapsedMilliseconds
                if ($left -le 0) { return }
                $stream.ReadTimeout = [int]$left
                $n = $stream.Read($buf, 0, $buf.Length)
                if ($n -le 0) { return }
                $pending += $latin.GetString($buf, 0, $n)
            }
            $lines = $pending.Substring(0, $end) -split "`r`n"
            $pending = $pending.Substring($end + 4)

            if ($lines[0] -cnotmatch '^([A-Z]+) (/[^ ]*) HTTP/1\.([01])$') { Send-Text 400 'Bad request' $false $false; break }
            $method = $Matches[1]; $target = $Matches[2]; $keep = $Matches[3] -eq '1'
            $headers = @{}
            for ($i = 1; $i -lt $lines.Length; $i++) {
                $c = $lines[$i].IndexOf(':')
                if ($c -gt 0) { $headers[$lines[$i].Substring(0, $c).Trim()] = $lines[$i].Substring($c + 1).Trim() }
            }
            if ($headers['Connection'] -match '\bclose\b') { $keep = $false }
            $head = $method -ceq 'HEAD'

            if ($method -cne 'GET' -and -not $head) { Send-Text 405 'Method not allowed' $false $false "Allow: GET, HEAD`r`n"; break }
            if ($headers['Transfer-Encoding'] -or ($headers['Content-Length'] -and $headers['Content-Length'] -ne '0')) {
                Send-Text 400 'Request body not allowed' $head $false; break
            }
            # 다른 사이트가 자기 도메인을 127.0.0.1 로 돌려 접근하는 것(DNS rebinding)을 막는다.
            if ($headers['Host'] -notin "127.0.0.1:$Port", "localhost:$Port") { Send-Text 403 'Forbidden host' $head $false; break }

            $path = $target.Split('?')[0]
            if ($path -ceq $PingPath) { Send-Text 200 'codevision-local' $head $keep; continue }

            $file = $null
            try { $file = Resolve-AppFile $path } catch { $file = $null }
            $fs = $null
            if ($file) {
                try { $fs = New-Object IO.FileStream $file, 'Open', 'Read', 'ReadWrite, Delete', 65536, 'SequentialScan' } catch { $fs = $null }
            }
            if (-not $fs) { Send-Text 404 'Not found' $head $keep; continue }
            try {
                $ext = [IO.Path]::GetExtension($file).ToLowerInvariant()
                $type = $mime[$ext]
                if (-not $type) { $type = 'application/octet-stream' }
                $length = $fs.Length
                $etag = '"{0:x}-{1:x}"' -f [IO.File]::GetLastWriteTimeUtc($file).Ticks, $length
                $cache = $(if ($cacheable -contains $ext) { 'public, max-age=3600' } else { 'no-cache' })
                $extra = "Content-Type: $type`r`nCache-Control: $cache`r`nETag: $etag`r`n"
                if ($headers['If-None-Match'] -and $headers['If-None-Match'].Contains($etag)) { Send-Head 304 $extra 0 $keep; continue }
                Send-Head 200 $extra $length $keep
                if ($head) { continue }
                $chunk = New-Object byte[] ([int][Math]::Max(1, [Math]::Min(262144, $length)))
                $left = $length
                while ($left -gt 0) {
                    $n = $fs.Read($chunk, 0, [int][Math]::Min($chunk.Length, $left))
                    if ($n -le 0) { return }   # 보내는 도중 파일이 줄었다. 연결을 끊어 알린다.
                    $stream.Write($chunk, 0, $n)
                    $left -= $n
                }
            }
            finally { $fs.Dispose() }
        }
        # 오류 응답 뒤 남은 입력을 조금 비워야 브라우저가 응답을 받기 전에 연결이 끊기지 않는다.
        $Client.Client.Shutdown([Net.Sockets.SocketShutdown]::Send)
        $stream.ReadTimeout = 500
        for ($i = 0; $i -lt 64 -and $stream.Read($buf, 0, $buf.Length) -gt 0; $i++) { }
    }
    catch { }   # 브라우저가 연결을 끊은 경우 등. 이 연결만 끝낸다.
    finally {
        $Client.Close()
        $gone = $null
        [void]$Active.TryRemove($Client.GetHashCode(), [ref]$gone)
    }
}

$exitCode = 0
$listener = $null
$rawKeys = $false
try {
    try { $Host.UI.RawUI.WindowTitle = 'CodeVision' } catch { }
    if (-not $Root) { $Root = [IO.Path]::Combine($PSScriptRoot, '..\app') }
    $Root = [IO.Path]::GetFullPath($Root).TrimEnd('\')
    if (-not [IO.File]::Exists($Root + '\index.html')) {
        throw "앱 파일을 찾지 못했습니다: $Root\index.html`r`n  압축 파일이라면 전체를 푼 다음 START.cmd를 다시 실행하세요."
    }
    $sha = New-Object Security.Cryptography.SHA256CryptoServiceProvider
    $id = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Root.ToLowerInvariant())), 0, 8).Replace('-', '').ToLowerInvariant()

    $url = $null
    for ($p = $Port; $p -le $Port + 20; $p++) {
        $busy = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Port -eq $p }).Count -gt 0
        if (-not $busy) {
            $l = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback), $p
            $l.Server.ExclusiveAddressUse = $true
            try { $l.Start(200); $listener = $l; $url = "http://127.0.0.1:$p/"; break }
            catch { $l.Stop() }   # 방금 다른 프로그램이 가져갔거나 Windows가 예약한 포트
        }
        if (Test-OwnServer $p $id) {
            $url = "http://127.0.0.1:$p/"
            Say
            Say '  CodeVision이 이미 켜져 있습니다. 브라우저만 다시 엽니다.' White
            Say "  주소: $url" Cyan
            Open-App $url
            if (-not $NoBrowser) { [Threading.Thread]::Sleep(3000) }
            return
        }
    }
    if (-not $listener) { throw "$Port~$($Port + 20)번 포트를 모두 다른 프로그램이 쓰고 있습니다. 컴퓨터를 다시 시작한 뒤 실행해 보세요." }

    $active = New-Object 'Collections.Concurrent.ConcurrentDictionary[int,object]'
    [void][Threading.ThreadPool]::SetMinThreads(32, 32)
    $pool = [RunspaceFactory]::CreateRunspacePool(1, $MaxConnections)
    $pool.Open()
    $jobs = New-Object Collections.ArrayList
    $workerText = $Worker.ToString()

    # Ctrl+C를 일반 키로 받아 직접 끝낸다. cmd의 "일괄 작업을 끝내시겠습니까"가 뜨지 않는다.
    try { [Console]::TreatControlCAsInput = $true; [void][Console]::KeyAvailable; $rawKeys = $true } catch { }

    Say
    Say '  CodeVision이 켜졌습니다.' White
    Say
    Say "  주소: $url" Cyan
    Say '  브라우저가 열리지 않으면 위 주소를 주소창에 입력하세요.'
    Say
    Say '  이 창을 닫으면 앱이 꺼집니다.' Yellow
    Say '  사진은 이 컴퓨터 밖으로 나가지 않습니다.' Green
    Say
    Open-App $url

    $accept = $null
    while ($true) {
        if ($rawKeys) {
            $stop = $false
            while ([Console]::KeyAvailable) {
                $k = [Console]::ReadKey($true)
                if ($k.Key -eq 'C' -and ($k.Modifiers -band [ConsoleModifiers]::Control)) { $stop = $true }
            }
            if ($stop) { break }
        }
        try {
            if (-not $accept) { $accept = $listener.AcceptTcpClientAsync() }
            if ($accept.Wait(200)) {
                $client = $accept.Result
                $accept = $null
                $active[$client.GetHashCode()] = $client
                $ps = [PowerShell]::Create()
                $ps.RunspacePool = $pool
                [void]$ps.AddScript($workerText).AddArgument($client).AddArgument($Root).AddArgument($p).AddArgument($id).AddArgument($PingPath).AddArgument($IdHeader).AddArgument($active)
                [void]$jobs.Add(@($ps, $ps.BeginInvoke()))
            }
        }
        catch { $accept = $null; [Threading.Thread]::Sleep(20) }
        for ($i = $jobs.Count - 1; $i -ge 0; $i--) {
            if ($jobs[$i][1].IsCompleted) {
                try { [void]$jobs[$i][0].EndInvoke($jobs[$i][1]) } catch { }
                $jobs[$i][0].Dispose()
                $jobs.RemoveAt($i)
            }
        }
    }
}
catch {
    $exitCode = 1
    Say
    Say "  실행하지 못했습니다. $($_.Exception.Message)" Red
}
finally {
    if ($rawKeys) { try { [Console]::TreatControlCAsInput = $false } catch { } }
    if ($listener) {
        $listener.Stop()
        # 열린 연결을 끊으면 기다리던 작업이 모두 바로 끝난다. 그래도 안 끝나면 강제로 끝낸다.
        if ($active) { foreach ($c in @($active.Values)) { try { $c.Close() } catch { } } }
        $closed = $true
        if ($pool) { try { $closed = $pool.BeginClose($null, $null).AsyncWaitHandle.WaitOne(3000) } catch { $closed = $false } }
        if (-not $closed) { [Environment]::Exit($exitCode) }
    }
}
exit $exitCode
