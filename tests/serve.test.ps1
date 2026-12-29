# serve.ps1 / START.cmd 실제 실행 시험. Windows PowerShell 5.1에서 실행:
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests\serve.test.ps1
# 임시 폴더에 복사해 시험하고, 이 스크립트가 띄운 프로세스와 임시 폴더만 지운다.
param([int]$Port = 43817)
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath("$PSScriptRoot\..")
$base = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'cvserve-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$site = "$base\시험 폴더 (1) & 전시"
$app = "$site\app"
$script:failed = 0
$started = New-Object Collections.ArrayList
$held = New-Object Collections.ArrayList
$latin = [Text.Encoding]::GetEncoding(28591)

function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
    if (-not $Ok) { $script:failed++ }
    Write-Host ('{0}  {1}  {2}' -f $(if ($Ok) { 'PASS' } else { 'FAIL' }), $Name, $Detail) -ForegroundColor $(if ($Ok) { 'Green' } else { 'Red' })
}
Add-Type -TypeDefinition @'
using System; using System.IO; using System.Text; using System.Net.Sockets; using System.Threading.Tasks; using System.Runtime.InteropServices;
public static class Cv {
  // Returns {header text, body bytes as string length or -1 when truncated, milliseconds, body sample}
  public static string[] Req(int port, string raw, int timeout) {
    var sw = System.Diagnostics.Stopwatch.StartNew();
    using (var c = new TcpClient()) {
      c.ReceiveBufferSize = 262144; c.Connect("127.0.0.1", port); c.ReceiveTimeout = timeout;
      var s = c.GetStream(); var q = Encoding.GetEncoding(28591).GetBytes(raw); s.Write(q, 0, q.Length);
      var b = new byte[262144]; var h = new StringBuilder(); int end = -1; long body = 0; string sample = "";
      int n;
      while ((n = s.Read(b, 0, b.Length)) > 0) {
        if (end < 0) {
          h.Append(Encoding.GetEncoding(28591).GetString(b, 0, n));
          end = h.ToString().IndexOf("\r\n\r\n", StringComparison.Ordinal);
          if (end >= 0) { body = h.Length - end - 4; sample = h.ToString().Substring(end + 4, (int)Math.Min(body, 4000)); }
        } else { body += n; if (sample.Length < 4000) sample += Encoding.GetEncoding(28591).GetString(b, 0, Math.Min(n, 4000)); }
      }
      string t = h.ToString();
      return new[] { end < 0 ? t : t.Substring(0, end + 2), body.ToString(), sw.ElapsedMilliseconds.ToString(), sample };
    }
  }
  public static Task<string[]> ReqAsync(int port, string raw, int timeout) { return Task.Factory.StartNew(() => Req(port, raw, timeout), TaskCreationOptions.LongRunning); }

