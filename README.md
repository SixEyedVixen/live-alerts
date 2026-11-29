# Live Alerts

**Author:** [SixEyedVixen](https://github.com/SixEyedVixen)  
**Target:** Windhawk (`explorer.exe` isolated tool host — works in both Portable and Installed Windhawk)

A deeply customizable Direct2D desktop overlay and HUD for Windows featuring **True Deep Sleep** idle parking, **Windows ETW Real Game FPS** monitoring (zero RTSS/Afterburner), **Exoplanetes Achievement Alerts**, and modular **Discord Phoenix (via Sunbird) + Desktop** integration across Tiers 1–3.

---

## Repository Contents

- [`live-alerts.wh.cpp`](./live-alerts.wh.cpp) — Full Windhawk mod source (`@id live-alerts`).
- [`sunbird-live-alerts-bridge/index.js`](./sunbird-live-alerts-bridge/index.js) — Optional Tier 3 companion JS plugin for **Discord Phoenix / Sunbird**.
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
- **`AchievementAlertDurationMs: 5500`** — Configurable display duration per alert (`1500`–`15000` ms) with automatic FIFO queueing, a **`+N` queue badge** when multiple unlocks arrive together, and click-to-dismiss.
- **Dedicated Achievements Dashboard Tab (`AchievementDashboardTab: true`):** Keeps the last 20 session unlocks in memory (text-only while closed, with lazy 64×64 thumbnails loaded only while viewing the tab), shows a session unlock counter, supports wheel scrolling, clear-all, and **1-click Discord Webhook sharing** per unlock.
- **Rarity / Tier Styling, Shimmer & Sound Cue:** Supports optional `"tier"` (`bronze` / `silver` / `gold` / `platinum`) and `"rarity"` (`0`–`100`%) fields driving badge border color, header tags, a ~0.85s diagonal unlock shimmer, and an optional built-in subtle synthesized chime (`AchievementSoundEnabled`) or custom `.wav` file (`AchievementSoundPath`, respects Windows Do Not Disturb).
- **Game Art (`coverPath`) & Dynamic Accent Tinting:** Optional `"coverPath"` supplies a pre-blurred card backdrop (`AchievementCoverBackdrop`), auto-tinted accent colors (`AccentMode: auto`), and a compact square cover badge on the **Game Overlay** strip (`GameOverlayShowGameBadge`).
- **Deep-Sleep-Safe IPC (`WM_COPYDATA`):** External watchers such as [Exoplanetes](https://github.com/SixEyedVixen/Exoplanetes) or [`tools/send-live-alert-achievement.ps1`](./tools/send-live-alert-achievement.ps1) can deliver UTF-8 JSON payloads directly to `FindWindowW("Windhawk.LiveAlerts", nullptr)` with `dwData = 0x4C414556` (`'LAEV'`), waking an auto-hidden/deep-sleeping overlay cleanly (unless manually hidden or `WakeMode: hotkey`).
- **Localhost Bridge (`POST /event` & `ws://127.0.0.1:6469/ws`):** Also accepts `"type": "achievement"` payloads when the Tier 3 localhost bridge is enabled.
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
- **Permissions:** ETW real-time tracing requires running Windhawk elevated **or** adding your user account to the local **`Performance Log Users`** group:
  ```powershell
  net localgroup "Performance Log Users" "%USERNAME%" /add
  ```
  (Sign out and back in after adding. Without ETW permission, `FPS (Admin)` is displayed instead of faking a frame rate.)

### 4. Discord Phoenix (Sunbird) & Desktop (`Discord`)
Every sub-feature is independently toggleable in Mod Settings:
- **Tier 1 (OS & Window APIs — No Plugin Needed):**
  - Voice/mic activity detection (`phoenix.exe` / `discord*.exe`) and per-app `ISimpleAudioVolume` volume slider + mute on the Discord tab.
  - Configurable Mute & Deafen shortcuts (`SendInput`), window-title channel/unread peek, Blurple (`#5865F2`) Discord notification highlight + click-to-focus, 1-click Webhook send buttons on Clipboard, Quick Lookup, File Tray, Achievements, and Discord tabs, plus **opt-in automatic milestone webhook posts** (`AutoWebhookMilestones` + `AutoWebhookRarityThreshold`) for Platinum or rare unlocks.
- **Tier 2 (Local RPC Pipe):**
  - Toggleable `SET_ACTIVITY` Rich Presence broadcaster (`\\.\pipe\discord-ipc-0..9`) for Focus Timer, **active game + session achievement unlocks** (`RichPresenceAchievements`), and SMTC playback (requires your Discord Application Client ID).
- **Tier 3 (Sunbird Bridge):**
  - Localhost WebSocket (`ws://127.0.0.1:6469/ws`) + HTTP (`POST /event`, `GET /poll`) bridge driving live voice channel participants, active speaker rings, 2-way Mute/Deafen/Leave buttons, priority Incoming Call Accept/Decline pills, and unread DM/mention previews.
  - To enable: copy `sunbird-live-alerts-bridge/index.js` into your Sunbird plugins directory, reload plugins in Discord Phoenix, and enable **`Discord -> Tier 3 - Enable local Sunbird bridge`** in Mod Settings.

---

## Credits & Inspiration

Inspired by [Dynamic Island for Windows](https://github.com/devcode90/Dynamic-Island-for-Windows) by Himanshu (`devcode90`) and its contributors (`sarthakaksh`, `ciizerr`, `ChrisSch-dev`, `thevioletto`, `DavidRaveloU`, `Retr0dev-jpg`), used under the MIT License as inspiration and base architecture for **Live Alerts**.

---

## License

Released under the [MIT License](./LICENSE).
