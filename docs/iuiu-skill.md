---
name: iuiu-game-sdk
description: Upgrade any local HTML5, Canvas, Three.js, Phaser, or React web game into an online multiplayer PWA game with guest/OAuth auth, deterministic avatars, anti-cheat leaderboards, friends, room voice chat, Cloud Save, Remote Config, persistent Chat IM, and standard VAPID Web Push notifications via @iuiu-game/sdk and optional @iuiu-game/ui (drop-in Overlay HUD, hybrid panels, or 100% custom headless UI).
---

# iuiu Game Backend Skill (AI-Native Integration Guide)

Use this skill whenever the developer asks to add **multiplayer rooms, leaderboards, auth, avatars, friends, voice chat, Cloud Save, Remote Config, in-game Chat IM, or PWA Web Push notifications** to a web game.

## 0A. Connect via MCP Server (OhMyGame, Cindy, Claude Code, Cursor, Codex, Antigravity)

If your coding agent or studio supports **MCP (Model Context Protocol)**, connect directly instead of composing CLI flags manually:

- **Local stdio MCP (Recommended — supports local scaffolding, 8-step `verify`, one-shot `dist/` publish & QA sync)**:
  - Command: `npx -y @iuiu-game/cli mcp --endpoint https://11i.xyz`
- **Remote Streamable HTTP MCP (Zero local Node install — cloud control plane, Remote Config, analytics, distribution & iOS builds)**:
  - Endpoint: `https://11i.xyz/mcp` (Discovery manifest: `https://11i.xyz/.well-known/mcp.json`)
  - Auth: pass header `Authorization: Bearer iuiu_pat_...`, or call `iuiu_login_start` to sign in via browser Device Flow.
- **Studio plugins**: ready-to-install bundles for **OhMyGame** (`plugins/ohmygame`) and **Cindy** (`plugins/cindy`).

## 0. Authenticate & Create a Production Project Directly from CLI or HTTP API (Recommended First Step)

You can create and fully configure a real production iuiu project directly from Codex, Antigravity, Claude Code, or Cursor without leaving the editor:

```bash
# 1. Check whether the developer is already signed in locally:
npx @iuiu-game/cli whoami --endpoint https://11i.xyz

# 2. If not signed in, authenticate non-interactively with a pre-authorized token (from Prompt Onboarding or Dashboard -> Security), or run browser approval:
npx @iuiu-game/cli login --endpoint https://11i.xyz --token iuiu_pat_...
# (Interactive fallback when no token is provided: npx @iuiu-game/cli login --endpoint https://11i.xyz)
# Security: credentials are stored outside the repo in ~/.iuiu/credentials.json (0600). NEVER commit iuiu_pat_* tokens into source code or git.

# 3. Create a real production project AND scaffold iuiu.config.json, .env.iuiu, iuiu.manifest.json, PWA files & local SKILL.md:
npx @iuiu-game/cli create "<Game Name>" --genre arcade --ui-mode custom --features multiplayer,leaderboards,auth,avatars,friends,push,storage --endpoint https://11i.xyz --json
# Optional flags: --slug <slug>, --no-auto-inject-sdk, --mint-publish-token
# (Alias: npx @iuiu-game/cli init --create "<Game Name>" --endpoint https://11i.xyz)
```

- Direct Control Plane HTTP API fallback (if `npx` is unavailable):
  - `POST https://11i.xyz/api/control/projects` with header `x-iuiu-token: iuiu_pat_...` and JSON body `{ "name", "slug"?, "genre", "uiMode", "autoInjectSdk", "features" }` -> returns `{ project: { id, publishableKey, playPath, ... } }`.
  - Write `iuiu.config.json` (`{ projectId, publishableKey, endpoint }`), `.env.iuiu`, and `iuiu.manifest.json` from the response, then publish via `POST https://11i.xyz/api/control/projects/<PROJECT_ID>/publish`.
- List your projects: `npx @iuiu-game/cli projects list --endpoint https://11i.xyz`
- Attach to an existing project (auto-fetches its publishable key when signed in): `npx @iuiu-game/cli init --project <project_id_or_slug> --endpoint https://11i.xyz`
- Unauthenticated sandbox preview only (writes shared demo `proj_star_arena`): `npx @iuiu-game/cli init --endpoint https://11i.xyz`

## 1. Install Packages

```bash
# Headless backend only (for 100% custom in-game UI):
pnpm add @iuiu-game/sdk

# Optional: add @iuiu-game/ui for either the headless UI controller or the customizable Shadow DOM overlay:
pnpm add @iuiu-game/sdk @iuiu-game/ui
```