  [DllImport("kernel32", SetLastError=true)] static extern bool FreeConsole();
  [DllImport("kernel32", SetLastError=true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32")] static extern IntPtr GetConsoleWindow();
  [DllImport("kernel32")] public static extern uint GetConsoleOutputCP();
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFile(string n, uint a, uint s, IntPtr x, uint d, uint f, IntPtr t);
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool ReadConsoleOutputCharacter(IntPtr h, StringBuilder b, uint n, int coord, out uint r);
  [DllImport("user32")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Explicit, CharSet=CharSet.Unicode)] struct Rec {
    [FieldOffset(0)] public short Type; [FieldOffset(4)] public int Down; [FieldOffset(8)] public short Rep; [FieldOffset(10)] public short Vk;
    [FieldOffset(12)] public short Scan; [FieldOffset(14)] public char Ch; [FieldOffset(16)] public int Ctrl; }
  [DllImport("kernel32", EntryPoint="WriteConsoleInputW", SetLastError=true)] static extern bool WriteConsoleInput(IntPtr h, Rec[] r, uint n, out uint w);
  // Runs in a throwaway helper process: attaches to the console of pid.
  public static string Con(uint pid, string action) {
    FreeConsole();
    if (!AttachConsole(pid)) return "attach failed " + Marshal.GetLastWin32Error();
    if (action == "close") { PostMessage(GetConsoleWindow(), 0x10, IntPtr.Zero, IntPtr.Zero); return "ok"; }
    if (action == "ctrlc") {
      IntPtr i = CreateFile("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero); uint w;
      var r = new[] { new Rec { Type=1, Down=1, Rep=1, Vk=0x43, Scan=0x2E, Ch=(char)3, Ctrl=8 }, new Rec { Type=1, Down=0, Rep=1, Vk=0x43, Scan=0x2E, Ch=(char)3, Ctrl=8 } };
      return WriteConsoleInput(i, r, 2, out w) ? "ok" : "write failed";
    }
    IntPtr o = CreateFile("CONOUT$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    var sb = new StringBuilder(4000); uint got; ReadConsoleOutputCharacter(o, sb, 2400, 0, out got);
    return "cp=" + GetConsoleOutputCP() + " " + sb.ToString(0, (int)Math.Min(got, (uint)sb.Length));
  }
}
'@

function Req([string]$Target, [string]$Method = 'GET', [string]$Extra = '', [string]$HostName = "127.0.0.1:$script:P", [int]$Timeout = 20000) {
    $r = [Cv]::Req($script:P, "$Method $Target HTTP/1.1`r`nHost: $HostName`r`nConnection: close`r`n$Extra`r`n", $Timeout)
    [pscustomobject]@{ Status = [int]($r[0] -split ' ')[1]; Head = $r[0]; Length = [long]$r[1]; Ms = [int]$r[2]; Text = $r[3] }
}
function Descendants([int]$Id) {
    foreach ($c in Get-CimInstance Win32_Process -Filter "ParentProcessId=$Id") { [int]$c.ProcessId; Descendants $c.ProcessId }
}
# START.cmd 를 숨긴 새 콘솔에서 실행한다.
function Launch([string]$Prefix = '', [int]$At = $Port) {
    $si = New-Object Diagnostics.ProcessStartInfo "$env:SystemRoot\System32\cmd.exe", "/d /s /c `"$Prefix`"$site\START.cmd`" -NoBrowser -Port $At`""
    $si.UseShellExecute = $true; $si.WindowStyle = 'Hidden'; $si.WorkingDirectory = $env:SystemRoot
    $x = [Diagnostics.Process]::Start($si); [void]$started.Add($x); $x
}
function Wait-Up([int]$At) {
    $t = [Diagnostics.Stopwatch]::StartNew()
    while ($t.ElapsedMilliseconds -lt 20000) {
        try { $r = [Cv]::Req($At, "GET /__codevision/ping HTTP/1.1`r`nHost: 127.0.0.1:$At`r`nConnection: close`r`n`r`n", 3000); if ($r[0] -match 'X-CodeVision-Local') { return $t.ElapsedMilliseconds } } catch { }
        Start-Sleep -Milliseconds 100
    }
    return -1
}
function Console-Do([int]$ProcId, [string]$Action) {
    $out = "$base\screen.txt"
    if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out }
    $h = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$base\helper.ps1`" $ProcId $Action"
    [void]$started.Add($h); [void]$h.WaitForExit(20000)
    # 'close' 는 도우미도 같은 콘솔에 붙어 있어 함께 끝날 수 있다.
    if (Test-Path -LiteralPath $out) { [IO.File]::ReadAllText($out) } else { '' }
}

try {
    [void](New-Item -ItemType Directory -Force "$app\sub", "$site\tools", "$base\outside")
    Copy-Item "$repo\START.cmd" $site; Copy-Item "$repo\tools\serve.ps1" "$site\tools"
    $mime = [ordered]@{ html = 'text/html'; css = 'text/css'; js = 'text/javascript'; mjs = 'text/javascript'; json = 'application/json'; wasm = 'application/wasm'; onnx = 'application/octet-stream'; png = 'image/png'; woff2 = 'font/woff2'; svg = 'image/svg+xml'; txt = 'text/plain' }
    foreach ($e in $mime.Keys) { [IO.File]::WriteAllText("$app\t.$e", "body-$e") }
    [IO.File]::WriteAllText("$app\index.html", '<h1>ok</h1>'); [IO.File]::WriteAllText("$app\한글 파일.txt", 'hangul')
    [IO.File]::WriteAllText("$app\empty.txt", '')
    [IO.File]::WriteAllText("$site\secret.txt", 'SECRET'); [IO.File]::WriteAllText("$base\outside\secret.txt", 'SECRET')
    Set-Content -LiteralPath "$app\t.txt" -Stream hidden -Value 'SECRET'
    [void](cmd /c mklink /J "$app\junction" "$base\outside")
    $sym = $true; try { [void](New-Item -ItemType SymbolicLink -Path "$app\link.txt" -Target "$base\outside\secret.txt") } catch { $sym = $false }
    $fs = [IO.File]::Create("$app\big.onnx"); $rnd = New-Object byte[] 1048576; (New-Object Random 1).NextBytes($rnd); 1..60 | ForEach-Object { $fs.Write($rnd, 0, $rnd.Length) }; $fs.Close()
    $src = [IO.File]::ReadAllText($PSCommandPath); $cs = [regex]::Match($src, "(?s)Add-Type -TypeDefinition @'.*?\n'@").Value
    [IO.File]::WriteAllText("$base\helper.ps1", "param([int]`$ProcId,[string]`$Action)`r`n$cs`r`n[IO.File]::WriteAllText(`"`$PSScriptRoot\screen.txt`", [Cv]::Con(`$ProcId, `$Action))", (New-Object Text.UTF8Encoding $true))

    Write-Host "PowerShell $($PSVersionTable.PSVersion)  folder: $site"
    $server = Launch; $P = $Port; $ms = Wait-Up $Port
    Check 'START.cmd starts in a folder with spaces/Korean/()/&' ($ms -ge 0) "$ms ms"
    if ($ms -lt 0) { throw 'server did not start' }
    $serverIds = @($server.Id) + @(Descendants $server.Id)
    $ends = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Port -eq $Port } | ForEach-Object { "$($_.Address)" })
    Check 'binds 127.0.0.1 only' (($ends -join ',') -eq '127.0.0.1') ($ends -join ',')

    foreach ($e in $mime.Keys) {
        $r = Req "/t.$e"
        $cache = if ($e -in 'wasm', 'onnx', 'png', 'woff2', 'svg') { 'max-age' } else { 'no-cache' }
        Check "MIME+cache .$e" ($r.Status -eq 200 -and $r.Head -match "Content-Type: $([regex]::Escape($mime[$e]))(;|\r)" -and $r.Head -match "Cache-Control: [^\r]*$cache" -and $r.Text -eq "body-$e")
    }
    $r = Req '/'
    $want = "Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`r`n"
    Check 'index + security headers' ($r.Text -eq '<h1>ok</h1>' -and $r.Head.Contains($want) -and $r.Head -match 'Opener-Policy: same-origin\r' -and $r.Head -match 'Embedder-Policy: require-corp\r' -and $r.Head -match 'Resource-Policy: same-origin\r' -and $r.Head -match 'nosniff\r')
    $r = Req '/t.js?v=1'; Check 'query string ignored' ($r.Status -eq 200)
    $etag = [regex]::Match($r.Head, 'ETag: (\S+)').Groups[1].Value
    $r = Req '/t.js' 'GET' "If-None-Match: $etag`r`n"; Check 'unchanged file 304' ($r.Status -eq 304 -and $r.Length -eq 0)
    [IO.File]::WriteAllText("$app\t.js", 'edited!'); $r = Req '/t.js' 'GET' "If-None-Match: $etag`r`n"; Check 'edited file served on refresh' ($r.Text -eq 'edited!')
    $r = Req ('/' + [Uri]::EscapeDataString('한글 파일.txt')); Check 'Korean file name' ($r.Text -eq 'hangul')
    $r = Req '/empty.txt'; Check 'empty file' ($r.Status -eq 200 -and $r.Length -eq 0)
    $r = Req '/big.onnx' 'HEAD'; Check 'HEAD: length, no body' ($r.Status -eq 200 -and $r.Length -eq 0 -and $r.Head -match 'Content-Length: 62914560\r')
    foreach ($t in '/nope.html', '/sub', '/sub/', '/nope/x.js') { Check "404 $t" ((Req $t).Status -eq 404) }
    foreach ($m in 'POST', 'PUT', 'DELETE', 'OPTIONS') { $r = Req '/' $m; Check "$m refused" ($r.Status -eq 405 -and $r.Head -match 'Allow: GET, HEAD') }
    $r = [Cv]::Req($P, "POST / HTTP/1.1`r`nHost: 127.0.0.1:$P`r`nContent-Length: 100000`r`n`r`n" + ('x' * 100000), 5000); Check 'POST with body gets a clean 405' ($r[0] -match '^HTTP/1.1 405')
    Check 'foreign Host refused' ((Req '/' 'GET' '' 'evil.example').Status -eq 403)

    $bad = '/../secret.txt', '/sub/../../secret.txt', '/%2e%2e/secret.txt', '/%2E%2E%2Fsecret.txt', '/..%5csecret.txt', '/..\secret.txt', '/%252e%252e/secret.txt', '/%252e%252e%252fsecret.txt',
        '/%c0%ae%c0%ae/secret.txt', '/....//secret.txt', '/.. /secret.txt'.Replace(' ', '%20'), '//127.0.0.1/c$/Windows/win.ini', '/C:/Windows/win.ini', '/C%3A/Windows/win.ini', '/%5c%5c%3f%5cC:%5cWindows%5cwin.ini',
        '/t.txt:hidden', '/t.txt%3Ahidden', '/t.txt::$DATA', '/t.txt.', '/t.txt%20', '/t.txt%00.png', '/NUL', '/CON', '/COM1.txt', '/junction/secret.txt', '/%'
    if ($sym) { $bad += '/link.txt' } else { Write-Host 'SKIP  file symlink (no privilege to create one)' -ForegroundColor Yellow }
    foreach ($t in $bad) { $r = Req $t; Check "blocked $t" ($r.Status -in 400, 404 -and $r.Text -notmatch 'SECRET') "$($r.Status)" }
    $r = [Cv]::Req($P, "GET http://127.0.0.1:$P/ HTTP/1.1`r`nHost: 127.0.0.1:$P`r`n`r`n", 5000); Check 'absolute-form target refused' ($r[0] -match ' 400 ')
    $r = [Cv]::Req($P, "garbage`r`n`r`n", 5000); Check 'garbage refused' ($r[0] -match ' 400 ')

    $r = Req '/big.onnx'; $solo = $r.Ms
    Check '60 MB file complete' ($r.Length -eq 62914560) ('{0} ms, {1:n0} MB/s' -f $solo, (60000 / $solo))
    # 조용한 연결 40개(20개는 헤더를 반만 보냄)를 열어 둔 채 동시 요청
    1..40 | ForEach-Object { $c = New-Object Net.Sockets.TcpClient '127.0.0.1', $P; if ($_ % 2) { $b = $latin.GetBytes("GET / HTTP/1.1`r`nHo"); $c.GetStream().Write($b, 0, $b.Length) }; [void]$held.Add($c) }
    $get = { param($u) "GET $u HTTP/1.1`r`nHost: 127.0.0.1:$P`r`nConnection: close`r`n`r`n" }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $big = @(1..6 | ForEach-Object { [Cv]::ReqAsync($P, (& $get '/big.onnx'), 30000) }); $small = @(1..30 | ForEach-Object { [Cv]::ReqAsync($P, (& $get '/t.css'), 30000) })
    [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]($big + $small)); $total = $sw.ElapsedMilliseconds
    $worst = ($small | ForEach-Object { [int]$_.Result[2] } | Measure-Object -Maximum).Maximum
    Check '40 idle sockets + 6x60 MB + 30 small, all complete' (@($big | Where-Object { $_.Result[1] -eq '62914560' }).Count -eq 6 -and @($small | Where-Object { $_.Result[3] -eq 'body-css' }).Count -eq 30 -and $worst -lt 10000) ('{0} ms total, {1:n0} MB/s, slowest small {2} ms' -f $total, (360000 / $total), $worst)
    $held | ForEach-Object { $_.Close() }; $held.Clear()
    # 한 연결에서 keep-alive 두 번
    $r = [Cv]::Req($P, "GET /t.css HTTP/1.1`r`nHost: 127.0.0.1:$P`r`n`r`n" + (& $get '/t.css'), 5000); Check 'keep-alive reuse' (([regex]::Matches($r[3], 'body-css')).Count -eq 2)
    1..10 | ForEach-Object { $c = New-Object Net.Sockets.TcpClient '127.0.0.1', $P; $b = $latin.GetBytes((& $get '/big.onnx')); $c.GetStream().Write($b, 0, $b.Length); [void]$c.GetStream().Read((New-Object byte[] 1000), 0, 1000); $c.Client.LingerState = New-Object Net.Sockets.LingerOption $true, 0; $c.Close() }
    Check 'survives 10 aborted downloads' ((Req '/').Status -eq 200)

    $second = Launch
    Check 'second launch exits 0, no second copy' ($second.WaitForExit(20000) -and $second.ExitCode -eq 0 -and -not @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Port -eq $Port + 1 }).Count)

    $screen = Console-Do $serverIds[-1] 'read'
    $texts = "http://127.0.0.1:$Port/", '이 창을 닫으면 앱이 꺼집니다', '사진은 이 컴퓨터 밖으로 나가지 않습니다'
    $plain = $screen -replace '\0', ''
    Check 'Korean text on screen, default code page' (@($texts | Where-Object { $plain.Contains($_) }).Count -eq 3) $screen.Substring(0, [Math]::Min(8, $screen.Length))
    1..5 | ForEach-Object { [void]$held.Add((New-Object Net.Sockets.TcpClient '127.0.0.1', $P)) }
    [void](Console-Do $serverIds[-1] 'ctrlc'); $sw = [Diagnostics.Stopwatch]::StartNew()
    $exited = $server.WaitForExit(10000); $ms = $sw.ElapsedMilliseconds; Start-Sleep -Milliseconds 500   # conhost 정리 시간
    Check 'Ctrl+C with open connections stops server and cmd (exit 0)' ($exited -and $server.ExitCode -eq 0 -and -not @(Get-Process -Id $serverIds -ErrorAction SilentlyContinue).Count) "$ms ms, exit $(if ($exited) { $server.ExitCode })"
    $held | ForEach-Object { $_.Close() }; $held.Clear()

    $server = Launch 'chcp 65001 >nul & '; $ms = Wait-Up $Port
    Check 'restart right away gets the same port' ($ms -ge 0) "$ms ms"
    $serverIds = @($server.Id) + @(Descendants $server.Id)
    $screen = Console-Do $serverIds[-1] 'read'; $plain = $screen -replace '\0', ''
    Check 'Korean text on screen, UTF-8 code page' ($screen.StartsWith('cp=65001') -and @($texts | Where-Object { $plain.Contains($_) }).Count -eq 3) $screen.Substring(0, [Math]::Min(8, $screen.Length))
    $busy = [Cv]::ReqAsync($P, (& $get '/big.onnx'), 5000)
    [void](Console-Do $serverIds[-1] 'close'); [void]$server.WaitForExit(8000); Start-Sleep -Milliseconds 500
    Check 'closing the window leaves no process' (-not @(Get-Process -Id $serverIds -ErrorAction SilentlyContinue).Count)

    foreach ($addr in 'Loopback', 'Any') {
        $other = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::$addr), $Port; $other.Start()
        try {
            $server = Launch; $ms = Wait-Up ($Port + 1); Check "port taken by another program ($addr): uses next" ($ms -ge 0) "$ms ms"
            $second = Launch; Check '  second launch finds it there' ($second.WaitForExit(20000) -and $second.ExitCode -eq 0)
        }
        finally { $other.Stop(); foreach ($i in @(Descendants $server.Id) + $server.Id) { Stop-Process -Id $i -Force -ErrorAction SilentlyContinue } }
    }
}
catch { $script:failed++; Write-Host "ERROR $_ $($_.ScriptStackTrace)" -ForegroundColor Red }
finally {
    foreach ($c in $held) { $c.Close() }
    foreach ($x in $started) { if (-not $x.HasExited) { foreach ($i in @(Descendants $x.Id) + $x.Id) { Stop-Process -Id $i -Force -ErrorAction SilentlyContinue } } }
    Start-Sleep -Milliseconds 500
    if (Test-Path -LiteralPath "$app\junction") { [IO.Directory]::Delete("$app\junction") }   # 링크만 지운다
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
    Check 'temp folder removed' (-not (Test-Path -LiteralPath $base))
}
Write-Host "failed: $script:failed"
exit [int]($script:failed -gt 0)
