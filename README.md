# 📺 事故直播中！ON AIR! — 60 Seconds of Disaster

![ON AIR! Cover](./public/meta/cover.png)

> **4 人联机 · 2 个按钮（`−` / `+`）· 60 秒连翻 3 场车！**  
> **4-Player · 2-Button (`−` / `+`) · 60-Second Late-Night Japanese TV Broadcast Chaos Party Game!**

Built for the **[iuiu 48h AI Multiplayer Game Jam #1](https://11i.xyz/jam)** (*Theme: Chaos Together — 1-Link Instant Multiplayer*).

- **▶ Play Live Now (Instant Browser Play, Zero Login)**: **https://11i.xyz/kaiserunix/on-air-chaos**
- **🏆 Official Jam Showcase**: **https://11i.xyz/jam**
- **🎨 Visual Direction**: 90s Late-Night Japanese TV Broadcast Control Room × Rubber-Hose Cel Animation × Real-Time Three.js 3D Wig Physics

---

## 🎬 60 秒三连直播事故 · 3 Live Broadcast Acts in 60 Seconds

Everyone controls the **same 2 chunky glowing mechanical arcade buttons (`−` / `+`)** on a runaway 90s Japanese TV control console. One click launches you straight into a 4-seat live studio (instant AI fill, seamless human hot-swap via 1-link room code):

| Cam | Time | Act | Core Chaos & Greedy-Punish Twist |
|---|---|---|---|
| **STUDIO CAM 1** | `00–20s` | **🐡 河豚毕业照**<br>*Class Photo Chaos* | Tap `+` to puff bigger for higher score, or `−` to deflate. If total size overflows the shrinking photo frame, **the biggest greedy puffer(s) score `0` and smash face-first onto the CRT glass!** Last `0.8s` is rescue-only (`−` only). |
| **STUDIO CAM 2** | `20–40s` | **🎂 吹蜡烛，别吹爷爷！**<br>*Candles Out, Wig On!* | Hold/tap `+` to blow out Grandpa's birthday candles in real-time **Three.js 3D**, or `−` to ease off. Watch Grandpa's **12-strand 3D hinged toupee** wobble and flap — blow too hard and it rockets into orbit, zeroing out the hardest blower(s)! |
| **STUDIO CAM 3** | `40–60s` (`×2`) | **👑 朕要滑下去了！**<br>*Your Majesty Is Sliding!* | `×2` Finale! Press `−` (tilt left) and `+` (tilt right) together as 4 rubber-hose palanquin bearers. Stay centered for steady `×2` points, risk tilting for off-center Golden Ingots (`+60`), and beware collective over-correction launching His Majesty sky-high! |

### 📸 Live Gameplay Captures

| CAM 1 · 河豚毕业照 (*Class Photo*) | CAM 2 · 3D 假发保卫战 (*3D Wig Physics*) | CAM 3 · 龙轿护驾 ×2 (*Royal Eject Finale*) |
|---|---|---|
| ![CAM 1 Pufferfish Class Photo](./public/meta/shot1.png) | ![CAM 2 3D Grandpa Wig](./public/meta/shot2.png) | ![CAM 3 Imperial Palanquin](./public/meta/shot3.png) |

---

## 🕹️ Controls / 操作说明

- **PC Keyboard**:
  - `A` / `←` → **`−`** (Exhale / Ease Wind / Tilt Left · 呼气 / 收气 / 左扶)
  - `D` / `→` / `Space` → **`+`** (Puff / Blow / Tilt Right · 吸气 / 猛吹 / 右扶)
  - `1`–`4` → Variety-Show Quick Danmaku Telop (快捷日综弹幕)
  - `Space` / Click → Skip Pre-Act Rule Card after `0.55s`
- **Mobile & Touch (`390×844` Portrait Verified)**:
  - Twin thumb-sized backlit mechanical **`−` / `+`** arcade buttons (`touch-action: none`, supports both tap & press-and-hold!)

---

## ✨ Key Engineering & Craft Highlights

- **Zero-Login Instant Play + 1-Link Multiplayer**: Powered by **`@iuiu-game/sdk`** wiring all **6 live online primitives**:
  1. **`rooms`**: Authoritative 15Hz host sync, `quickMatch` / `?room=CODE`, seamless `onHostChange` host migration, plus built-in 1-click **Dual-Window Local/Online Test** (`?room=CODE&slot=p2`).
  2. **`aiFill`**: `room.ai.registerController` automatically fills empty seats with staggered `greedy` / `honest` / `copycat` AI guests, hot-swaps bots out when real humans join, and migrates AI authority on host disconnect.
  3. **`leaderboards`**: Anti-cheat signed runs (`startRun("global")` → `submit` with `runToken`) + live Top-10 Global Leaderboard in both Lobby and Result screen.
  4. **`chat`**: Instant live variety-show danmaku telops + persistent room chat history.
  5. **`avatars`**: Custom studio guest look (6 tints, 4 hats, 4 glasses, 4 badges) live-synced across all 4 seats & Canvas/3D renders.
  6. **`storage`**: Cloud Save personal best & match highlights + sandbox-safe `safeStorage.ts` fallback (zero `SecurityError` in opaque-origin iframes without `allow-same-origin`).
- **5-Track 90s Japanese TV Procedural Web Audio BGM & 15 SFX (`src/engine/bgm.ts`, `src/engine/audio.ts`)**:
  - Zero external MP3 bloat! Lookahead-scheduled Web Audio synthesizer covering `lobby` (118 BPM jazz-funk), `act1` (128 BPM comedic marimba march w/ danger surge), `act2` (124 BPM birthday funk-waltz w/ wig-danger snare rolls), `act3` (148 BPM festival taiko + shamisen gallop), and `result` (wrap brass fanfare → jazz credits), with automatic SFX ducking and strict silence in `?iuiu_preview=1`.
- **Self-Contained 3.0s Jam Card Preview (`?iuiu_preview=1`)**:
  - Loops through CAM 1 glass squish, CAM 2 3D wig launch, CAM 3 royal slide, and CRT channel snow with zero network calls and zero AudioContext creation.
- **3-Act Broadcast Highlight Reel**:
  - Captures peak-drama moments across all 3 acts into crooked Polaroid canvases with rubber stamps, Comedy Awards (`最佳上镜 MVP`, `全场最膨胀`, `全班最懂事`, `事故制造机`), and instant replay.

---

## 🚀 Local Development / 本地运行

Requires **Node.js ≥ 20** and **pnpm**.

```bash
# 1. Install dependencies
pnpm install

# 2. Start local dev server (supports dual-tab sync via ?room=TEST&slot=p1 and ?room=TEST&slot=p2)
pnpm dev

# 3. Type-check & build relative-path production bundle (dist/ < 4 MB)
pnpm build

# 4. Preview production build locally
pnpm preview
```

### Project Structure

```text
src/
├── main.ts                 # Frame-0 bootstrap & async asset streaming
├── engine/
│   ├── types.ts            # Shared engine, act, HUD & snapshot contracts
│   ├── director.ts         # 60s 3-act show director, 2.3s rule cards, 3s preview loop
│   ├── assets.ts           # Sprite loader & zero-taint puffer color tint cache
│   ├── audio.ts            # 15 procedural Web Audio slapstick SFX
│   └── bgm.ts              # 5-track 90s Japanese TV procedural Web Audio BGM
├── acts/
│   ├── act1Puffer.ts       # CAM 1: Pufferfish Class Photo Chaos
│   ├── act2Birthday.ts     # CAM 2: Candles Out, Wig On! (Three.js 3D Grandpa & Wig)
│   └── act3Sedan.ts        # CAM 3: Your Majesty Is Sliding! (×2 Finale)
├── ui/
│   ├── ConsoleShell.ts     # Responsive PC 16:9 & Mobile 9:16 TV control room shell
│   ├── crtOverlay.ts       # Cached CRT scanlines, static snow & telop danmaku
│   ├── ResultModal.ts      # 3-Act Polaroid highlight reel, awards & leaderboard
│   └── console.css         # Tactile studio deck & backlit mechanical arcade buttons
└── sdk/
    ├── safeStorage.ts      # Opaque-origin sandbox-safe localStorage wrapper
    └── iuiuClient.ts       # @iuiu-game/sdk 6-primitive bridge + BroadcastChannel fallback
```

---

## 📄 License

[MITNC-1.0](LICENSE) (`LicenseRef-MITNC-1.0`)
