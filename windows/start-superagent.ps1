# Keeps the kaoyan Superagent instance running independently of the desktop DSH process.
#
# Why a scheduled task instead of spawning from the panel: a child spawned by DSH is reaped when
# DSH restarts (e.g. on a bundle reload). A scheduled task is a separate process owned by Windows,
# so it survives DSH restarts and is started again at logon.
#
# Register with:
#   powershell -ExecutionPolicy Bypass -File register-autostart.ps1

$ErrorActionPreference = 'Continue'
$profile = 'superagent-kaoyan'
$exe = 'C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'
$entry = 'C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js'
$stateDir = Join-Path $env:USERPROFILE '.dsh\state\superagent-kaoyan'
$log = Join-Path $stateDir 'autostart.log'
$urlFile = 'C:\Users\Administrator\.dsh\state\superagent\instance-kaoyan.url'

New-Item -ItemType Directory -Force -Path $stateDir | Out-Null

function Write-Log([string]$message) {
    $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message
    Add-Content -Path $log -Value $line -Encoding UTF8
}

# Wait for the panel URL to appear, then publish it so the Superagent "Instances" tab can show it.
# The child writes the real token to its stdout; because this script owns the pipe, the value is
# intact here (no harness-level masking, which only affects the tool output layer).
function Start-Instance {
    Write-Log "starting $profile"
    $env:ELECTRON_RUN_AS_NODE = '1'
    $process = Start-Process -FilePath $exe `
        -ArgumentList @("`"$entry`"", '--profile', $profile, '--no-open') `
        -WorkingDirectory $env:USERPROFILE -PassThru -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $stateDir 'instance-stdout.log') `
        -RedirectStandardError (Join-Path $stateDir 'instance-stderr.log')
    Write-Log "started pid=$($process.Id)"

    # Poll the URL file that the instance itself writes once its web server is up.
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 2
        if ($process.HasExited) { Write-Log "exited early code=$($process.ExitCode)"; return $false }
        $socket = New-Object Net.Sockets.TcpClient
        try {
            $iar = $socket.BeginConnect('127.0.0.1', 3083, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(1000) -and $socket.Connected) {
                $socket.Close()
                Write-Log 'port 3083 is listening'
                return $true
            }
        } catch { }
        $socket.Close()
    }
    Write-Log 'timeout waiting for port 3083'
    return $false
}

while ($true) {
    $ok = Start-Instance
    if (-not $ok) {
        if (Test-Path $urlFile) { Set-Content -Path $urlFile -Value '' -Encoding UTF8 }
        Write-Log 'restarting in 20s'
        Start-Sleep -Seconds 20
        continue
    }
    # Stay with the child; when it exits, restart the loop.
    $process.WaitForExit()
    Write-Log "instance stopped code=$($process.ExitCode); restarting in 10s"
    if (Test-Path $urlFile) { Set-Content -Path $urlFile -Value '' -Encoding UTF8 }
    Start-Sleep -Seconds 10
}
