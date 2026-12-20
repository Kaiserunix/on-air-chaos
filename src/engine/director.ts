import type {
  ActContext,
  ActHudInfo,
  ActId,
  ActionDir,
  ActModule,
  ActSnapshot,
  AssetBundle,
  AvatarStyle,
  ChatDanmaku,
  GameMode,
  HoldDir,
  LeaderboardRow,
  RuleCard,
  SeatHolds,
  SeatId,
  SeatMeta,
  SfxEvent,
  ShellCallbacks,
  ShowPhase,
  ShowSnapshot,
} from './types';
import { onLangChange, t } from './i18n';
import { SoundEngine } from './audio';
import {
  IuiuBridge,
  leaderboardName,
  localizedGuest,
  type BridgeParticipant,
  type SyncedShowPacket,
} from '../sdk/iuiuClient';

const MEDLEY_ACT_MS = 20_000;
const SINGLE_ACT_MS = 60_000;
const ZOOM_IN_MS = 550;
export const ZOOM_OUT_MS = 450;
const SWITCH_DURATION_MS = ZOOM_OUT_MS + ZOOM_IN_MS;
const RULE_CARD_MS = 1700;
export const RULE_SKIP_READY_MS = 450;
const SYNC_INTERVAL_MS = 66; // ~15Hz authoritative broadcast
const MIN_RENDER_MS = 14.5;
const PREVIEW_LOOP_MS = 3_000;
const ACT_IDS = [1, 2, 3] as const;

// Keep the existing wire keys. Live updates may omit unchanged cameras and highlights.
type ShowUpdate = Omit<SyncedShowPacket, 'actStates' | 'highlights'> & {
  actStates: Partial<SyncedShowPacket['actStates']>;
  highlights?: SyncedShowPacket['highlights'];
};

export const RULE_CARDS: Record<ActId, Omit<RuleCard, 'selfTag' | 'skipReadyMs'>> = {
  1: {
    actId: 1, isFinalX2: false,
    get headline() { return t('按 + 变大，别挤爆！', "Tap + to Puff, Don't Pop!"); },
    get subline() { return t('爆框最胖 0 分', 'Overfill = Biggest 0 pts'); },
    get minusVerb() { return t('缩小', 'SHRINK'); },
    get plusVerb() { return t('变大', 'PUFF!'); },
  },
  2: {
    actId: 2, isFinalX2: false,
    get headline() { return t('按住 + 吹蜡烛，保住假发！', 'Hold + to Blow, Save The Wig!'); },
    get subline() { return t('吹太猛假发飞走', 'Too Hard = Wig Flies Off'); },
    get minusVerb() { return t('收气', 'SOFT'); },
    get plusVerb() { return t('长按 + 吹', 'HOLD + BLOW'); },
  },
  3: {
    actId: 3, isFinalX2: true,
    get headline() { return t('按左右稳住皇上！', 'Balance The Emperor!'); },
    get subline() { return t('歪过头甩飞 · ×2', 'Tip Over = Eject · ×2'); },
    get minusVerb() { return t('往左扶', 'LEFT'); },
    get plusVerb() { return t('往右扶', 'RIGHT'); },
  },
};

// The desk and bot chatter share the same four keycaps, including in single-act mode.
const CHAT_LINES = {
  1: [['别吸了!', 'Stop puffing!'], ['我来缩!', "I'll shrink!"], ['再大点!', 'Go bigger!'], ['谁又吸!', 'Who puffed?!']],
  2: [['假发要飞!', "Wig's lifting!"], ['快收气!', 'Ease off!'], ['谁在猛吹!', 'Too hard!!'], ['加点力!', 'Blow more!']],
  3: [['救驾!!', 'Save him!!'], ['别往那抬!', 'Wrong way!'], ['别贪元宝!', 'Ignore gold!'], ['皇上飞啦!', "He's flying!"]],
} as const;

const PREVIEW_LINES = [
  ['玻璃要裂了!!', 'Glass is cracking!!'],
  ['假发起飞!!', 'Wig liftoff!!'],
  ['皇上飞啦!!', "He's airborne!!"],
] as const;

function chatPresets(id: ActId): ActModule['quickChats'] {
  const [a, b, c, d] = CHAT_LINES[id];
  return [t(a[0], a[1]), t(b[0], b[1]), t(c[0], c[1]), t(d[0], d[1])];
}

export const QUICK_CHATS = {
  get 1() { return chatPresets(1); },
  get 2() { return chatPresets(2); },
  get 3() { return chatPresets(3); },
};

const KNOWN_LINES = [...CHAT_LINES[1], ...CHAT_LINES[2], ...CHAT_LINES[3], ...PREVIEW_LINES];
function localizedChat(text: string): string {
  const pair = KNOWN_LINES.find(([zh, en]) => text === zh || text === en);
  return pair ? t(pair[0], pair[1]) : text;
}

function guestName(name: string, seatId: SeatId): string {
  // Only rewrite generated names. Keep custom SDK identities intact.
  const raw = name.trim();
  const host = /^(?:嘉宾|Guest|主播|Host)\s*#?(\d{1,2})$/.exec(raw);
  if (host) return t('主播', 'Host') + host[1].padStart(2, '0');
  if (!raw || raw === '嘉宾' || raw === 'Guest') return t('嘉宾P', 'Guest P') + (seatId + 1);
  return localizedGuest(raw);
}

interface SeatPaletteEntry {
  color: string;
  accent: string;
  symbol: string;
  hatId: AvatarStyle['hatId'];
  glassesId: AvatarStyle['glassesId'];
  badgeId: AvatarStyle['badgeId'];
  botName: string;
  botPersona: 'greedy' | 'honest' | 'copycat';
}

const SEAT_PALETTE: readonly SeatPaletteEntry[] = [
  {
    color: '#FFD84D',
    accent: '#FFF3B0',
    symbol: '★',
    hatId: 'grad',
    glassesId: 'none',
    badgeId: 'star',
    get botName() { return t('阿强', 'Joe'); },
    botPersona: 'honest',
  },
  {
    color: '#FF5E8A',
    accent: '#FFC7D8',
    symbol: '♥',
    hatId: 'party',
    glassesId: 'round',
    badgeId: 'heart',
    get botName() { return t('小王', 'Mochi'); },
    botPersona: 'greedy',
  },
  {
    color: '#35D4FF',
    accent: '#C4F3FF',
    symbol: '◆',
    hatId: 'headband',
    glassesId: 'shades',
    badgeId: 'diamond',
    get botName() { return t('阿珍', 'Yumi'); },
    botPersona: 'honest',
  },
  {
    color: '#4BE38A',
    accent: '#C8FBE0',
    symbol: '♣',
    hatId: 'crown',
    glassesId: 'spiral',
    badgeId: 'club',
    get botName() { return t('老张', 'Kenji'); },
    botPersona: 'copycat',
  },
];

const AVATAR_COLORS = [
  { color: '#FFD84D', accent: '#FFF3B0', get name() { return t('黄色', 'Yellow'); } },
  { color: '#FF5E8A', accent: '#FFC7D8', get name() { return t('粉色', 'Pink'); } },
  { color: '#35D4FF', accent: '#C4F3FF', get name() { return t('蓝色', 'Blue'); } },
  { color: '#4BE38A', accent: '#C8FBE0', get name() { return t('绿色', 'Green'); } },
  { color: '#FF8A3D', accent: '#FFD6B5', get name() { return t('橙色', 'Orange'); } },
  { color: '#C084FC', accent: '#EBD4FF', get name() { return t('紫色', 'Purple'); } },
] as const;

