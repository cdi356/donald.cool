# Sets up the Elucidator console on this PC. Safe to run again.
#
# Open PowerShell as administrator (Start, type powershell, right-click, Run as administrator), then:
#   cd C:\donald.cool\elucidator
#   powershell -ExecutionPolicy Bypass -File .\setup.ps1

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

function Step($text) { Write-Host "`n== $text" -ForegroundColor Yellow }
function Ok($text) { Write-Host "   $text" -ForegroundColor Green }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "Run this from an administrator PowerShell (right-click PowerShell, Run as administrator)." -ForegroundColor Red
    exit 1
}

# ---------------------------------------------------------------- Python
Step "Python"
if (-not (Get-Command py -ErrorAction SilentlyContinue)) {
    winget install -e --id Python.Python.3.13 --accept-source-agreements --accept-package-agreements
    Write-Host "Python is installed. Close this window, open a new administrator PowerShell, and run setup.ps1 again." -ForegroundColor Cyan
    exit 0
}
$python = (& py -3 -c "import sys; print(sys.executable)").Trim()
$pythonw = Join-Path (Split-Path $python) "pythonw.exe"
& py -3 -m pip install --quiet --upgrade psutil
Ok "python at $python, psutil installed"

# ---------------------------------------------------------------- shared folder
Step "Shared folder"
if (-not (Test-Path config.json)) {
    $default = Join-Path $env:USERPROFILE "Share"
    $share = Read-Host "Folder people can download from [$default]"
    if (-not $share) { $share = $default }
    New-Item -ItemType Directory -Force -Path $share | Out-Null
    $roots = [ordered]@{ share = $share }
    $samples = Read-Host "Your samples folder, to browse and preview from anywhere (blank to skip)"
    if ($samples) { $roots.samples = $samples.Trim('"') }
    if ((Read-Host "Also let the console browse your Downloads folder? (y/N)") -eq "y") {
        $roots.downloads = Join-Path $env:USERPROFILE "Downloads"
    }
    $cfg = Get-Content config.example.json -Raw | ConvertFrom-Json
    $cfg.roots = [pscustomobject]$roots
    $cfg | ConvertTo-Json -Depth 5 | Set-Content config.json -Encoding UTF8
    Ok "saved config.json"
} else {
    Ok "config.json already exists, leaving it alone"
}

# ---------------------------------------------------------------- password
Step "Password"
$cfg = Get-Content config.json -Raw | ConvertFrom-Json
if (-not $cfg.password_hash -or (Read-Host "A password is already set. Change it? (y/N)") -eq "y") {
    & py -3 console.py password
}

# ---------------------------------------------------------------- start at boot
Step "Start the console when the PC boots"
# S4U: runs as you, whether or not you're signed in, without storing your Windows password.
$task = "Elucidator Console"
$action = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$here\console.py`"" -WorkingDirectory $here
$atBoot = New-ScheduledTaskTrigger -AtStartup
# Every 5 minutes, start it again if it has stopped. A running copy is left alone.
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $task -Action $action -Trigger $atBoot, $watchdog `
    -Principal $principal -Settings $settings -Force | Out-Null
Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $task
Start-Sleep -Seconds 4
try {
    $pulse = Invoke-RestMethod "http://127.0.0.1:8470/api/pulse" -TimeoutSec 5
    Ok "console is running: open http://127.0.0.1:8470 on this PC"
} catch {
    Write-Host "   console didn't answer. check $here\data\console.log" -ForegroundColor Red
}

# ---------------------------------------------------------------- desk helper
Step "Start the desk helper when you sign in"
# The console runs in Windows' background session, which can't see your mouse and keyboard or open
# tray apps. desk.py runs in your own session: it tells the console when you're at the PC, and keeps Ollama started.
$desk = "Elucidator Desk"
$deskAction = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$here\desk.py`"" -WorkingDirectory $here
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$deskWatchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)
$deskPrincipal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $desk -Action $deskAction -Trigger $atLogon, $deskWatchdog `
    -Principal $deskPrincipal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $desk
Ok "desk helper is running"

# ---------------------------------------------------------------- stay awake
Step "Keep the PC awake when plugged in"
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
Ok "sleep and hibernate are off (the screen can still turn off)"

# ---------------------------------------------------------------- right-click > Send to
Step "Right-click, Send to, donald.cool link"
$sendTo = Join-Path $env:APPDATA "Microsoft\Windows\SendTo\donald.cool link.cmd"
@"
@echo off
py -3 "$here\console.py" share %* --copy
echo.
pause
"@ | Set-Content $sendTo -Encoding ASCII
Ok "right-click any file, Send to, donald.cool link: makes a 3-day link and copies it"

# ---------------------------------------------------------------- Cloudflare Tunnel
Step "Cloudflare Tunnel"
if (Get-Service cloudflared -ErrorAction SilentlyContinue) {
    Ok "the tunnel service is already installed"
} else {
    if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
        winget install -e --id Cloudflare.cloudflared --accept-source-agreements --accept-package-agreements
    }
    Write-Host @"
   Last step, in the Cloudflare dashboard:
     1. Zero Trust > Networks > Tunnels > Create a tunnel > Cloudflared. Name it elucidator.
     2. Pick Windows. Copy the command it shows (cloudflared.exe service install ...)
        and run it in THIS window. It contains a secret token: don't paste it anywhere else.
     3. Public hostname: subdomain pc, domain donald.cool, type HTTP, URL 127.0.0.1:8470
        and another: subdomain play, type HTTP, URL 127.0.0.1:8470 (yes, the console: it guards the sim)
        and one more: subdomain ai, type HTTP, URL 127.0.0.1:8470 (the AI chat page, also guarded by the console)
     4. Open https://pc.donald.cool on your phone with Wi-Fi off.
"@ -ForegroundColor Cyan
}

Write-Host "`nDone." -ForegroundColor Green
