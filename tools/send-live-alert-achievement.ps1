<#
.SYNOPSIS
    Zero-dependency external 'LAEV' achievement feeder for Live Alerts (Windhawk).

.DESCRIPTION
    Delivers achievement unlock and progress JSON payloads to Live Alerts using either:
      - WM_COPYDATA (dwData = 0x4C414556 / 'LAEV') directly to Windhawk.LiveAlerts (default, works even if localhost bridge is off), OR
      - Localhost HTTP bridge (POST http://127.0.0.1:6469/event).

    Also supports a -WatchJsonl mode for tailing JSON-lines event logs produced by
    Playnite scripts, RetroAchievements watchers, GOG Galaxy helpers, or emulator
    trackers (RPCS3, PCSX2, Dolphin).

.EXAMPLE
    # Send a single Gold achievement with cover art backdrop
    .\send-live-alert-achievement.ps1 `
      -Game "Elden Ring" `
      -Title "Shardbearer Malenia" `
      -Description "Defeated Shardbearer Malenia" `
      -Tier "gold" `
      -Rarity 6.4 `
      -IconPath "C:\Art\malenia_badge.png" `
      -CoverPath "C:\Art\elden_ring_hero.jpg"

.EXAMPLE
    # Send a progress update (no unlock sound / history entry until Unlocked is true)
    .\send-live-alert-achievement.ps1 `
      -Game "Hades" `
      -Title "Thorn of Thanatos" `
      -Unlocked:$false -Progress 7 -MaxProgress 10

.EXAMPLE
    # Tail a JSON-lines file emitted by a RetroAchievements / Playnite / emulator watcher
    .\send-live-alert-achievement.ps1 -WatchJsonl "$env:LOCALAPPDATA\RetroAchievements\events.jsonl"
#>

[CmdletBinding(DefaultParameterSetName = 'Single')]
param(
    [Parameter(ParameterSetName = 'Single', Mandatory = $true)]
    [string]$Title,

    [Parameter(ParameterSetName = 'Single')]
    [string]$Game = "",

    [Parameter(ParameterSetName = 'Single')]
    [string]$Description = "",

    [Parameter(ParameterSetName = 'Single')]
    [string]$Source = "powershell",

    [Parameter(ParameterSetName = 'Single')]
    [string]$AppId = "",

    [Parameter(ParameterSetName = 'Single')]
    [string]$AchievementId = "",

    [Parameter(ParameterSetName = 'Single')]
    [string]$IconPath = "",

    [Parameter(ParameterSetName = 'Single')]
    [string]$CoverPath = "",

    [Parameter(ParameterSetName = 'Single')]
    [ValidateSet("", "bronze", "silver", "gold", "platinum")]
    [string]$Tier = "",

    [Parameter(ParameterSetName = 'Single')]
    [double]$Rarity = -1.0,

    [Parameter(ParameterSetName = 'Single')]
    [bool]$Unlocked = $true,

    [Parameter(ParameterSetName = 'Single')]
    [double]$Progress = 1.0,

    [Parameter(ParameterSetName = 'Single')]
    [double]$MaxProgress = 1.0,

    [Parameter(ParameterSetName = 'Single')]
    [long]$UnlockTime = 0,

    [Parameter(ParameterSetName = 'Watch', Mandatory = $true)]
    [string]$WatchJsonl,

    [ValidateSet("wm_copydata", "http")]
    [string]$Transport = "wm_copydata",

    [int]$BridgePort = 6469
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ($Transport -eq "wm_copydata") {
    $cs = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class LiveAlertsIpc {
    private const uint WM_COPYDATA = 0x004A;
    private static readonly IntPtr LAEV_TAG = new IntPtr(0x4C414556);

    [StructLayout(LayoutKind.Sequential)]
    private struct COPYDATASTRUCT {
        public IntPtr dwData;
        public int cbData;
        public IntPtr lpData;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindWindowW(string lpClassName, string lpWindowName);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessageTimeoutW(
        IntPtr hWnd, uint Msg, IntPtr wParam, ref COPYDATASTRUCT lParam,
        uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

    public static bool SendJson(string utf8Json) {
        IntPtr hwnd = FindWindowW("Windhawk.LiveAlerts", null);
        if (hwnd == IntPtr.Zero) return false;

        byte[] bytes = Encoding.UTF8.GetBytes(utf8Json);
        IntPtr mem = Marshal.AllocHGlobal(bytes.Length);
        try {
            Marshal.Copy(bytes, 0, mem, bytes.Length);
            COPYDATASTRUCT cds = new COPYDATASTRUCT {
                dwData = LAEV_TAG,
                cbData = bytes.Length,
                lpData = mem
            };
            IntPtr result;
            IntPtr ok = SendMessageTimeoutW(hwnd, WM_COPYDATA, IntPtr.Zero, ref cds, 0x0002 /*SMTO_ABORTIFHUNG*/, 1500, out result);
            return ok != IntPtr.Zero && result != IntPtr.Zero;
        } finally {
            Marshal.FreeHGlobal(mem);
        }
    }
}
"@
    if (-not ("LiveAlertsIpc" -as [type])) {
        Add-Type -TypeDefinition $cs -Language CSharp | Out-Null
    }
}

function Send-LiveAlertJson {
    param([Parameter(Mandatory = $true)][string]$JsonPayload)

    if ($Transport -eq "http") {
        $uri = "http://127.0.0.1:$BridgePort/event"
        $null = Invoke-RestMethod -Uri $uri -Method Post -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($JsonPayload)) -TimeoutSec 2
        return $true
    }
    return [LiveAlertsIpc]::SendJson($JsonPayload)
}

if ($PSCmdlet.ParameterSetName -eq 'Watch') {
    if (-not (Test-Path -LiteralPath $WatchJsonl)) {
        New-Item -ItemType File -Path $WatchJsonl -Force | Out-Null
    }
    Write-Host "[LiveAlerts Feeder] Watching $WatchJsonl via $Transport... (Ctrl+C to stop)"
    Get-Content -LiteralPath $WatchJsonl -Tail 0 -Wait -Encoding UTF8 | ForEach-Object {
        $line = $_.Trim()
        if ($line.Length -eq 0 -or -not $line.StartsWith("{")) { return }
        try {
            $sent = Send-LiveAlertJson -JsonPayload $line
            if (-not $sent) {
                Write-Warning "Live Alerts window not found or rejected payload."
            }
        } catch {
            Write-Warning "Failed to forward event: $_"
        }
    }
    return
}

$payload = [ordered]@{
    type        = "achievement"
    source      = $Source
    game        = $Game
    title       = $Title
    description = $Description
    unlocked    = $Unlocked
    progress    = $Progress
    maxProgress = $MaxProgress
}

if ($AppId) { $payload.appId = $AppId }
if ($AchievementId) { $payload.achievementId = $AchievementId }
if ($IconPath) { $payload.iconPath = $IconPath }
if ($CoverPath) { $payload.coverPath = $CoverPath }
if ($Tier) { $payload.tier = $Tier }
if ($Rarity -ge 0.0 -and $Rarity -le 100.0) { $payload.rarity = $Rarity }
if ($UnlockTime -gt 0) {
    $payload.unlockTime = $UnlockTime
} elseif ($Unlocked) {
    $payload.unlockTime = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
}

$json = $payload | ConvertTo-Json -Compress -Depth 4
$delivered = Send-LiveAlertJson -JsonPayload $json
if (-not $delivered) {
    Write-Error "Could not deliver achievement to Live Alerts (is the Windhawk mod active?)."
    exit 1
}
Write-Host "Delivered achievement '$Title' to Live Alerts via $Transport."