## 2. Choose Your UI Integration Mode

`@iuiu-game/sdk` is 100% UI-agnostic. Pick whichever mode fits the game's art direction:

### Mode A: 100% Custom UI (Headless Controller or Direct SDK)
```ts
import { createGameClient } from "@iuiu-game/sdk";
import { createGameUIController, isolateGameInput } from "@iuiu-game/ui";

export const game = createGameClient({
  projectId: import.meta.env.VITE_IUIU_PROJECT_ID,
  publishableKey: import.meta.env.VITE_IUIU_KEY,
  endpoint: import.meta.env.VITE_IUIU_ENDPOINT,
});

// Zero-DOM reactive state store (compatible with React useSyncExternalStore, Vue, Canvas, vanilla DOM)
export const ui = createGameUIController(game, { leaderboardBoard: "global" });
ui.subscribe((state) => renderGameHud(state));
// Call isolateGameInput(inputEl) on custom inputs so typing never triggers WASD game controls
```

### Mode B: Drop-in or Hybrid Shadow DOM Overlay
```ts
import { createGameClient } from "@iuiu-game/sdk";
import { mountGameOverlay } from "@iuiu-game/ui";

export const game = createGameClient({
  projectId: import.meta.env.VITE_IUIU_PROJECT_ID,
  publishableKey: import.meta.env.VITE_IUIU_KEY,
  endpoint: import.meta.env.VITE_IUIU_ENDPOINT,
});

export const overlay = mountGameOverlay(game, {
  position: "top-right",
  leaderboardBoard: "global",
  // locale: "en", // "en" | "zh-CN" | "zh-TW" | "ja" | "ko" | "vi" (+ live overlay.setLocale())
  // Hybrid / theming options:
  // tabs: ["profile", "friends", "leaderboard"],
  // showPill: false, // open panels on demand via overlay.openTab("leaderboard")
  // themeTokens: { accent: "#f59e0b", radius: "8px" },
});
```

### Mode C: Hosted Games (`/<owner>/<slug>`) with Custom UI
Set the project's **UI Mode** to `custom` (or `hybrid`) in Onboarding or Deployments so the hosted player frame skips the default HUD and auto-quickMatch. Use the bidirectional `window.iuiu` Promise bridge or hydrate `@iuiu-game/sdk` with persistent host identity:

```ts
const session = await window.iuiu?.getSession?.();
const game = createGameClient({
  ...window.IUIU_CONFIG,
  initialSession: session,
});
```

## 2.5 Built-In Zero-Config Third-Party Login (Google, Discord, Apple, GitHub)

Every game automatically inherits pre-configured platform OAuth login (**Google**, **Discord**, **Apple**, **GitHub**) with **zero Client ID / Secret setup required**. Signing in automatically upgrades an active guest account in-place so cloud saves, leaderboard ranks, friends, and IAP entitlements are preserved:

```ts
// Inspect enabled zero-config providers for this game
const { providers } = await game.auth.getProviders();

// One-line popup login (or pass { mode: "redirect" } for mobile WebViews)
const { player, linkedFromGuest } = await game.auth.signInWithProvider("google");

// Link additional providers or inspect linked accounts
await game.auth.linkProvider("discord");
const identities = await game.auth.getIdentities();

// Complete redirect-mode OAuth on page reload
await game.auth.completeRedirectSignIn();

// Inside hosted /<owner>/<slug> iframe bundles without importing @iuiu-game/sdk:
await window.iuiu?.signInWithProvider("google");
```

## 3. Multiplayer Rooms (Stateful Edge Rooms, AI Fill & 60fps Interpolation)

Rooms default to **10 players** (`maxPlayers: 10`, configurable up to `64`). Enable `aiFill` for game-driven AI bots: iuiu manages bot slots, automatically evicts bots when real humans join, clears bots when empty ($0 idle hibernation), and transfers AI simulation cleanly on host migration — while your game writes the AI logic:

