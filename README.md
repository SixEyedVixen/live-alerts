# Live Alerts

**Author:** [SixEyedVixen](https://github.com/SixEyedVixen)  
**Target:** Windhawk (`explorer.exe` isolated tool host — works in both Portable and Installed Windhawk)

Live Alerts is the desktop overlay I wanted for my own setup: a deeply customizable Direct2D HUD for Windows that stays out of the way until something matters. It has **True Deep Sleep** idle parking, **real game FPS** through Windows ETW (no RTSS or Afterburner), **achievement alerts from Exoplanetes**, and modular **Discord Phoenix (over Discord RPC, no plugins) and desktop** integration across Tiers 1–3.

---

## Works with Exoplanetes

Live Alerts pairs with [**Exoplanetes**](https://github.com/SixEyedVixen/Exoplanetes), the game launcher I also made, for PowerToys Command Palette or as a standalone app. Exoplanetes finds your games across Steam, Epic, GOG, Xbox, emulators and local folders, and watches for new achievement unlocks. Live Alerts shows them. You can use either one on its own.

Here's how they work together:

- **Achievement popups:** with its achievement watcher on, Exoplanetes sends every new unlock (Steam, Steam emulators, Ubisoft emulators, Achievement Watcher data, and RetroAchievements for emulator games) using the payload below. It includes the game's cover (`coverPath`) for the card backdrop and accent tint, `rarity` when it's known, and `platinum` for the unlock that completes a game.
- **Game sessions:** Exoplanetes sends `{"type":"game","state":"start"}` when a game it launched actually starts, and `"stop"` when it closes, so the **Achievements tab** only shows while you're playing.
- **Transport:** `WM_COPYDATA` to the Live Alerts window first (it wakes the overlay from Deep Sleep), then the localhost bridge (`POST http://127.0.0.1:6469/event`) as a fallback. Everything stays on your PC.

To set it up, leave **`AchievementAlertsEnabled`** on here, and in Exoplanetes turn on the achievement watcher in **Configure Emulators, Achievements & IGDB...**. I've put the full details in the [Exoplanetes README](https://github.com/SixEyedVixen/Exoplanetes#works-with-live-alerts).

---

## Repository Contents

- [`live-alerts.wh.cpp`](./live-alerts.wh.cpp) — Full Windhawk mod source (`@id live-alerts`).
- [`tools/send-live-alert-achievement.ps1`](./tools/send-live-alert-achievement.ps1) — Zero-dependency PowerShell `'LAEV'` achievement feeder & JSONL log watcher (for RetroAchievements, Playnite, GOG, RPCS3/PCSX2/Dolphin, or testing).

---

## Installation (Windhawk)

1. Open **Windhawk** and click **Create a new mod** (or edit an existing local mod).
2. Paste the entire contents of [`live-alerts.wh.cpp`](./live-alerts.wh.cpp).
3. Click **Compile mod**, then **Exit editing mode**.
4. Open the **Settings** tab to configure every feature toggle.

---

## Highlights & Deep Customization

### 1. True Deep Sleep & Hotkey-Only Mode (`Behavior`)
- **`StartHidden: true`** — Starts completely hidden until summoned via hotkey (default **Ctrl+Alt+D**).
- **`DeepSleepWhenHidden: true`** — Drops Direct2D surfaces, GDI DIB buffers, marquee caches, artwork/cover caches, and the synthesized chime buffer, calls `SetProcessWorkingSetSize(-1, -1)`, and pauses background threads (Media, Lyrics, Weather, Notifications, Bluetooth, Audio/WASAPI, Discord RPC/Bridge, ETW FPS) with 0% periodic polling while hidden.
- **`WakeMode`** — Choose whether the hidden overlay wakes on alerts + hover (`all`), alerts/media only (`events`), or strictly hotkey-only (`hotkey`, zero background wakes).
- **`DisableHooksWhenSleeping: true`** — Uninstalls global low-level mouse/keyboard hooks while asleep.

### 2. Achievement Suite (`Modules` — Exoplanetes, Localhost Bridge & External Feeders)
- **`AchievementAlertsEnabled: true`** — Toggle native achievement unlock and progress popups on/off in Mod Settings (`Modules`).
- **`AchievementAlertsOnlyInGames: true`** — Popups (and the chime) only appear while the foreground app is recognised as a game: an exe under a Steam/Epic/GOG/Xbox/EA/Ubisoft/Riot/Amazon/itch library folder, a known emulator, a window title or install path containing the game's name, a fullscreen app that isn't a browser/editor/media player/chat app/launcher, or an exe listed in `AchievementGameProcesses`. A plain `\Games\` folder doesn't count by itself, since launchers and tools often live there too. Achievements still waiting in the queue are dropped if you leave the game. Unlocks are always added to the Achievements history. The **Achievements tab only appears while a game session is active**: Exoplanetes (with its achievement watcher on) sends `{"type":"game","state":"start"}` when it launches a game and `"stop"` when its session tracker sees the game close; an unlock while a game is in front also starts a session. The island follows the game's process (by pid, or by finding an exe in its install folder for up to 60 s after a launcher start) and removes the tab 30 s after the game closes. Nothing polls in between; it only waits on the process handle.
- **`AchievementAlertDurationMs: 5500`** — Configurable display duration per alert (`1500`–`15000` ms) with automatic FIFO queueing, a **`+N` queue badge** when multiple unlocks arrive together, and click-to-dismiss.
- **Dedicated Achievements Dashboard Tab (`AchievementDashboardTab: true`):** Keeps the last 20 session unlocks in memory (text-only while closed, with lazy 64×64 thumbnails loaded only while viewing the tab), shows a session unlock counter, supports wheel scrolling, clear-all, and **1-click Discord Webhook sharing** per unlock.
- **Rarity / Tier Styling, Shimmer & Sound Cue:** Supports optional `"tier"` (`bronze` / `silver` / `gold` / `platinum`) and `"rarity"` (`0`–`100`%) fields driving badge border color, header tags, a ~0.85s diagonal unlock shimmer, and an optional built-in subtle synthesized chime (`AchievementSoundEnabled`) or custom `.wav` file (`AchievementSoundPath`, respects Windows Do Not Disturb).
- **Game Art (`coverPath`) & Dynamic Accent Tinting:** Optional `"coverPath"` supplies a pre-blurred card backdrop (`AchievementCoverBackdrop`), auto-tinted accent colors (`AccentMode: auto`), and a compact square cover badge on the **Game Overlay** strip (`GameOverlayShowGameBadge`).
- **Deep-Sleep-Safe IPC (`WM_COPYDATA`):** External watchers such as [Exoplanetes](https://github.com/SixEyedVixen/Exoplanetes) or [`tools/send-live-alert-achievement.ps1`](./tools/send-live-alert-achievement.ps1) can deliver UTF-8 JSON payloads directly to `FindWindowW("Windhawk.LiveAlerts", nullptr)` with `dwData = 0x4C414556` (`'LAEV'`), waking an auto-hidden/deep-sleeping overlay cleanly (unless manually hidden or `WakeMode: hotkey`).
- **Localhost Bridge (`POST /event` & `ws://127.0.0.1:6469/ws`):** Also accepts `"type": "achievement"` payloads when **Localhost bridge** (`Discord.Tier3BridgeEnabled`) is on.
- **Payload Schema:**
  ```json
  {
    "type": "achievement",
    "source": "exoplanetes",
    "appId": "480",
    "game": "Spacewar",
    "achievementId": "ACH_WIN_ONE_GAME",
    "title": "Winner",
    "description": "Win one game.",
    "iconPath": "C:\\path\\to\\icon.png",
    "coverPath": "C:\\path\\to\\cover.jpg",
    "tier": "gold",
    "rarity": 6.4,
    "unlocked": true,
    "progress": 1,
    "maxProgress": 1,
    "unlockTime": 1732840000
  }
  ```

### 3. Real Foreground Game FPS via Windows ETW (`Modules`)
- **`RealGameFps: true`** — Runs an in-process Windows ETW session (`LiveAlertsFpsEtw`) watching `Microsoft-Windows-DXGI` (`Present_Start` Event 42) and `Microsoft-Windows-D3D9` (`Present_Start` Event 1) filtered to the active foreground window PID. No RTSS, MSI Afterburner, or game DLL injection required.
- Starts **only** while the **Game Overlay** or **Hardware Monitor** tab is visible, stopping automatically when closed or sleeping.
- **Permissions:** ETW real-time tracing needs your Windows account in the local **`Performance Log Users`** group. The mod runs inside `explorer.exe`, which is never elevated, so running Windhawk as admin does **not** help.
  - Easiest: right-click the island > **Enable real game FPS** (one UAC prompt), then sign out and back in.
  - Or, in an **elevated PowerShell** (works on non-English Windows too):
    ```powershell
    Add-LocalGroupMember -SID 'S-1-5-32-559' -Member "$env:USERDOMAIN\$env:USERNAME"
    ```
    (The old `net localgroup ... "%USERNAME%"` line only works in cmd.exe; in PowerShell `%USERNAME%` is not expanded, so it silently fails.)
  - Without permission the chip shows `FPS: setup` (strip: `N/A`) instead of faking a frame rate.
- **On/off switch:** **Ctrl+Alt+H** (configurable in `Shortcuts`) or right-click > **Hardware monitor** turns hardware monitoring as a whole on or off. Off stops every CPU/GPU/RAM/disk/network/FPS reading, closes the performance counters and the ETW FPS session, frees their buffers, and hides the Hardware tab and the stats strip; a short "Hardware monitor off" pill confirms it. On brings the Hardware tab back without jumping to it. The state is remembered across restarts. Show or hide the stats strip itself from the right-click menu (**Show game overlay**).

### 4. Discord Phoenix & Desktop (`Discord`)
- **Collapsed pill:** while Discord runs, a Discord badge with your unread count or voice status sits in front of the clock and temperature (`CollapsedPillInfo`). The expanded clock tab shows the same summary above the time.
- **Discord activity tab (`ActivityTab`):** a second Discord tab, only while Discord is running, listing recent DMs/mentions, the channel you're viewing, and voice details. Click it to focus Discord.
- **Reliable alerts:** toasts are polled twice a second and bursts are merged (newest shown, "N new Discord messages"), Discord minimised to the tray is still detected, and with Discord RPC signed in every DM/mention raises an alert itself (deduplicated against the Windows toast).
Every sub-feature is independently toggleable in Mod Settings:
- **Tier 1 (OS & Window APIs, nothing to set up):**
  - Voice/mic activity detection (`phoenix.exe` / `discord*.exe`, including Phoenix's `DiscordDevelopment.exe`) and per-app `ISimpleAudioVolume` volume slider + mute on the Discord tab.
  - **Mute & Deafen buttons**, shown while you're in a call. With Discord RPC signed in (Tier 2) they set Discord's mute/deafen directly and always match Discord. Otherwise they press Discord's own Toggle Mute / Toggle Deafen shortcuts (default Ctrl+Shift+M / Ctrl+Shift+D, set under **Discord -> Mute shortcut / Deafen shortcut**) in the Discord window, then give focus back; that state is tracked on the island and can drift if you also toggle in Discord itself.
  - Window-title channel/unread peek, Blurple (`#5865F2`) Discord notification highlight + click-to-focus, 1-click Webhook send buttons on Clipboard, Quick Lookup, File Tray, Achievements, and Discord tabs, plus **opt-in automatic milestone webhook posts** (`AutoWebhookMilestones` + `AutoWebhookRarityThreshold`) for Platinum or rare unlocks.
- **Tier 2 (Discord RPC, `\.\pipe\discord-ipc-0..9`):** talks to Discord's own local RPC. Nothing is injected into Discord and no plugin is needed.
  - **Rich Presence:** `SET_ACTIVITY` for Focus Timer, **active game + session achievement unlocks** (`RichPresenceAchievements`), and SMTC playback.
  - **Live DMs and mentions (`RpcEvents`):** `NOTIFICATION_CREATE` pops every DM and mention Discord would notify you about, with author, channel and a preview, even while Windows hides Discord's toast. Which server messages and role pings count follows each server's notification settings in Discord.
  - **Voice:** who is in your call and who is talking (`VOICE_STATE_*`, `SPEAKING_*`), your real mute/deafen state (`VOICE_SETTINGS_UPDATE`), and a **Leave** button on the voice card (`Tier3VoiceChannelCard`).
  - **Image previews (`Discord.AttachmentPreviews`: Off / DMs only / Everywhere, default DMs only):** the first attachment of a DM or mention shows as a thumbnail on the alert and in Recent messages. Live Alerts asks Discord's media proxy for a copy resized to about 160x120 (videos as a still frame, GIF/WebP as PNG) and downloads only that, from Discord's own media hosts over HTTPS, capped at 512 KB and never the original file, on a background thread (at most 2 at once). Spoilers are never downloaded and show an eye icon; other files show a document icon. Each thumbnail is about 75 KB (at most 8, so about 0.6 MB) and all are freed when the island sleeps or the entry drops off the list.
  - **Unread count:** counted per channel from live alerts and cleared when you switch to Discord (RPC has no read receipts). Entries expire after 30 minutes.
  - **Setup (once):**
    1. Create an application at [discord.com/developers/applications](https://discord.com/developers/applications).
    2. Under **OAuth2**, copy the **Client ID** and **Client Secret**, and add `http://localhost` under **Redirects**.
    3. In Mod Settings > **Discord**, fill in **Discord app ID (Client ID)** and **Discord app client secret**.
    4. Discord shows an "Authorize" prompt for your app: approve it. Live Alerts keeps the sign-in (stored in Windhawk's mod storage on this PC) and refreshes it on its own.
  - The RPC connection costs one pipe handle and a 64 KB buffer and waits on Discord without polling. Like the other background work it is closed during Deep Sleep and reopened on wake, without a new prompt.
  - Discord has no RPC event for incoming calls, so the incoming-call pill only appears for apps that send it over the localhost bridge.
- **Localhost bridge (`Tier3BridgeEnabled`, off by default):** `POST /event` and `ws://127.0.0.1:6469/ws` accept the same JSON events from scripts or other apps. Exoplanetes uses it only as a fallback to `WM_COPYDATA`.
- **Discord Phoenix location:** found automatically (`%LOCALAPPDATA%\DiscordPhoenix\app\Discord.exe` or a portable copy in `%USERPROFILE%\Apps\DiscordPhoenix\DiscordDevelopment.exe`). Set **Discord Phoenix exe** (`PhoenixPath`) if yours is elsewhere; it's used by **Open Discord** and for the icon.

---

## Credits & Inspiration

Inspired by [Dynamic Island for Windows](https://github.com/devcode90/Dynamic-Island-for-Windows) by Himanshu (`devcode90`) and its contributors (`sarthakaksh`, `ciizerr`, `ChrisSch-dev`, `thevioletto`, `DavidRaveloU`, `Retr0dev-jpg`), used under the MIT License as inspiration and base architecture for **Live Alerts**.

---

## License

Released under the [MIT License](./LICENSE).