const BLOWER_POSITIONS = [
  ['左上', 'Top-Left'], ['左下', 'Bottom-Left'], ['右上', 'Top-Right'], ['右下', 'Bottom-Right'],
] as const;

function buildRuleCard(actId: ActId, mySeatId: SeatId, seats: SeatMeta[]): RuleCard {
  let selfTag: string;
  if (actId === 1) {
    // Follow the actual puffer after a costume change or a seat reassignment.
    const me = seats[mySeatId];
    const color = AVATAR_COLORS.find(c => c.color === me?.color) ?? AVATAR_COLORS[mySeatId];
    const symbol = me?.symbol || SEAT_PALETTE[mySeatId].symbol;
    const badge = symbol === '◆' ? '♦' : symbol;
    selfTag = t(`你是 ${badge} ${color.name}河豚`, `You: ${badge} ${color.name} Puffer`);
  } else if (actId === 2) {
    const [zh, en] = BLOWER_POSITIONS[mySeatId];
    selfTag = t(`控制${zh}方嘉宾`, `You: ${en} Guest`);
  } else {
    selfTag = t(`你是 P${mySeatId + 1} 轿夫 · ×2 终局`, `You: P${mySeatId + 1} Bearer · ×2 Finale`);
  }
  return { ...RULE_CARDS[actId], selfTag, skipReadyMs: RULE_SKIP_READY_MS };
}

const BADGE_SYMBOLS: Record<AvatarStyle['badgeId'], string> = {
  star: '★',
  heart: '♥',
  diamond: '◆',
  club: '♣',
};

export interface DirectorShellHandle {
  update(snapshot: ShowSnapshot, hud: ActHudInfo, assets: AssetBundle, dtMs: number): void;
  triggerButtonFlash(dir: ActionDir): void;
}

function clonePlain<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function resolveColorPair(colorIndex: number, fallbackSeatId: SeatId): { color: string; accent: string } {
  const idx = ((Math.floor(colorIndex) % AVATAR_COLORS.length) + AVATAR_COLORS.length) % AVATAR_COLORS.length;
  return AVATAR_COLORS[idx] ?? AVATAR_COLORS[fallbackSeatId];
}

function makeDefaultSeat(seatId: SeatId, overrides?: Partial<SeatMeta>): SeatMeta {
  const p = SEAT_PALETTE[seatId];
  const avatar: AvatarStyle = {
    colorIndex: seatId,
    hatId: p.hatId,
    glassesId: p.glassesId,
    badgeId: p.badgeId,
    ...(overrides?.avatar ?? {}),
  };
  const colorEntry = resolveColorPair(avatar.colorIndex, seatId);
  return {
    seatId,
    playerId: overrides?.playerId ?? `local_bot_${seatId}`,
    name: overrides?.isBot === false || overrides?.name ? guestName(overrides.name ?? '', seatId) : p.botName,
    isBot: overrides?.isBot ?? true,
    botPersona: overrides?.botPersona ?? p.botPersona,
    color: overrides?.color ?? colorEntry.color,
    accent: overrides?.accent ?? colorEntry.accent,
    symbol: overrides?.symbol ?? BADGE_SYMBOLS[avatar.badgeId] ?? p.symbol,
    avatar,
    score: overrides?.score ?? 0,
    actScores: overrides?.actScores ? [...overrides.actScores] as [number, number, number] : [0, 0, 0],
    stats: overrides?.stats
      ? { ...overrides.stats }
      : { bigCount: 0, rescueCount: 0, failCount: 0, perfectCount: 0 },
  };
}

export class GameDirector {
  private readonly acts: Record<ActId, ActModule>;
  private readonly audio: SoundEngine;
  private readonly bridge: IuiuBridge;
  private shell: DirectorShellHandle | null = null;
  private assets: AssetBundle;

  private matchId = '';
  private mode: GameMode = 'medley';
  private phase: ShowPhase = 'lobby';
  private phaseElapsedMs = 0;
  private lastRemoteAtMs = 0;
  private activeAct: ActId = 1;
  private matchElapsedMs = 0;
  private matchDurationMs = 60_000;
  private actElapsedMs = 0;
  private actDurationMs = MEDLEY_ACT_MS;
  private seed = 1001;

  private seats: SeatMeta[] = [];
  private seatHolds: SeatHolds = [0, 0, 0, 0];
  private mySeatId: SeatId = 0;
  private actStates: Record<ActId, any> = { 1: null, 2: null, 3: null };
  private highlights: Partial<Record<ActId, ActSnapshot>> = {};
  private highlightsVersion = 0;
  private lastBroadcastHighlightsVersion = -1;
  private remoteHumanPeers: Map<string, number> | null = null;
  private danmaku: ChatDanmaku[] = [];
  private leaderboard: LeaderboardRow[] = [];
  private personalBest = 0;
  private roomCode = 'LIVE';
  private isOnline = false;
  private readonly unsubscribeLang: () => void;
  private isHost = true;
  private readonly isPreview: boolean;

  private sfxSeq = 0;
  private recentSfx: Array<{ seq: number; event: SfxEvent }> = [];
  private lastRemoteSfxSeq = -1;
  private hasSyncedRemoteOnce = false;

  private rafId: number | null = null;
  private bgFallbackTimer: number | null = null;
  private lastFrameMs = 0;
  private syncAccumMs = 0;
  private localBotAccumMs = 0;
  private lastBotChatAt = 0;
  private resultSubmitted = false;
  private dirtyState = false;

  // Preview 3.0s showcase state
  private previewElapsedMs = 0;
  private previewSegment: 0 | 1 | 2 | 3 | 4 = 0;
  private previewPulseFlags = new Set<number>();