```ts
import { createInterpolator } from "@iuiu-game/sdk";

const room = await game.rooms.quickMatch<{ x: number; y: number; score: number }>({
  name: "Public Arena",
  maxPlayers: 10,
  aiFill: { enabled: true, targetPlayers: 10, replaceOnJoin: true, fillDelayMs: 2000 },
  initialPlayerState: { x: 200, y: 150, score: 0 },
});

// Your game supplies the AI logic; SDK runs it only on the current host and hands off on host migration
const stopAI = room.ai.registerController({
  tickMs: 50,
  createBot: ({ index }) => ({
    displayName: `Bot-${index + 1}`,
    avatarStyle: "bot",
    initialState: { x: 160 + index * 32, y: 140, score: 0 },
  }),
  tick: ({ bot, dtMs, players, roomState, emit }) => computeNextBotState(bot, dtMs, players, roomState, emit),
});
// Imperative game-loop alternative: room.ai.syncFill({ createBot }) + room.ai.setBotState(botId, patch)
// ui.setRoom(room) or overlay.setRoom(room)
```

## 4. Cloud Save & Remote Config

```ts
const save = await game.storage.get<{ level: number; coins: number }>("progress");
await game.storage.set("progress", { level: 2, coins: 350 }, { expectedVersion: save.version });

const doubleXp = await game.config.get("double_xp_weekend", false);
```

## 5. Game PWA + Standard Web Push Notifications

Add the project's edge-hosted manifest to `index.html`:

```html
<link rel="manifest" href="<ENDPOINT>/api/pwa/<PROJECT_ID>/manifest.webmanifest" />
```

```ts
if (game.push.isSupported()) {
  await game.push.subscribe({ tags: ["daily-rewards"] });
}
await game.push.notifyFriend(friendPlayerId, { roomCode: room.roomCode });
```

## 6. Persistent Chat IM, Voice & Leaderboards

```ts
const history = await game.chat.getHistory(`room:${room.roomCode}`);
await game.chat.send(`room:${room.roomCode}`, "GLHF!");

await room.voice.join({ startMuted: false });

const run = await game.leaderboards.startRun("global");
await game.leaderboards.submit("global", 1420, { runToken: run.token });
```

## 7. Game Analytics & Telemetry (Mini PostHog)

Track player funnels, D1/D7 cohort retention, trends, and custom event properties with zero-blocking batch queues and automatic `keepalive` flush on tab close:

```ts
game.analytics.startSession({ entry: "play" });
game.analytics.register({ build: "v1.2" });

// Built-in game helpers (automatically measure level duration_ms)
game.analytics.levelStart(1, { weapon: "plasma" });
game.analytics.levelComplete(1, { score: 1450 });
game.analytics.levelFail(2, "boss_laser");

// Custom events & player profile properties ($set)
game.analytics.track("shop_purchase", { item: "laser_skin", coins: 200 });
await game.analytics.identify({ vip: true, max_level: 3 });

// Inside hosted /<owner>/<slug> iframe bundles without importing @iuiu-game/sdk:
window.iuiu?.track("boss_defeated", { boss: "titan" });
window.iuiu?.levelComplete(1, { score: 1450 });
```

## 7.5 Game-Level Custom Avatars (Arbitrary JSON `avatarData` + Optional Preview Upload)

Store arbitrary game-defined avatar JSON (`avatarData`, up to 16 KB — e.g. paper-doll layers, 3D rig params, pixel grid, cosmetics, frame) plus an optional preview image (`avatarUrl`). Updates live-broadcast to active rooms (`player_updated`) and propagate across leaderboards, friends, chat, AI bots, and the Console Avatar Inspector:

```ts
// Save custom game avatar JSON + optional preview thumbnail
await game.avatars.setCustom({
  data: { version: 1, species: "fox", eyes: "cyber_visor", hat: "crown_gold", tint: "#22d3ee" },
  previewUrl: previewCanvas.toDataURL("image/webp", 0.8),
});

// Shallow-patch equipped cosmetics
await game.avatars.patchData({ hat: "wizard_hat" });

// Upload rendered PNG/WebP/SVG preview to Global Edge Storage & save avatarData atomically
await game.avatars.uploadImage(renderedBlob, {
  avatarData: { version: 1, species: "fox", hat: "wizard_hat" },
});

// Read custom avatarData from any PlayerProfile / RoomPlayer / LeaderboardEntry / FriendInfo / ChatMessage
const peerRig = game.avatars.getData(room.players[0]);

// Hook custom avatar renderer & in-game editor into @iuiu-game/ui Overlay
mountGameOverlay(game, {
  avatarRenderer: ({ avatarData, size }) => (avatarData ? renderAvatarCanvas(avatarData, size) : null),
  onEditAvatar: () => openGameAvatarStudio(),
  hideBuiltInAvatars: true,
});

// Hosted /<owner>/<slug> bridge (no SDK import required):
await window.iuiu?.avatars?.setCustom({ data: { species: "fox", hat: "crown_gold" } });
```

