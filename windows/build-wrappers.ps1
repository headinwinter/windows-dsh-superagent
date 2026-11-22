# Builds the Windows shims dsh-superagent needs, using only what ships with Windows.
#
#   powershell -ExecutionPolicy Bypass -File windows\build-wrappers.ps1 `
#       -AgentName agent `
#       -Gh "C:\Users\me\.local\bin\gh.exe" `
#       -LarkCli "C:\Program Files\nodejs\node_modules\@larksuite\cli\bin\lark-cli.exe" `
#       -GitUsr "C:\Program Files\Git\usr\bin"
#
# It writes, into <OutDir> (default: %USERPROFILE%\.local\bin):
#   env.exe            a minimal `env` (Git for Windows' own cannot be copied onto PATH)
#   gh-<agent>.exe     the agent's GitHub CLI, signed in with its own GH_CONFIG_DIR
#   lark-bot.exe       the Feishu bot CLI, pinned to its own LARKSUITE_CLI_CONFIG_DIR
#   sh.exe             a forwarder to Git's sh, which the prepare command runs
#
# Copy env.exe and sh.exe somewhere already on PATH (Git's `cmd` directory works), or keep this
# directory on PATH.

param(
    [string]$OutDir = (Join-Path $env:USERPROFILE '.local\bin'),
    [string]$AgentName = 'agent',
    [string]$Gh = '',
    [string]$LarkCli = '',
    [string]$GitUsr = 'C:\Program Files\Git\usr\bin',
    [string]$FeishuConfigDir = (Join-Path $env:USERPROFILE '.lark-cli-dsh-superagent')
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "C# compiler not found at $csc" }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function Build([string]$source, [string]$out) {
    if (Test-Path $out) { Remove-Item -Force $out -ErrorAction SilentlyContinue }
    & $csc /nologo /target:exe "/out:$out" $source | Out-Null
    if (-not (Test-Path $out)) { throw "failed to build $out" }
    Write-Output "built $out"
}

# 1. A minimal env, needed by every CLI probe and by git's credential helper.
Build (Join-Path $here 'env-shim.cs') (Join-Path $OutDir 'env.exe')

# 2. A forwarder for Git's sh, which the Execution prepare command runs.
$shTarget = Join-Path $GitUsr 'sh.exe'
if (Test-Path $shTarget) {
    Build (Join-Path $here 'cli-wrapper.cs') (Join-Path $OutDir 'sh.exe')
    Set-Content -Path (Join-Path $OutDir 'sh.target') -Value $shTarget -Encoding UTF8
}

# 3. The agent's GitHub CLI, isolated from the operator's own gh login.
if ($Gh) {
    $name = "gh-$AgentName"
    Build (Join-Path $here 'cli-wrapper.cs') (Join-Path $OutDir "$name.exe")
    Set-Content -Path (Join-Path $OutDir "$name.target") -Value $Gh -Encoding UTF8
    Set-Content -Path (Join-Path $OutDir "$name.env") -Value "GH_CONFIG_DIR=$(Join-Path $env:USERPROFILE ".config\gh-$AgentName")" -Encoding UTF8
}

# 4. The Feishu bot CLI, pinned to the bot-only configuration directory.
if ($LarkCli) {
    Build (Join-Path $here 'cli-wrapper.cs') (Join-Path $OutDir 'lark-bot.exe')
    Set-Content -Path (Join-Path $OutDir 'lark-bot.target') -Value $LarkCli -Encoding UTF8
    Set-Content -Path (Join-Path $OutDir 'lark-bot.env') -Value @(
        "LARKSUITE_CLI_CONFIG_DIR=$FeishuConfigDir",
        'LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1',
        'LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1'
    ) -Encoding UTF8
}

Write-Output ''
Write-Output "Next:"
Write-Output "  & `"$OutDir\gh-$AgentName.exe`" auth login"
Write-Output "  & `"$OutDir\gh-$AgentName.exe`" api user --jq .login"