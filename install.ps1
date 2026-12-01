#requires -version 5.1
<#
    AutoCompress — compresses large videos before they are attached in Discord.
    Installs Vencord (the mod loader), adds the AutoCompress plugin, downloads
    FFmpeg, builds everything and patches the Discord desktop app.
#>

param(
    [string]$InstallDir = "$env:LOCALAPPDATA\Vencord",
    [switch]$SkipDiscordPatch,
    [switch]$SkipFfmpeg,
    [switch]$NoPause
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function Say($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }
function Ok($msg) { Write-Host "  [ok] $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "  [!] $msg" -ForegroundColor Yellow }
function Fail($msg) {
    Write-Host ""
    Write-Host "  [error] $msg" -ForegroundColor Red
    Write-Host ""
    if (-not $NoPause) { Read-Host "Press Enter to close" }
    exit 1
}

# runs an external program and returns its exit code (stderr does not crash the script)
function Run($exe, [string[]]$arguments) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $exe @arguments | Out-Host
        return $LASTEXITCODE
    } catch {
        Write-Host "  $($_.Exception.Message)" -ForegroundColor Red
        return 1
    } finally { $ErrorActionPreference = $prev }
}

# corepack is not always in PATH (or missing entirely) — find a working pnpm runner
function Resolve-Pnpm {
    Refresh-Path

    if (Get-Command corepack -ErrorAction SilentlyContinue) {
        return @{ Exe = "corepack"; Args = @("pnpm") }
    }

    $corepackCmd = Join-Path $env:ProgramFiles "nodejs\corepack.cmd"
    if (Test-Path $corepackCmd) {
        return @{ Exe = $corepackCmd; Args = @() }
    }

    if (Get-Command pnpm -ErrorAction SilentlyContinue) {
        return @{ Exe = "pnpm"; Args = @() }
    }

    if (Get-Command npx -ErrorAction SilentlyContinue) {
        return @{ Exe = "npx"; Args = @("--yes", "pnpm@12.15.0") }
    }

    Fail "pnpm was not found. Install Node.js LTS from https://nodejs.org/ and run the installer again."
}

function Refresh-Path {
    $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $user = [Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path = "$machine;$user"
}

# curl.exe is much faster than Invoke-WebRequest for big files on Windows
function Download-File([string]$url, [string]$destination) {
    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if ($curl) {
        & $curl.Source -L --fail --retry 3 --connect-timeout 30 --max-time 1800 -o $destination $url
        if ($LASTEXITCODE -eq 0 -and (Test-Path $destination)) { return $true }
        Remove-Item $destination -Force -ErrorAction SilentlyContinue
    }

    try {
        Invoke-WebRequest -Uri $url -OutFile $destination -UseBasicParsing
        return (Test-Path $destination)
    } catch {
        return $false
    }
}

function Test-NodeOk {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) { return $false }
    try {
        $ver = (& node -v) -replace "^v", ""
        return ([int]($ver.Split(".")[0]) -ge 22)
    } catch { return $false }
}

function Ensure-Tool($wingetId, $displayName, $command, $manualUrl) {
    Refresh-Path
    if (Get-Command $command -ErrorAction SilentlyContinue) {
        Ok "$displayName is already installed"
        return
    }

    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Fail "$displayName was not found. Install it manually: $manualUrl — then run the installer again."
    }

    Say "Installing $displayName (a UAC prompt may appear — click Yes)"
    Run "winget" @("install", "--id", $wingetId, "-e", "--accept-source-agreements", "--accept-package-agreements") | Out-Null
    Refresh-Path

    if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
        Fail "$displayName still did not appear. Install it manually: $manualUrl — then run the installer again."
    }
    Ok "$displayName installed"
}

# The native plugin reads this file when the Vencord data folder is not the
# same as the source folder (custom -InstallDir).
function Write-FfmpegConfig([string]$ffmpegPath) {
    $targets = @($InstallDir)
    if ($env:APPDATA -and (Test-Path (Join-Path $env:APPDATA "Vencord"))) {
        $targets += (Join-Path $env:APPDATA "Vencord")
    }

    foreach ($target in $targets) {
        try {
            New-Item -ItemType Directory -Force $target | Out-Null
            $configPath = Join-Path $target "ffmpeg-path.txt"
            [System.IO.File]::WriteAllText($configPath, $ffmpegPath, (New-Object System.Text.UTF8Encoding($false)))
        } catch { }
    }
}