## 8. Native iOS App Packaging via Hayabuild Cloud Macs

Turn any hosted `iuiu` web game into a standalone SwiftUI + WKWebView native iOS App (`.ipa`, Simulator `.app.zip`, or TestFlight release) via **Hayabuild** (`https://app.haya.build/panel#account`):

- Native builds inject `window.IUIU_NATIVE_IOS = true` and `window.iuiuNative` (`haptic()`, `share()`, `openExternal()`) plus an offline `WKURLSchemeHandler` bundle or live edge URL loader.
- Configure your Hayabuild API key in **Dashboard → iOS App** (`/dashboard/ios`) or run via CLI:

```bash
IUIU_SECRET_KEY=<project_secret> HAYABUILD_API_KEY=<hbt_...> npx @iuiu-game/cli deploy --target ios --ios-target ipa-unsigned --wait
```

## 9. Unified Game Listing, Assets & One-Shot Omni-Channel Publishing

Manage `name`, `shortName`, `tagline`, `description`, `controls`, `tags`, multi-locale copy, `icon`, `cover`, `splash`, and `screenshots` in one place (`iuiu.manifest.json`) and upload everything + your compiled bundle + multi-channel sync (**Discord Activities**, **Telegram Mini Apps & Games**, **LINE LIFF**, **Farcaster**, **Meta Instant Games**, **itch.io**, **Poki**, **CrazyGames**, **YouTube Playables**, **Yandex Games**) in a **single request**:

```bash
# One-shot upload metadata + icon/cover/screenshots + dist/ bundle + sync all bound channels
# Works immediately after `npx @iuiu-game/cli login` (or pass scoped IUIU_PUBLISH_TOKEN=iuiu_pub_... for CI)
npx @iuiu-game/cli publish --distribute all --json

# Or push directly via HTTP multipart/form-data or application/json:
# POST https://11i.xyz/api/control/projects/<PROJECT_ID>/publish
# Header: x-iuiu-token: iuiu_pub_...
```

Inside distributed games, use `window.iuiu.channel` (`name`, `context.autoRoomCode`, `invite()`, `haptic()`, `lifecycle.gameReady()`, `ads.showRewarded()`, `iap.purchase()`) — no per-platform `if/else` required.

## 10. Unified In-App Purchases (IAP Acquiring & Server-Authoritative Entitlements)

Monetize across **7 channels** with zero gateway keys required from the developer: **Stripe** (Cards, Apple Pay, Google Pay, Intl Alipay/WeChat Pay), **PayPal**, **USDC (Base & Solana)**, **Sandbox Simulator**, plus host-native **Telegram Stars**, **Discord Activities IAP**, and **Apple StoreKit 2** (auto-injected in Hayabuild iOS builds):

```ts
// List active SKUs & enabled payment channels
const catalog = await game.iap.listProducts();

// One-call unified checkout (auto-detects iOS StoreKit 2, Telegram Stars, Discord IAP, or Web Checkout)
const result = await game.iap.purchase("gems_100");
// Or explicitly test with Sandbox / USDC / PayPal:
// await game.iap.purchase("gems_100", { channel: "sandbox" });
// await game.iap.purchase("gems_100", { channel: "crypto_usdc", cryptoNetwork: "base" });

// Server-authoritative entitlements & atomic consumable debit
const { entitlements } = await game.iap.getEntitlements();
await game.iap.consume("gems_100", 10, { idempotencyKey: "revive_match_42" });
await game.iap.restorePurchases();

// Inside hosted /<owner>/<slug> iframe bundles without importing @iuiu-game/sdk:
await window.iuiu?.iap?.purchase("gems_100");
```

## 10.5 Free-Game Unified Ads (Google H5 Games Ads, Portals, Adsgram & Remove-Ads Auto-Skip)

Monetize free-to-play games cleanly without pay-to-win using one unified API across Hosted Play (Google H5 Games Ads), Poki, CrazyGames, Yandex, Meta Instant Games, Telegram Adsgram, and BYO iOS AdMob:

```ts
// 1. Opt-in Rewarded Ad (revive, 2x score, bonus chest)
const ad = await game.ads.showRewarded("revive", {
  beforeAd: () => pauseAudioAndGame(),
  afterAd: () => resumeAudioAndGame(),
});
if (ad.rewarded) {
  // Optional one-time server verification against reward spoofing:
  if (ad.rewardToken) await game.ads.verifyReward(ad.rewardToken);
  revivePlayer();
}

// 2. Round-End Interstitial (automatically skipped for "remove_ads" owners & protected by cooldown)
await game.ads.showInterstitial("round_end");

// 3. Inside hosted /<owner>/<slug> iframe bundles without importing @iuiu-game/sdk:
const hostedAd = await window.iuiu?.ads?.showRewarded("revive");
const isAdFree = await window.iuiu?.ads?.isAdFree();
```