  constructor(
    acts: Record<ActId, ActModule>,
    initialAssets: AssetBundle,
    audio?: SoundEngine
  ) {
    this.acts = acts;
    this.assets = initialAssets;

    const previewFlag = (() => {
      try {
        return new URLSearchParams(window.location.search).get('iuiu_preview') === '1';
      } catch {
        return false;
      }
    })();
    this.isPreview = previewFlag;
    this.audio = audio ?? new SoundEngine({ isPreview: this.isPreview });

    this.bridge = new IuiuBridge({
      onParticipantsChange: (participants, _hostId, myPlayerId) =>
        this.handleParticipantsChange(participants, myPlayerId),
      onHostChange: (isHost) => this.handleHostChange(isHost),
      onRemoteState: (packet) => this.applyRemoteState(packet),
      onRemoteInput: (playerId, dir) => this.handleRemoteInput(playerId, dir),
      onRemoteHold: (playerId, dir) => this.handleRemoteHold(playerId, dir),
      onRemoteStartShow: (mode) => {
        if (!this.isHost) return;
        // Lobby starts always carry a mode. A mode-less start asks to play the
        // current card and cannot turn into an in-game action on late delivery.
        if (mode === undefined) this.skipRuleCard();
        else this.startShow(mode);
      },
      onRemoteReturnToLobby: () => {
        if (this.isHost && this.phase === 'result') this.returnToLobby();
      },
      onRemoteChat: (msg) => this.handleRemoteChat(msg),
      onRemoteAvatar: (playerId, avatar) => this.handleRemoteAvatar(playerId, avatar),
      onRemoteReplay: (mode) => this.handleRemoteReplay(mode),
      onBotAiTick: (botPlayerId, dtMs) => this.handleSdkBotTick(botPlayerId, dtMs),
      onLeaderboardUpdate: (rows) => {
        this.leaderboard = rows.map(row => ({ ...row, name: leaderboardName(row.name) }));
      },
      onPersonalBestUpdate: (best) => {
        this.personalBest = Math.max(this.personalBest, best);
      },
      onRoomCodeChange: (code, online) => {
        this.roomCode = code;
        this.isOnline = online;
        // Online rooms announce their code before delivering the first roster.
        if (online) this.remoteHumanPeers = null;
        if (online && this.isHost) {
          // Preserve the provisional local player's position and score when auth resolves.
          this.seats[this.mySeatId].playerId = this.bridge.getMyPlayerId();
        }
        // The user can press Start before the asynchronous SDK connection finishes.
        if (online && this.isHost && this.phase !== 'lobby' && this.phase !== 'result') {
          void this.bridge.startLeaderboardRun();
        }
      },
    });

    this.roomCode = this.isPreview ? 'LIVE' : this.bridge.getRoomCode();
    this.personalBest = this.bridge.getPersonalBest();
    this.leaderboard = this.bridge.getInitialLeaderboard();

    // Seat 0 = local player immediately on frame 0; Seats 1-3 = instant lively AI bots
    this.seats = [
      makeDefaultSeat(0, {
        playerId: this.bridge.getMyPlayerId(),
        name: this.isPreview ? t('主播01', 'Host01') : this.bridge.getMyName(),
        isBot: this.isPreview,
        avatar: this.bridge.getMyAvatar(),
      }),
      makeDefaultSeat(1),
      makeDefaultSeat(2),
      makeDefaultSeat(3),
    ];
    this.mySeatId = 0;

    if (this.isPreview) {
      // An injected SoundEngine may already have been unlocked outside the preview.
      this.audio.setPreviewMode(true);
      this.syncBgm();
      this.resetPreviewCycle();
    } else {
      this.resetShow('medley', 'lobby');
    }
    this.unsubscribeLang = onLangChange(() => {
      this.localizeSeats(this.seats);
      for (const msg of this.danmaku) {
        msg.text = localizedChat(msg.text);
        msg.authorName = this.seats[msg.seatId]?.name ?? msg.authorName;
      }
      this.leaderboard = this.leaderboard.map(row => ({ ...row, name: leaderboardName(row.name) }));
      this.localizeHighlights();
      this.renderCurrentFrame(0);
    });
  }

  private localizeSeats(seats: SeatMeta[]): void {
    for (const seat of seats) {
      seat.name = seat.isBot && !(this.isPreview && seat.seatId === 0)
        ? SEAT_PALETTE[seat.seatId].botName : guestName(seat.name, seat.seatId);
    }
  }

  private localizeHighlights(): void {
    for (const id of ACT_IDS) {
      const snap = this.highlights[id];
      if (!snap) continue;
      this.localizeSeats(snap.seatsCopy);
      const act = this.acts[id];
      if (snap.stampText === 'ON AIR!') {
        snap.caption = `${act.camLabel} · ${t(act.titleZh, act.titleEn)}`;
      }
    }
  }

  public attachShell(shell: DirectorShellHandle): void {
    this.shell = shell;
  }

  public setAssets(assets: AssetBundle): void {
    this.assets = assets;
  }