function Ensure-Ffmpeg {
    $binDir = Join-Path $InstallDir "bin"
    $ffmpegExe = Join-Path $binDir "ffmpeg.exe"
    $ffprobeExe = Join-Path $binDir "ffprobe.exe"

    if ((Test-Path $ffmpegExe) -and (Test-Path $ffprobeExe)) {
        Ok "FFmpeg is already installed"
        Write-FfmpegConfig $ffmpegExe
        return
    }

    $pathFfmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
    if ($pathFfmpeg) {
        Ok "FFmpeg found in PATH: $($pathFfmpeg.Source)"
        Write-FfmpegConfig $pathFfmpeg.Source
        return
    }

    if (Test-Path $ffmpegExe) {
        Warn "ffprobe.exe was not found, continuing with ffmpeg.exe only"
        Write-FfmpegConfig $ffmpegExe
        return
    }

    if ($SkipFfmpeg) {
        Warn "Skipping the FFmpeg download (-SkipFfmpeg). Video compression will not work until FFmpeg is installed."
        return
    }

    Say "Downloading FFmpeg (about 200 MB, one time — please wait)"
    New-Item -ItemType Directory -Force $binDir | Out-Null

    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    } catch { }

    $zip = Join-Path $env:TEMP "autocompress-ffmpeg.zip"
    $extract = Join-Path $env:TEMP ("autocompress-ffmpeg-" + [guid]::NewGuid().ToString("N"))
    $urls = @(
        "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
        "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
    )

    $downloaded = $false
    foreach ($url in $urls) {
        try {
            Write-Host "  $url"
            if (Download-File $url $zip) {
                $downloaded = $true
                break
            }
            Warn "Download failed, trying another mirror"
        } catch {
            Warn "Download failed: $($_.Exception.Message)"
        }
    }

    if (-not $downloaded) {
        # Last chance: let winget install it and copy the binaries we find.
        if (Get-Command winget -ErrorAction SilentlyContinue) {
            Say "Trying FFmpeg through winget"
            Run "winget" @("install", "--id", "Gyan.FFmpeg", "-e", "--accept-source-agreements", "--accept-package-agreements") | Out-Null
            Refresh-Path

            $wingetFfmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
            if ($wingetFfmpeg) {
                try {
                    Copy-Item $wingetFfmpeg.Source $ffmpegExe -Force
                    $wingetFfprobe = Get-Command ffprobe -ErrorAction SilentlyContinue
                    if ($wingetFfprobe) { Copy-Item $wingetFfprobe.Source $ffprobeExe -Force }
                    Write-FfmpegConfig $ffmpegExe
                    Ok "FFmpeg installed through winget"
                    return
                } catch { }
            }
        }

        Fail "Could not download FFmpeg. Check your internet connection and run Install.bat again. You can also install FFmpeg manually and put ffmpeg.exe and ffprobe.exe into $binDir."
    }

    try {
        New-Item -ItemType Directory -Force $extract | Out-Null
        $extracted = $false
        if (Get-Command tar.exe -ErrorAction SilentlyContinue) {
            $code = Run "tar.exe" @("-xf", $zip, "-C", $extract)
            $extracted = ($code -eq 0)
        }
        if (-not $extracted) {
            Expand-Archive -Path $zip -DestinationPath $extract -Force
        }

        $foundFfmpeg = Get-ChildItem -Path $extract -Recurse -Filter "ffmpeg.exe" -File | Select-Object -First 1
        $foundFfprobe = Get-ChildItem -Path $extract -Recurse -Filter "ffprobe.exe" -File | Select-Object -First 1

        if (-not $foundFfmpeg) { throw "ffmpeg.exe was not found in the downloaded archive." }

        Copy-Item $foundFfmpeg.FullName $ffmpegExe -Force
        if ($foundFfprobe) {
            Copy-Item $foundFfprobe.FullName $ffprobeExe -Force
        } else {
            Warn "ffprobe.exe was not found in the archive — ffmpeg.exe will be used for analysis too"
        }

        Write-FfmpegConfig $ffmpegExe
        Ok "FFmpeg installed into $binDir"
    } catch {
        Fail "Could not unpack FFmpeg: $($_.Exception.Message). You can put ffmpeg.exe and ffprobe.exe into $binDir manually and run the installer again."
    } finally {
        Remove-Item $zip -Force -ErrorAction SilentlyContinue
        Remove-Item $extract -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ""
$pluginsRoot = Join-Path $PSScriptRoot "plugins"
foreach ($pluginFile in @("autoCompression.ts", "autoCompression.web.ts", "autoCompression.native.ts")) {
    if (-not (Test-Path (Join-Path $pluginsRoot $pluginFile))) {
        Fail "plugins\$pluginFile was not found next to install.ps1. Extract the whole archive instead of moving files one by one."
    }
}

Write-Host ""
Write-Host "  ==========================================" -ForegroundColor Magenta
Write-Host "   AutoCompress for Discord — setup" -ForegroundColor Magenta
Write-Host "  ==========================================" -ForegroundColor Magenta

Say "Checking Node.js"
Ensure-Tool "OpenJS.NodeJS.LTS" "Node.js" "node" "https://nodejs.org/ (LTS version)"
if (-not (Test-NodeOk)) { Fail "Node.js 22 or newer is required. Install the LTS build from https://nodejs.org/ and run the installer again." }
Ok "Node.js: $(& node -v)"

Say "Checking Git"
Ensure-Tool "Git.Git" "Git" "git" "https://git-scm.com/download/win"
Ok "Git: $(& git --version)"

if (Test-Path (Join-Path $PSScriptRoot ".git")) {
    Say "Updating DiscordAutoCompression"
    $env:GIT_TERMINAL_PROMPT = "0"
    Push-Location $PSScriptRoot
    try {
        $code = Run "git" @("pull", "--ff-only")
        if ($code -eq 0) { Ok "Updated" }
        else { Warn "Could not update (local changes?), using the current copy" }
    } finally { Pop-Location }
}

Say "Downloading Vencord into $InstallDir"
if (Test-Path (Join-Path $InstallDir "package.json")) {
    Push-Location $InstallDir
    try {
        $code = Run "git" @("pull", "--ff-only")
        if ($code -eq 0) { Ok "Vencord updated" } else { Warn "Update failed, using the existing copy" }
    } finally { Pop-Location }
} else {
    if (Test-Path $InstallDir) { Remove-Item $InstallDir -Recurse -Force }
    New-Item -ItemType Directory -Force (Split-Path $InstallDir) | Out-Null
    $code = Run "git" @("clone", "--depth", "1", "https://github.com/Vendicated/Vencord", $InstallDir)
    if ($code -ne 0) { Fail "Could not download Vencord. Check your internet connection and run the installer again." }
    Ok "Vencord downloaded"
}

Say "Adding the AutoCompress plugin"
$pluginDir = Join-Path $InstallDir "src\userplugins\autoCompression"
$legacyPluginDir = Join-Path $InstallDir "src\userplugins\autoCompression.desktop"
if (Test-Path $legacyPluginDir) { Remove-Item $legacyPluginDir -Recurse -Force }
New-Item -ItemType Directory -Force $pluginDir | Out-Null
Copy-Item (Join-Path $pluginsRoot "autoCompression.ts") (Join-Path $pluginDir "index.ts") -Force
Copy-Item (Join-Path $pluginsRoot "autoCompression.web.ts") (Join-Path $pluginDir "autoCompression.web.ts") -Force
Copy-Item (Join-Path $pluginsRoot "autoCompression.native.ts") (Join-Path $pluginDir "native.ts") -Force
Ok "Plugin installed"

Ensure-Ffmpeg

$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = "0"
$pnpm = Resolve-Pnpm
Push-Location $InstallDir
try {
    Say "Installing dependencies (1-2 minutes)"
    $code = Run $pnpm.Exe ($pnpm.Args + @("install", "--frozen-lockfile"))
    if ($code -ne 0) { Fail "pnpm install failed." }

    Say "Building Vencord"
    $code = Run $pnpm.Exe ($pnpm.Args + @("build"))
    if ($code -ne 0) { Fail "The build failed." }
    Ok "Built"
} finally { Pop-Location }

if ($SkipDiscordPatch) {
    Warn "Skipping the Discord patch (-SkipDiscordPatch)"
} else {
    Say "Closing Discord"
    Get-Process Discord -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 3

    $installer = Join-Path $env:TEMP "VencordInstallerCli.exe"
    if (-not (Test-Path $installer)) {
        Say "Downloading the Vencord installer"
        Invoke-WebRequest -Uri "https://github.com/Vencord/Installer/releases/latest/download/VencordInstallerCli.exe" -OutFile $installer -UseBasicParsing
    }

    Say "Patching Discord (takes one second)"
    $env:VENCORD_USER_DATA_DIR = $InstallDir
    $env:VENCORD_DEV_INSTALL = "1"
    $code = Run $installer @("-install", "-branch", "auto")
    if ($code -ne 0) { Fail "The Vencord installer failed." }

    Say "Starting Discord"
    $updater = Join-Path $env:LOCALAPPDATA "Discord\Update.exe"
    if (Test-Path $updater) {
        Start-Process $updater -ArgumentList "--processStart", "Discord.exe"
    } else {
        Warn "Discord was not found in the default location — start it manually."
    }
}

Write-Host ""
Write-Host "  Done!" -ForegroundColor Green
Write-Host ""
Write-Host "  How it works:" -ForegroundColor White
Write-Host "   - attach or drop a video that is larger than Discord's upload limit"
Write-Host "   - a progress window shows how much is left (for example 37% left)"
Write-Host "   - at 100% the compressed MP4 is attached to your message"
Write-Host "   - press Enter to send it"
Write-Host ""
Write-Host "  Settings: Discord Settings -> Vencord -> Plugins -> AutoCompress" -ForegroundColor White
Write-Host "  FFmpeg:   $InstallDir\bin" -ForegroundColor White
Write-Host ""
Write-Host "  Important: do not delete or move the folder $InstallDir." -ForegroundColor Yellow
Write-Host "  If compression stops working after a Discord update, run this file again." -ForegroundColor Yellow
Write-Host ""
if (-not $NoPause) { Read-Host "Press Enter to close" }