### 10.6 Tip Jar, Pay-What-You-Want (PWYW) & Flexible Paywall

Enable **Tip Jar** (with custom PWYW amounts + Supporter Wall) or **Paywall** (`timed_trial`, `full_unlock`, or `level_gate`, with optional PWYW and `$0` free pass) in Console → Monetization. Hosted game pages enforce `timed_trial` and `full_unlock` with zero code, or call from inside your game:

```ts
// Open Tip Jar / Pay-What-You-Want modal from an in-game Support button
await window.iuiu?.tipJar?.open();
const { supporters } = (await window.iuiu?.tipJar?.getSupporters()) || { supporters: [] };

// Trigger in-game chapter / level gate (resolves { unlocked: boolean })
const gate = await window.iuiu?.paywall?.requireUnlock();
if (gate?.unlocked) enterChapterTwo();

// Direct @iuiu-game/sdk calls (custom UI / external hosts)
await game.tipJar.sendTip({ amountCents: 500, message: "Awesome game!" });
const unlocked = await game.paywall.isUnlocked();
```

## 11. Verify All Edge Primitives

```bash
npx @iuiu-game/cli verify
```

## 12. Local Test Design & Live Real-Device QA with Pinky MCP

When **Pinky** (`https://github.com/DIYgod/pinky`) is available as an MCP server, design mobile tests locally in `iuiu.qa.json` and stream live progress, 0–100 Quality Scores, auto-fixes, and screenshots directly to iuiu:

```bash
# 1. Scaffold customizable local test plan (iuiu.qa.json)
npx @iuiu-game/cli qa init

# 2. Start live tracked QA run (opens real-time progress bar on 11i.xyz)
npx @iuiu-game/cli qa start --plan iuiu.qa.json --device "iPhone 16 Pro" --platform ios --os "iOS 26.1"

# 3. Stream per-case status, auto-fixes & real-device screenshots as Pinky runs
npx @iuiu-game/cli qa update --case touch_controls --status fixed --score 96 --autofix "Added touch-action: none" --screenshot ./qa-touch.png

# 4. Finalize Quality Score (0-100 / S-F), promote screenshots & publish Verified via Pinky badge
npx @iuiu-game/cli qa finish --summary "Verified on iPhone 16 Pro via Pinky." --publish-badge --promote-screenshots
```

## 13. Zero-ICP First-Time Launch (TapTap, Bilibili Toy, Xiaohongshu & Douyin Space)

Publish directly from a fresh local game directory without an ICP-filed domain — `iuiu launch` can auto-create the iuiu project (`--create`), auto-upload `./dist` or `./index.html`, run channel preflight checks, and orchestrate official channel CLIs:

```bash
# Brand-new game folder: auto-create iuiu project + upload ./dist + first-time launch
npx @iuiu-game/cli launch taptap --create "<Game Name>" --dir ./dist       # TapTap H5 (CN · taptap-cli · window.tap)
npx @iuiu-game/cli launch taptap-play --create "<Game Name>" --dir ./dist  # TapTap Play (play.taptap.com · taptap-play.mjs · xd-play.js)
npx @iuiu-game/cli launch bilibili --create "<Game Name>" --dir ./dist
npx @iuiu-game/cli launch xiaohongshu --create "<Game Name>" --dir ./dist
npx @iuiu-game/cli launch douyin --create "<Game Name>" --dir ./dist
npx @iuiu-game/cli launch all-cn --create "<Game Name>" --dir ./dist

# TapTap H5 (CN): launch official taptap-cli auth & auto-sync App ID, leaderboards & rewarded ad space ID
npx @iuiu-game/cli taptap connect --project <projectId>
npx @iuiu-game/cli taptap upload --project <projectId> --yes
npx @iuiu-game/cli taptap sync --project <projectId>

# TapTap Play (play.taptap.com): check, release snapshot & pull creator plays/comments stats via taptap-play.mjs
npx @iuiu-game/cli taptap-play check --dir ./.iuiu-dist/taptap-play
npx @iuiu-game/cli taptap-play release <SNAPSHOT> --execute --submit-review
npx @iuiu-game/cli taptap-play stats --days 7
```