  public getCallbacks(): ShellCallbacks {
    return {
      onInput: (dir) => this.handleLocalInput(dir),
      onHoldChange: (dir) => this.handleHoldChange(dir),
      onStartShow: (mode) => this.startShow(mode),
      onSkipRuleCard: () => this.skipRuleCard(),
      onReturnToLobby: () => this.returnToLobby(),
      onOpenLeaderboard: () => {
        if (!this.isPreview) void this.bridge.refreshLeaderboard();
      },
      onQuickChat: (text) => this.handleLocalQuickChat(text),
      onReplay: (mode) => this.handleLocalReplay(mode),
      onToggleMute: () => this.toggleMute(),
      onUpdateAvatar: (patch) => this.handleLocalAvatarUpdate(patch),
      onCopyInvite: () => this.bridge.copyInviteLink(),
      onOpenDualTest: () => this.bridge.openDualTest(),
      onJoinRoom: async (code) => {
        if (this.isPreview) return;
        const target = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 8);
        if (!target || target === this.roomCode) return;
        // Don't advertise the previous room's live show during discovery.
        this.resetShow('medley', 'lobby');
        this.remoteHumanPeers = null;
        this.hasSyncedRemoteOnce = false;
        this.lastRemoteSfxSeq = -1;
        await this.bridge.joinRoom(target);
      },
    };
  }

  public start(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();

    // Render frame 0 immediately (<1s instant playable!)
    this.renderCurrentFrame(16);

    // Connect online/local multiplayer asynchronously without blocking frame 0
    if (!this.isPreview) {
      window.addEventListener('blur', this.releaseLocalHold);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      void this.bridge.connect();
    }

    // Keep presentation time independent of the simulation clock, which can also
    // be reset by input and host migration between animation callbacks.
    let lastRenderMs = this.lastFrameMs;
    let renderedPhase = this.phase;
    let renderedAct = this.activeAct;
    let renderedMatch = this.matchId;
    const advanceFrame = (nowMs: number, background: boolean) => {
      const rawDt = Math.max(0, nowMs - this.lastFrameMs);
      this.lastFrameMs = Math.max(nowMs, this.lastFrameMs);
      this.step(this.isPreview ? Math.min(80, rawDt) : rawDt, nowMs);

      const elapsedMs = Math.max(0, nowMs - lastRenderMs);
      const cut = renderedPhase !== this.phase || renderedAct !== this.activeAct || renderedMatch !== this.matchId;
      if (!cut && (background || elapsedMs < MIN_RENDER_MS)) return;
      lastRenderMs = nowMs;
      renderedPhase = this.phase;
      renderedAct = this.activeAct;
      renderedMatch = this.matchId;
      this.renderCurrentFrame(Math.min(80, elapsedMs));
    };

    const tick = (nowMs: number) => {
      advanceFrame(nowMs, false);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);

    // Keep host simulation & multiplayer broadcast alive even if the host tab is background-throttled
    if (!this.isPreview && this.bgFallbackTimer === null) {
      this.bgFallbackTimer = window.setInterval(() => {
        if (!this.isHost) return;
        const nowMs = performance.now();
        if (nowMs - this.lastFrameMs >= 140) advanceFrame(nowMs, true);
      }, 100);
    }
  }

  public destroy(): void {
    this.unsubscribeLang();
    if (!this.isPreview) {
      window.removeEventListener('blur', this.releaseLocalHold);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.releaseHolds();
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.bgFallbackTimer !== null) {
      window.clearInterval(this.bgFallbackTimer);
      this.bgFallbackTimer = null;
    }
    this.bridge.destroy();
    this.audio.destroy();
  }

  public getSnapshot(): ShowSnapshot {
    const phaseDurationMs = this.phaseDurationMs;
    // Guests interpolate presentation time between packets. Only the host can cross a phase boundary.
    const offsetMs = this.isHost || !this.hasSyncedRemoteOnce ? 0 : Math.max(0, performance.now() - this.lastRemoteAtMs);
    const phaseElapsedMs = Math.min(phaseDurationMs || Infinity, this.phaseElapsedMs + offsetMs);
    const advance = this.phase === 'playing' && !this.isPreview ? phaseElapsedMs - this.phaseElapsedMs : 0;
    const matchElapsedMs = this.matchElapsedMs + advance;
    return {
      matchId: this.matchId,
      mode: this.mode,
      phase: this.phase,
      phaseElapsedMs,
      phaseDurationMs,
      ruleCard: this.phase === 'rule_card' ? buildRuleCard(this.activeAct, this.mySeatId, this.seats) : null,
      showRemainingSec: Math.max(0, Math.ceil((this.matchDurationMs - matchElapsedMs) / 1000)),
      activeAct: this.activeAct,
      matchElapsedMs,
      matchDurationMs: this.matchDurationMs,
      actElapsedMs: this.actElapsedMs + advance,
      actDurationMs: this.actDurationMs,
      switchProgress: this.phase === 'switching' ? phaseElapsedMs / phaseDurationMs : 0,
      seats: this.seats,
      mySeatId: this.mySeatId,
      actStates: this.actStates,
      highlights: this.highlights,
      roomCode: this.roomCode,
      isOnline: this.isOnline,
      isHost: this.isHost,
      isPreview: this.isPreview,
      danmaku: this.danmaku,
      leaderboard: this.leaderboard,
      personalBest: this.personalBest,
      muted: this.audio.isMuted(),
    };
  }

  private get phaseDurationMs(): number {
    if (this.isPreview) return this.phase === 'switching' ? 100 : PREVIEW_LOOP_MS - 100;
    switch (this.phase) {
      case 'zoom_in': return ZOOM_IN_MS;
      case 'rule_card': return RULE_CARD_MS;
      case 'switching': return SWITCH_DURATION_MS;
      case 'playing': return this.actDurationMs;
      default: return 0;
    }
  }

  private syncBgm(): void {
    this.audio.setBgmTension(0);
    if (this.isPreview) {
      this.audio.setBgmTrack(null);
      return;
    }
    // activeAct already names the incoming camera throughout the channel change.
    if (this.phase === 'lobby' || this.phase === 'result') this.audio.setBgmTrack(this.phase);
    else this.audio.setBgmTrack(`act${this.activeAct}`);
    if (this.phase === 'switching') this.audio.duckBgm(330, 0.45);
  }

  private renderCurrentFrame(dtMs: number): void {
    const act = this.acts[this.activeAct];
    const state = this.actStates[this.activeAct];
    const hud = act.getHudInfo(state);
    if (!this.isPreview && this.phase === 'playing') {
      // The music clock eases toward this target independently of the display frame rate.
      const tension = hud.rescueOnly ? 0.95 : hud.danger ? Math.max(0.75, hud.meterRatio) : hud.meterRatio * 0.65;
      this.audio.setBgmTension(tension);
    }
    this.shell?.update(this.getSnapshot(), hud, this.assets, dtMs);
  }

  public startShow(mode: GameMode = this.mode): void {
    if (this.isPreview || this.phase !== 'lobby') return;
    this.audio.unlock();
    if (!this.isHost) {
      this.bridge.sendStartShow(mode);
      return;
    }
    this.beginRun(mode);
  }

  public skipRuleCard(): void {
    if (this.isPreview || this.phase !== 'rule_card') return;
    if (!this.isHost) {
      // The guest sees interpolated time, but only the host advances the clock.
      if (this.getSnapshot().phaseElapsedMs >= RULE_SKIP_READY_MS) this.bridge.sendStartShow();
      return;
    }
    if (this.phaseElapsedMs < RULE_SKIP_READY_MS) return;
    this.lastFrameMs = performance.now();
    this.emitSfx({ type: 'button', intensity: 0.9 });
    this.advancePhase();
  }

  public returnToLobby(): void {
    if (this.isPreview || this.phase === 'lobby') return;
    if (!this.isHost) {
      if (this.phase === 'result') this.bridge.sendReturnToLobby();
      return;
    }
    this.resetShow('medley', 'lobby');
    this.broadcastAuthoritativeState();
  }

  private beginRun(mode: GameMode): void {
    this.resetShow(mode, 'zoom_in');
    void this.bridge.startLeaderboardRun();
    this.emitSfx({ type: 'go' });
    this.broadcastAuthoritativeState();
  }

  private resetShow(mode: GameMode, phase: 'lobby' | 'zoom_in'): void {
    if (this.phase === 'playing') this.releaseHolds();
    this.phase = phase;
    this.phaseElapsedMs = 0;
    this.lastFrameMs = performance.now();
    this.danmaku = [];
    this.recentSfx = [];
    this.lastBotChatAt = 0;
    this.mode = mode;
    this.matchId = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.seed = Math.floor(Math.random() * 900_000) + 1000;
    this.activeAct = mode === 'act2' ? 2 : mode === 'act3' ? 3 : 1;
    this.matchElapsedMs = 0;
    this.matchDurationMs = 60_000;
    this.actElapsedMs = 0;
    this.actDurationMs = mode === 'medley' ? MEDLEY_ACT_MS : SINGLE_ACT_MS;
    this.highlights = {};
    this.highlightsVersion++;
    this.resultSubmitted = false;
    this.syncAccumMs = 0;
    this.localBotAccumMs = 0;

    for (const seat of this.seats) {
      seat.score = 0;
      seat.actScores = [0, 0, 0];
      seat.stats = { bigCount: 0, rescueCount: 0, failCount: 0, perfectCount: 0 };
    }

    const isSingle = mode !== 'medley';
    this.actStates = {
      1: this.acts[1].createInitialState(this.seed + 11, isSingle && mode === 'act1'),
      2: this.acts[2].createInitialState(this.seed + 22, isSingle && mode === 'act2'),
      3: this.acts[3].createInitialState(this.seed + 33, isSingle && mode === 'act3'),
    };
    this.syncBgm();
  }

  private step(dtMs: number, nowMs: number): void {
    if (this.danmaku.length > 0) {
      const cutoff = Date.now() - 9500;
      if (this.danmaku[0].createdAt < cutoff) {
        this.danmaku = this.danmaku.filter((d) => d.createdAt >= cutoff);
      }
    }

    if (this.isPreview) {
      this.stepPreview(dtMs, nowMs);
      return;
    }
    if (!this.isHost) return;

    // Consume the whole frame, including any remainder after a cut. Subdivide long
    // background frames so the acts' physics clamps never discard active time.
    let remaining = dtMs;
    while (remaining > 0) {
      const duration = this.phaseDurationMs;
      if (!duration) {
        // Standby cameras can animate from phaseElapsedMs without running physics or bots.
        this.phaseElapsedMs += remaining;
        break;
      }
      const slice = Math.min(remaining, duration - this.phaseElapsedMs, this.phase === 'playing' ? 80 : Infinity);
      const before = this.phaseElapsedMs;
      this.phaseElapsedMs += slice;
      this.syncAccumMs += slice;
      remaining -= slice;

      if (this.phase === 'playing') {
        this.tickPlaying(slice, nowMs - remaining);
      } else if (this.phase === 'switching' && before < ZOOM_OUT_MS && this.phaseElapsedMs >= ZOOM_OUT_MS) {
        this.emitSfx({ type: 'static', intensity: 1 });
        this.dirtyState = true;
      }

      if (this.phaseElapsedMs >= duration) this.advancePhase();
    }

    // Solo phase changes publish directly. Bot taps and holds must not wake the network.
    if (!this.hasRemoteHumanPeers) return;
    if (this.dirtyState || (this.phaseDurationMs > 0 && this.syncAccumMs >= SYNC_INTERVAL_MS)) {
      this.broadcastAuthoritativeState();
    }
  }

  private tickPlaying(dtMs: number, nowMs: number): void {
    this.actElapsedMs = this.phaseElapsedMs;
    const base = this.mode === 'medley' ? (this.activeAct - 1) * MEDLEY_ACT_MS : 0;
    this.matchElapsedMs = base + this.actElapsedMs;
    const act = this.acts[this.activeAct];
    const state = this.actStates[this.activeAct];

    this.localBotAccumMs += dtMs;
    if (this.localBotAccumMs >= 95) {
      const botDt = this.localBotAccumMs;
      this.localBotAccumMs = 0;
      for (const seat of this.seats) {
        if (!seat.isBot || this.bridge.isSdkAiManagingBot(seat.playerId)) continue;
        const dir = act.botDecide(state, seat, botDt, nowMs);
        if (dir && act.applyInput(state, seat.seatId, dir, nowMs)) this.dirtyState = true;
      }
    }

    act.tickHost(state, dtMs, this.createActContext(this.activeAct));
  }

  private advancePhase(): void {
    this.phaseElapsedMs = 0;
    switch (this.phase) {
      case 'zoom_in':
      case 'switching':
        this.phase = 'rule_card';
        break;
      case 'rule_card':
        this.phase = 'playing';
        this.localBotAccumMs = 0;
        break;
      case 'playing':
        this.ensureHighlightExists(this.activeAct);
        this.releaseHolds();
        if (this.mode === 'medley' && this.activeAct < 3) {
          this.activeAct = (this.activeAct + 1) as ActId;
          this.actElapsedMs = 0;
          this.phase = 'switching';
        } else {
          this.phase = 'result';
        }
        break;
    }
    this.syncBgm();
    if (this.phase === 'result') {
      this.emitSfx({ type: 'fanfare', intensity: 1 });
      this.submitResult();
    }
    this.broadcastAuthoritativeState();
  }

  private submitResult(): void {
    const seat = this.seats[this.mySeatId];
    if (this.resultSubmitted || !seat || seat.playerId !== this.bridge.getMyPlayerId()) return;
    this.resultSubmitted = true;
    void this.bridge.submitMatchResult(seat.score, this.mode, this.highlights);
  }

  private createActContext(actId: ActId): ActContext {
    return {
      act: actId,
      isSingleActMode: this.mode !== 'medley',
      totalDurationMs: this.actDurationMs,
      elapsedMs: this.actElapsedMs,
      seats: this.seats,
      mySeatId: this.mySeatId,
      isHost: this.isHost,
      isPreview: this.isPreview,
      emitSfx: (ev) => this.emitSfx(ev),
      recordSnapshot: (snap) => this.recordHighlightSnapshot(snap),
      addScore: (seatId, delta, statKey) => this.applySeatScore(actId, seatId, delta, statKey),
    };
  }

  private emitSfx(event: SfxEvent): void {
    this.audio.play(event);
    if (this.isHost && !this.isPreview) {
      this.sfxSeq += 1;
      this.recentSfx.push({ seq: this.sfxSeq, event });
      if (this.recentSfx.length > 8) {
        this.recentSfx.shift();
      }
      // Trigger lively bot telop commentary on dramatic comedic beats
      if (
        event.type === 'squish' ||
        event.type === 'wig' ||
        event.type === 'eject' ||
        event.type === 'perfect'
      ) {
        this.maybeEmitBotReactionChat(event.type);
      }
    }
  }

  private maybeEmitBotReactionChat(kind: 'squish' | 'wig' | 'eject' | 'perfect'): void {
    const now = Date.now();
    if (now - this.lastBotChatAt < 4200) return;
    const bots = this.seats.filter((s) => s.isBot);
    if (bots.length === 0) return;
    if (Math.random() > 0.52) return;

    this.lastBotChatAt = now;
    const bot = bots[Math.floor(Math.random() * bots.length)];
    const chats = QUICK_CHATS[this.activeAct];
    const pickIdx = kind === 'perfect' ? 3 : Math.floor(Math.random() * Math.min(3, chats.length));
    const text = chats[pickIdx] || chats[0];
    this.pushDanmaku(bot.seatId, bot.name, bot.color, text);
    this.bridge.sendChat(text, bot.name);
  }

  private recordHighlightSnapshot(snap: ActSnapshot): void {
    const existing = this.highlights[snap.act];
    if (!existing || snap.dramaScore >= existing.dramaScore) {
      this.highlights[snap.act] = {
        ...snap,
        stateCopy: clonePlain(snap.stateCopy),
        seatsCopy: clonePlain(snap.seatsCopy),
      };
      this.highlightsVersion++;
    }
  }

  private ensureHighlightExists(actId: ActId): void {
    if (this.highlights[actId]) return;
    const act = this.acts[actId];
    this.highlights[actId] = {
      act: actId,
      roundIndex: 1,
      outcome: 'safe',
      dramaScore: 10,
      stampText: 'ON AIR!',
      caption: `${act.camLabel} · ${t(act.titleZh, act.titleEn)}`,
      stateCopy: clonePlain(this.actStates[actId] as Record<string, unknown>),
      seatsCopy: clonePlain(this.seats),
    };
    this.highlightsVersion++;
  }

  private applySeatScore(
    actId: ActId,
    seatId: SeatId,
    delta: number,
    statKey?: 'bigCount' | 'rescueCount' | 'failCount' | 'perfectCount'
  ): void {
    const seat = this.seats[seatId];
    if (!seat) return;
    const nextScore = Math.max(0, Math.round(seat.score + delta));
    seat.actScores[actId - 1] += nextScore - seat.score;
    seat.score = nextScore;
    if (statKey) {
      seat.stats[statKey] += 1;
    }
  }

  // ---- Dedicated 3.0s Self-Contained Looping Preview Showcase (?iuiu_preview=1) ----

  private resetPreviewCycle(): void {
    this.previewElapsedMs = 0;
    this.previewSegment = 0;
    this.previewPulseFlags.clear();
    this.mode = 'medley';
    this.matchId = 'preview_loop';
    this.matchDurationMs = 60_000;
    this.actDurationMs = MEDLEY_ACT_MS;
    this.phase = 'playing';
    this.activeAct = 1;
    this.actElapsedMs = 0;
    this.matchElapsedMs = 0;
    this.phaseElapsedMs = 0;

    this.seed = 4242;
    this.actStates = {
      1: this.acts[1].createInitialState(this.seed + 1, false),
      2: this.acts[2].createInitialState(this.seed + 2, false),
      3: this.acts[3].createInitialState(this.seed + 3, false),
    };
    this.actStates[1].isPreview = true;
    this.danmaku = [
      {
        id: 'prev_1',
        seatId: 1,
        authorName: this.seats[1].name,
        color: '#FF5E8A',
        text: t(...PREVIEW_LINES[0]),
        createdAt: Date.now(),
      },
    ];
  }

  private createSilentPreviewCtx(actId: ActId, elapsedMs: number): ActContext {
    return {
      act: actId,
      isSingleActMode: false,
      totalDurationMs: MEDLEY_ACT_MS,
      elapsedMs,
      seats: this.seats,
      mySeatId: 0,
      isHost: true,
      isPreview: true,
      emitSfx: () => undefined,
      recordSnapshot: () => undefined,
      addScore: () => undefined,
    };
  }

  private stepPreview(dtMs: number, nowMs: number): void {
    this.previewElapsedMs += dtMs;
    if (this.previewElapsedMs >= PREVIEW_LOOP_MS) {
      this.resetPreviewCycle();
      return;
    }

    const elapsedMs = this.previewElapsedMs;
    this.phaseElapsedMs = elapsedMs < 2900 ? elapsedMs : elapsedMs - 2900;

    // 0.00s - 1.75s: CAM 1 Pufferfish class photo -> rapid '+' puffs -> giant glass squish + FAIL stamp!
    if (elapsedMs < 1750) {
      this.phase = 'playing';
      this.activeAct = 1;

      // Rapidly fire '+' button presses during early shot phase so all 4 puffers swell into overload
      const baseNow = Math.max(10_000, nowMs);
      if (elapsedMs >= 260 && !this.previewPulseFlags.has(1)) {
        this.previewPulseFlags.add(1);
        this.acts[1].applyInput(this.actStates[1], 0, 1, baseNow);
        this.acts[1].applyInput(this.actStates[1], 1, 1, baseNow);
        this.shell?.triggerButtonFlash(1);
      }
      if (elapsedMs >= 520 && !this.previewPulseFlags.has(2)) {
        this.previewPulseFlags.add(2);
        this.acts[1].applyInput(this.actStates[1], 2, 1, baseNow + 300);
        this.acts[1].applyInput(this.actStates[1], 3, 1, baseNow + 300);
        this.shell?.triggerButtonFlash(1);
      }
      if (elapsedMs >= 760 && !this.previewPulseFlags.has(3)) {
        this.previewPulseFlags.add(3);
        this.acts[1].applyInput(this.actStates[1], 0, 1, baseNow + 600);
        this.acts[1].applyInput(this.actStates[1], 1, 1, baseNow + 600);
        this.shell?.triggerButtonFlash(1);
      }

      // Advance shot clock to hit 4.2s shutter right at ~1.22s real time, then hold dramatic squish freeze!
      const speed = elapsedMs < 1240 ? 3.42 : 0.72;
      const simDt = dtMs * speed;
      this.actElapsedMs += simDt;
      this.matchElapsedMs = this.actElapsedMs;
      this.acts[1].tickHost(this.actStates[1], simDt, this.createSilentPreviewCtx(1, this.actElapsedMs));
      return;
    }

    // 1.75s - 2.35s: CAM 2 Grandpa Birthday -> max hurricane blow -> wig rockets into orbit!
    if (elapsedMs < 2350) {
      if (this.previewSegment !== 2) {
        this.previewSegment = 2;
        this.phase = 'playing';
        this.activeAct = 2;
        this.actStates[2] = this.acts[2].createInitialState(this.seed + 22, false);

        // Pre-warm Act 2 straight to peak wind tension (~3.95s into Round 1)
        let simNow = Math.max(20_000, nowMs + 2000);
        let simElapsed = 0;
        for (let step = 0; step < 3; step++) {
          for (const sid of [0, 1, 2, 3] as SeatId[]) {
            this.acts[2].applyInput(this.actStates[2], sid, 1, simNow);
          }
          simNow += 260;
          this.acts[2].tickHost(this.actStates[2], 260, this.createSilentPreviewCtx(2, simElapsed));
          simElapsed += 260;
        }
        while (simElapsed < 3950) {
          this.acts[2].tickHost(this.actStates[2], 120, this.createSilentPreviewCtx(2, simElapsed));
          simElapsed += 120;
        }
        this.actElapsedMs = simElapsed;
        this.matchElapsedMs = MEDLEY_ACT_MS + simElapsed;
        this.shell?.triggerButtonFlash(1);
        this.danmaku = [
          {
            id: 'prev_2',
            seatId: 2,
            authorName: this.seats[2].name,
            color: '#35D4FF',
            text: t(...PREVIEW_LINES[1]),
            createdAt: Date.now(),
          },
        ];
      }

      const simDt = dtMs * 1.45;
      this.actElapsedMs += simDt;
      this.matchElapsedMs = MEDLEY_ACT_MS + this.actElapsedMs;
      this.acts[2].tickHost(this.actStates[2], simDt, this.createSilentPreviewCtx(2, this.actElapsedMs));
      return;
    }

    // 2.35s - 2.90s: CAM 3 Emperor Palanquin -> extreme tilt + Royal Eject slide!
    if (elapsedMs < 2900) {
      if (this.previewSegment !== 3) {
        this.previewSegment = 3;
        this.phase = 'playing';
        this.activeAct = 3;
        this.actStates[3] = this.acts[3].createInitialState(this.seed + 33, false);

        // Pre-warm Act 3 with frantic right-side yanks so the sedan tilts steeply & emperor slides out!
        let simNow = Math.max(30_000, nowMs + 4000);
        let simElapsed = 0;
        for (let i = 0; i < 8; i++) {
          for (const sid of [0, 1, 2, 3] as SeatId[]) {
            this.acts[3].applyInput(this.actStates[3], sid, 1, simNow);
          }
          simNow += 220;
          this.acts[3].tickHost(this.actStates[3], 110, this.createSilentPreviewCtx(3, simElapsed));
          simElapsed += 110;
        }
        this.actElapsedMs = simElapsed;
        this.matchElapsedMs = MEDLEY_ACT_MS * 2 + simElapsed;
        this.shell?.triggerButtonFlash(1);
        this.danmaku = [
          {
            id: 'prev_3',
            seatId: 3,
            authorName: this.seats[3].name,
            color: '#4BE38A',
            text: t(...PREVIEW_LINES[2]),
            createdAt: Date.now(),
          },
        ];
      }

      const simDt = dtMs * 1.45;
      this.actElapsedMs += simDt;
      this.matchElapsedMs = MEDLEY_ACT_MS * 2 + this.actElapsedMs;
      this.acts[3].tickHost(this.actStates[3], simDt, this.createSilentPreviewCtx(3, this.actElapsedMs));
      return;
    }

    // 2.90s - 3.00s: Crisp CRT static channel-loop reset
    this.previewSegment = 4;
    this.phase = 'switching';
    this.activeAct = 1;
  }

  // ---- Input, Chat, Avatar, Replay Callbacks ----

  private readonly releaseLocalHold = (): void => this.handleHoldChange(0);

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) this.releaseLocalHold();
  };

  private setSeatHold(seatId: SeatId, dir: HoldDir): void {
    this.seatHolds[seatId] = dir;
    this.acts[this.activeAct].setHold?.(this.actStates[this.activeAct], seatId, dir, performance.now());
    this.dirtyState = true;
  }

  public handleHoldChange(dir: HoldDir): void {
    if (this.isPreview || this.phase !== 'playing' || this.seatHolds[this.mySeatId] === dir) return;
    if (this.seats[this.mySeatId]?.playerId !== this.bridge.getMyPlayerId()) return;
    this.setSeatHold(this.mySeatId, dir);
    if (!this.isHost) this.bridge.sendHold(dir);
  }

  private handleRemoteHold(playerId: string, dir: HoldDir): void {
    if (!this.isHost || this.isPreview || this.phase !== 'playing') return;
    const seat = this.seats.find((s) => s.playerId === playerId && !s.isBot);
    if (!seat || this.seatHolds[seat.seatId] === dir) return;
    this.setSeatHold(seat.seatId, dir);
  }

  private releaseHolds(): void {
    if (this.phase !== 'playing') return;
    if (!this.isHost) this.bridge.sendHold(0);
    for (const seat of this.seats) this.setSeatHold(seat.seatId, 0);
  }

  private handleLocalInput(dir: ActionDir): void {
    if (this.isPreview) return;
    this.audio.unlock();
    this.audio.play({ type: 'button', intensity: 0.9 });
    this.shell?.triggerButtonFlash(dir);

    if (this.phase !== 'playing') return;

    if (this.isHost) {
      const act = this.acts[this.activeAct];
      const state = this.actStates[this.activeAct];
      if (act.applyInput(state, this.mySeatId, dir, performance.now())) {
        this.dirtyState = true;
      }
    } else {
      this.bridge.sendInput(dir);
    }
  }

  private handleLocalQuickChat(text: string): void {
    if (this.isPreview) return;
    this.audio.unlock();
    const clean = text.trim().slice(0, 48);
    if (!clean) return;
    const seat = this.seats[this.mySeatId];
    if (!seat) return;
    this.pushDanmaku(seat.seatId, seat.name, seat.color, clean);
    this.audio.play({ type: 'chat', intensity: 0.9 });
    this.bridge.sendChat(clean, seat.name);
  }

  private handleLocalReplay(mode?: GameMode): void {
    if (this.isPreview) return;
    if (this.phase === 'lobby') return this.startShow(mode);
    this.audio.unlock();
    const nextMode = mode ?? this.mode;
    if (this.isHost) {
      this.beginRun(nextMode);
    } else {
      this.bridge.sendReplayRequest(nextMode);
    }
  }

  private toggleMute(): void {
    const next = !this.audio.isMuted();
    this.audio.setMuted(next);
    if (!next) {
      this.audio.unlock();
      this.audio.play({ type: 'button', intensity: 0.8 });
    }
  }

  private handleLocalAvatarUpdate(patch: Partial<AvatarStyle>): void {
    if (this.isPreview) return;
    const updated = this.bridge.updateAvatar(patch);
    const mySeat = this.seats[this.mySeatId];
    if (mySeat) {
      this.applyAvatarToSeat(mySeat, updated);
      this.dirtyState = true;
    }
  }

  private applyAvatarToSeat(seat: SeatMeta, patch: Partial<AvatarStyle>): void {
    seat.avatar = { ...seat.avatar, ...patch };
    const colorEntry = resolveColorPair(seat.avatar.colorIndex, seat.seatId);
    seat.color = colorEntry.color;
    seat.accent = colorEntry.accent;
    seat.symbol = BADGE_SYMBOLS[seat.avatar.badgeId] ?? SEAT_PALETTE[seat.seatId].symbol;
  }

  private pushDanmaku(seatId: SeatId, authorName: string, color: string, text: string, id?: string): void {
    const msgId = id ?? `d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    if (this.danmaku.some((d) => d.id === msgId)) return;
    this.danmaku = [
      ...this.danmaku.slice(-9),
      {
        id: msgId,
        seatId,
        authorName,
        color,
        text: localizedChat(text),
        createdAt: Date.now(),
      },
    ];
  }

  // ---- Multiplayer Bridge Handlers ----

  private get hasRemoteHumanPeers(): boolean {
    return !!this.remoteHumanPeers?.size;
  }

  private handleParticipantsChange(participants: BridgeParticipant[], myPlayerId: string): void {
    if (this.isPreview) return;

    const humans = participants.filter((p) => !p.isBot).slice(0, 4);
    const sdkBots = participants.filter((p) => p.isBot);
    // Bot state batches also trigger this callback. Track joins independently of seat
    // assignments so a reconnect with the same player ID gets a fresh baseline too.
    const peers = new Map<string, number>();
    let forceFull = this.remoteHumanPeers === null;
    for (const { playerId, joinedAt } of humans) {
      if (!playerId || playerId === myPlayerId) continue;
      peers.set(playerId, joinedAt);
      if (!this.remoteHumanPeers?.has(playerId) || this.remoteHumanPeers.get(playerId) !== joinedAt) forceFull = true;
    }
    this.remoteHumanPeers = peers;

    const oldByPlayerId = new Map(this.seats.map((s) => [s.playerId, s]));
    const bySeat = new Map<SeatId, BridgeParticipant>();
    const unseated: BridgeParticipant[] = [];
    // Once a camera is live, each human owns a physical position in the act state.
    // Keep those positions through departures, backfill, and host migration.
    for (const human of humans) {
      const prev = oldByPlayerId.get(human.playerId);
      if (prev && this.phase !== 'lobby') bySeat.set(prev.seatId, human);
      else unseated.push(human);
    }

    const nextSeats = this.seats.map((existing) => {
      const { seatId } = existing;
      const participant = bySeat.get(seatId) ?? unseated.shift() ?? sdkBots.shift();
      if (!existing.isBot && participant?.playerId !== existing.playerId && this.phase === 'playing') {
        this.setSeatHold(seatId, 0);
      }
      if (!participant) {
        if (existing.isBot && existing.playerId === `local_bot_${seatId}`) return existing;
        return makeDefaultSeat(seatId, existing.isBot ? {
          score: existing.score, actScores: existing.actScores, stats: existing.stats,
        } : undefined);
      }

      const { playerId, isBot } = participant;
      const prev = oldByPlayerId.get(playerId) ?? (isBot && existing.isBot ? existing : undefined);
      const avatar = playerId === myPlayerId ? this.bridge.getMyAvatar() : participant.avatar;
      return makeDefaultSeat(seatId, {
        playerId,
        name: isBot ? SEAT_PALETTE[seatId].botName : participant.name || prev?.name,
        isBot,
        botPersona: participant.botPersona,
        avatar: avatar ? { ...(prev?.avatar ?? makeDefaultSeat(seatId).avatar), ...avatar } : prev?.avatar,
        score: prev?.score,
        actScores: prev?.actScores,
        stats: prev?.stats,
      });
    });

    const rosterChanged = nextSeats.some((seat, i) => {
      const old = this.seats[i];
      return seat.playerId !== old.playerId || seat.name !== old.name || seat.isBot !== old.isBot ||
        seat.color !== old.color || seat.symbol !== old.symbol || seat.avatar.hatId !== old.avatar.hatId ||
        seat.avatar.glassesId !== old.avatar.glassesId;
    });
    this.seats = nextSeats;
    const myIdx = this.seats.findIndex((s) => s.playerId === myPlayerId);
    this.mySeatId = (myIdx >= 0 ? myIdx : 0) as SeatId;
    if (this.isHost && (forceFull || (this.hasRemoteHumanPeers && rosterChanged))) {
      this.broadcastAuthoritativeState(forceFull);
    }
  }

  private handleHostChange(isHost: boolean): void {
    const wasHost = this.isHost;
    this.isHost = isHost;
    if (isHost && !wasHost) {
      // Resume from the last actual simulation tick, never from the interpolated UI clock.
      this.lastFrameMs = performance.now();
      if (this.phase === 'playing') {
        for (const { seatId } of this.seats) this.setSeatHold(seatId, this.seatHolds[seatId]);
      }
      this.broadcastAuthoritativeState(true);
    }
  }

  private handleSdkBotTick(botPlayerId: string, dtMs: number): ActionDir | 0 {
    if (!this.isHost || this.phase !== 'playing' || this.isPreview) return 0;
    const seat = this.seats.find((s) => s.playerId === botPlayerId);
    if (!seat) return 0;
    const act = this.acts[this.activeAct];
    const state = this.actStates[this.activeAct];
    const nowMs = performance.now();
    const dir = act.botDecide(state, seat, dtMs, nowMs);
    if (dir === -1 || dir === 1) {
      if (act.applyInput(state, seat.seatId, dir, nowMs)) {
        this.dirtyState = true;
        return dir;
      }
    }
    return 0;
  }

  private handleRemoteInput(playerId: string, dir: ActionDir): void {
    if (!this.isHost || this.phase !== 'playing') return;
    const seat = this.seats.find((s) => s.playerId === playerId);
    if (!seat) return;
    const act = this.acts[this.activeAct];
    const state = this.actStates[this.activeAct];
    if (act.applyInput(state, seat.seatId, dir, performance.now())) {
      this.dirtyState = true;
      this.broadcastAuthoritativeState();
    }
  }

  private handleRemoteChat(msg: {
    id: string;
    playerId: string;
    authorName: string;
    text: string;
    createdAt: number;
  }): void {
    const seat = this.seats.find((s) => s.playerId === msg.playerId);
    const seatId = (seat?.seatId ?? 0) as SeatId;
    const color = seat?.color ?? '#FFD84D';
    const name = seat?.name ?? msg.authorName;
    this.pushDanmaku(seatId, name, color, msg.text, msg.id);
    this.audio.play({ type: 'chat', intensity: 0.8 });
  }

  private handleRemoteAvatar(playerId: string, avatar: Partial<AvatarStyle>): void {
    const seat = this.seats.find((s) => s.playerId === playerId);
    if (seat) {
      this.applyAvatarToSeat(seat, avatar);
      if (this.isHost) {
        this.dirtyState = true;
        this.broadcastAuthoritativeState();
      }
    }
  }

  private handleRemoteReplay(mode?: GameMode): void {
    if (!this.isHost) return;
    this.beginRun(mode ?? this.mode);
  }

  private broadcastAuthoritativeState(forceFull = false): void {
    if (!this.isHost || this.isPreview) return;
    this.syncAccumMs = 0;
    this.dirtyState = false;
    const actStates = this.phase === 'playing' && !forceFull
      ? { [this.activeAct]: this.actStates[this.activeAct] }
      : this.actStates;
    const packet: ShowUpdate = {
      matchId: this.matchId,
      mode: this.mode,
      phase: this.phase,
      phaseElapsedMs: this.phaseElapsedMs,
      activeAct: this.activeAct,
      matchElapsedMs: this.matchElapsedMs,
      matchDurationMs: this.matchDurationMs,
      actElapsedMs: this.actElapsedMs,
      actDurationMs: this.actDurationMs,
      switchProgress: this.phase === 'switching' ? this.phaseElapsedMs / SWITCH_DURATION_MS : 0,
      seats: this.seats.map(seat => ({
        ...seat, actScores: [...seat.actScores], stats: { ...seat.stats }, avatar: { ...seat.avatar },
      })),
      seatHolds: [...this.seatHolds],
      actStates: clonePlain(actStates),
      sfxSeq: this.sfxSeq,
      recentSfx: [...this.recentSfx],
    };
    if (forceFull || this.phase === 'switching' || this.phase === 'result' ||
        this.highlightsVersion !== this.lastBroadcastHighlightsVersion) {
      // Each snapshot owns its frozen copies. Only the per-act index changes.
      packet.highlights = { ...this.highlights };
      this.lastBroadcastHighlightsVersion = this.highlightsVersion;
    }
    // The bridge forwards the show unchanged, but its legacy signature requires every field.
    this.bridge.broadcastShowState(packet as SyncedShowPacket);
  }

  private applyRemoteState(packet: ShowUpdate): void {
    if (this.isHost || this.isPreview) return;

    const newMatch = this.matchId !== packet.matchId;
    const musicChanged = this.phase !== packet.phase || this.activeAct !== packet.activeAct;
    const sameAct = !newMatch && this.activeAct === packet.activeAct &&
      this.phase === 'playing' && packet.phase === 'playing';
    if (!sameAct) this.releaseHolds();
    const localHold = this.seatHolds[this.mySeatId];
    const pendingStart = !this.hasSyncedRemoteOnce && this.phase !== 'lobby' &&
      this.phase !== 'result' && packet.phase === 'lobby' ? this.mode : null;

    this.lastRemoteAtMs = performance.now();
    this.matchId = packet.matchId;
    this.mode = packet.mode;
    this.phase = packet.phase;
    this.phaseElapsedMs = packet.phaseElapsedMs ?? (packet.phase === 'playing'
      ? packet.actElapsedMs : packet.switchProgress * SWITCH_DURATION_MS);
    this.activeAct = packet.activeAct;
    if (musicChanged) this.syncBgm();
    this.matchElapsedMs = packet.matchElapsedMs;
    this.matchDurationMs = packet.matchDurationMs;
    this.actElapsedMs = packet.actElapsedMs;
    this.actDurationMs = packet.actDurationMs;
    this.seatHolds = packet.seatHolds ? [...packet.seatHolds] : [0, 0, 0, 0];

    if (Array.isArray(packet.seats) && packet.seats.length === 4) {
      this.seats = packet.seats.map(seat => ({ ...seat }));
      this.localizeSeats(this.seats);
      const myId = this.bridge.getMyPlayerId();
      const idx = this.seats.findIndex((s) => s.playerId === myId);
      if (idx >= 0) {
        this.mySeatId = idx as SeatId;
        // A packet in flight must not undo a local release or suppress the next press.
        if (sameAct) this.seatHolds[this.mySeatId] = localHold;
      }
    }

    for (const id of ACT_IDS) {
      const state = packet.actStates?.[id];
      if (state != null) this.actStates[id] = state;
    }

    if (packet.highlights !== undefined) {
      this.highlights = packet.highlights;
      this.localizeHighlights();
      this.highlightsVersion++;
    }
    this.sfxSeq = packet.sfxSeq;
    this.recentSfx = packet.recentSfx;

    // Play newly occurred remote SFX events
    if (!this.hasSyncedRemoteOnce) {
      this.hasSyncedRemoteOnce = true;
      this.lastRemoteSfxSeq = packet.sfxSeq;
    } else if (Array.isArray(packet.recentSfx)) {
      for (const item of packet.recentSfx) {
        if (item.seq > this.lastRemoteSfxSeq) {
          this.audio.play(item.event);
          this.lastRemoteSfxSeq = item.seq;
        }
      }
    }

    if (newMatch) {
      this.danmaku = [];
      // A late observer of the result has no run to submit, even on subsequent roster updates.
      this.resultSubmitted = this.phase === 'result';
      if (this.phase !== 'lobby' && this.phase !== 'result') void this.bridge.startLeaderboardRun();
    } else if (this.phase === 'result') {
      this.submitResult();
    }

    if (pendingStart) this.bridge.sendStartShow(pendingStart);
  }
}
