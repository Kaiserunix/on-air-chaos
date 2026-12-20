/// <reference types="vite/client" />

import { t } from '../engine/i18n';

import {
  createGameClient,
  type AuthSession,
  type GameRoomClient,
  type IuiuGameClient,
  type RoomPlayer,
} from '@iuiu-game/sdk';
import type {
  ActionDir,
  ActId,
  ActSnapshot,
  AvatarStyle,
  GameMode,
  HoldDir,
  LeaderboardRow,
  SeatHolds,
  SeatMeta,
  SfxEvent,
  ShowPhase,
} from '../engine/types';
import { safeGet, safeGetJson, safeSet, safeSetJson } from './safeStorage';

export interface BridgeParticipant {
  playerId: string;
  name: string;
  isBot: boolean;
  botPersona?: 'greedy' | 'honest' | 'copycat';
  avatar?: Partial<AvatarStyle>;
  joinedAt: number;
}

export interface SyncedShowPacket {
  matchId: string;
  mode: GameMode;
  phase: ShowPhase;
  phaseElapsedMs: number;
  activeAct: ActId;
  matchElapsedMs: number;
  matchDurationMs: number;
  actElapsedMs: number;
  actDurationMs: number;
  switchProgress: number;
  seats: SeatMeta[];
  seatHolds: SeatHolds;
  actStates: Record<ActId, unknown>;
  highlights: Partial<Record<ActId, ActSnapshot>>;
  sfxSeq: number;
  recentSfx: Array<{ seq: number; event: SfxEvent }>;
}

export interface IuiuBridgeHandlers {
  onParticipantsChange: (
    participants: BridgeParticipant[],
    hostPlayerId: string,
    myPlayerId: string
  ) => void;
  onHostChange: (isHost: boolean) => void;
  onRemoteState: (packet: SyncedShowPacket) => void;
  onRemoteInput: (playerId: string, dir: ActionDir) => void;
  onRemoteHold?: (playerId: string, dir: HoldDir) => void;
  onRemoteStartShow?: (mode?: GameMode) => void;
  onRemoteReturnToLobby?: () => void;
  onRemoteChat: (msg: {
    id: string;
    playerId: string;
    authorName: string;
    text: string;
    createdAt: number;
  }) => void;
  onRemoteAvatar: (playerId: string, avatar: Partial<AvatarStyle>) => void;
  onRemoteReplay: (mode?: GameMode) => void;
  onBotAiTick?: (botPlayerId: string, dtMs: number) => ActionDir | 0;
  onLeaderboardUpdate: (rows: LeaderboardRow[]) => void;
  onPersonalBestUpdate: (best: number) => void;
  onRoomCodeChange: (code: string, isOnline: boolean) => void;
}

interface ProgressSave {
  personalBest: number;
  avatar?: AvatarStyle;
  matchesPlayed?: number;
  lastHighlights?: Array<{ act: ActId; outcome: string; stampText: string; dramaScore: number }>;
  [key: string]: unknown;
}

interface LocalPeerRecord {
  playerId: string;
  name: string;
  slotRank: number;
  liveHost?: boolean;
  joinedAt: number;
  lastSeen: number;
  avatar?: AvatarStyle;
}

interface HoldMessage {
  dir: HoldDir;
  matchId?: string;
  actId?: ActId;
}

type LocalChannelMsg =
  | { type: 'hello'; peer: LocalPeerRecord }
  | { type: 'hello_ack'; peer: LocalPeerRecord }
  | { type: 'ping'; playerId: string; ts: number }
  | { type: 'bye'; playerId: string }
  | { type: 'state'; hostId: string; packet: SyncedShowPacket }
  | { type: 'input'; playerId: string; dir: ActionDir }
  | ({ type: 'hold'; playerId: string } & HoldMessage)
  | { type: 'start_show'; playerId: string; mode?: GameMode }
  | { type: 'return_to_lobby'; playerId: string }
  | {
      type: 'chat';
      id: string;
      playerId: string;
      authorName: string;
      text: string;
      createdAt: number;
    }
  | { type: 'avatar'; playerId: string; avatar: Partial<AvatarStyle> }
  | { type: 'replay'; playerId: string; mode?: GameMode };

function botNames() {
  return [t('手抖小王', 'Mochi'), t('强迫症阿珍', 'Yumi'), t('抢镜老张', 'Kenji'), t('淡定阿强', 'Chill Joe')];
}
const BOT_PERSONAS: Array<'greedy' | 'honest' | 'copycat'> = ['greedy', 'honest', 'copycat'];
const BOT_HATS: Array<AvatarStyle['hatId']> = ['party', 'headband', 'crown', 'grad'];
const BOT_GLASSES: Array<AvatarStyle['glassesId']> = ['round', 'shades', 'spiral', 'none'];
const BOT_BADGES: Array<AvatarStyle['badgeId']> = ['heart', 'diamond', 'club', 'star'];

const SEEDS = [
  ['导播老王', 'Director Bob', 620],
  ['假发守护神', 'Wig Guardian', 540],
  ['河豚影帝', 'Puffer King', 485],
  ['御前金牌轿夫', 'Royal Lifter', 430],
  ['深夜字幕君', 'Caption Kid', 375],
  ['抢镜狂魔阿珍', 'Scene Stealer', 320],
] as const;

// Saved and remote rows may have been created in either language.
export function localizedGuest(name: string): string {
  const match = /^(?:嘉宾|Guest)\s*(#?\d+|P\d+)?$/i.exec(name);
  if (!match) return name;
  const suffix = match[1] ?? '';
  return t('嘉宾' + suffix, suffix ? 'Guest ' + suffix : 'Guest');
}

export function leaderboardName(name: string): string {
  const seed = SEEDS.find(([zh, en]) => name === zh || name === en);
  return seed ? t(seed[0], seed[1]) : localizedGuest(name);
}

const DEFAULT_AVATAR: AvatarStyle = {
  colorIndex: 0,
  hatId: 'grad',
  glassesId: 'none',
  badgeId: 'star',
};

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function getQueryParams(): URLSearchParams {
  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return new URLSearchParams();
  }
}

function sanitizeAvatar(raw: unknown): Partial<AvatarStyle> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<AvatarStyle> = {};
  if (typeof obj.colorIndex === 'number' && obj.colorIndex >= 0 && obj.colorIndex <= 5) {
    out.colorIndex = Math.floor(obj.colorIndex);
  }
  if (obj.hatId === 'grad' || obj.hatId === 'crown' || obj.hatId === 'party' || obj.hatId === 'headband') {
    out.hatId = obj.hatId;
  }
  if (obj.glassesId === 'none' || obj.glassesId === 'round' || obj.glassesId === 'shades' || obj.glassesId === 'spiral') {
    out.glassesId = obj.glassesId;
  }
  if (obj.badgeId === 'star' || obj.badgeId === 'heart' || obj.badgeId === 'diamond' || obj.badgeId === 'club') {
    out.badgeId = obj.badgeId;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function getHostWindowBridge(): Record<string, any> | undefined {
  try {
    return (window as unknown as { iuiu?: Record<string, any> }).iuiu;
  } catch {
    return undefined;
  }
}

function getHostConfig(): { projectId?: string; publishableKey?: string; endpoint?: string } | undefined {
  try {
    return (window as unknown as {
      IUIU_CONFIG?: { projectId?: string; publishableKey?: string; endpoint?: string };
    }).IUIU_CONFIG;
  } catch {
    return undefined;
  }
}

export class IuiuBridge {
  public readonly isPreview: boolean;
  public readonly slot: string | undefined;
  public readonly storageNamespace: string | undefined;

  private handlers: IuiuBridgeHandlers;
  private client: IuiuGameClient | null = null;
  private room: GameRoomClient<Record<string, unknown>, Record<string, unknown>> | null = null;
  private roomCleanups: Array<() => void> = [];
  private sdkAiCleanup: (() => void) | null = null;
  private debugSyncCleanup: (() => void) | null = null;

  private localChannel: BroadcastChannel | null = null;
  private localPeers = new Map<string, LocalPeerRecord>();
  private localHostId = '';
  private lastSentHold: HoldDir = 0;
  private currentShow: Pick<SyncedShowPacket, 'matchId' | 'activeAct' | 'phase'> | null = null;
  private localHeartbeatTimer: number | null = null;
  private localBeforeUnload: (() => void) | null = null;

  private myPlayerId: string;
  private myName: string;
  private myAvatar: AvatarStyle;
  private myJoinedAt: number;
  private roomCode: string;
  private isOnline = false;
  private isHostValue = true;
  private personalBest = 0;
  private cloudSaveVersion: number | undefined = undefined;
  private activeRunToken: string | undefined = undefined;
  private runGeneration = 0;
  private localLeaderboard: LeaderboardRow[] = SEEDS.map(([zh, en, score], i) => ({
    rank: i + 1, name: t(zh, en), score,
  }));
  private destroyed = false;

  constructor(handlers: IuiuBridgeHandlers) {
    this.handlers = handlers;

    const params = getQueryParams();
    this.isPreview = params.get('iuiu_preview') === '1';
    this.slot = params.get('slot') || params.get('iuiu_slot') || undefined;
    this.storageNamespace = this.slot ? `slot_${this.slot}` : undefined;

    const existingId = safeGet('player_id', this.storageNamespace);
    if (existingId) {
      this.myPlayerId = existingId;
    } else {
      const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
      this.myPlayerId = this.slot ? `local_${this.slot}_${rand}` : `local_${rand}`;
      safeSet('player_id', this.myPlayerId, this.storageNamespace);
    }

    const savedName = safeGet('player_name', this.storageNamespace);
    if (savedName) {
      this.myName = savedName;
    } else if (this.slot) {
      const slot = this.slot.toUpperCase();
      this.myName = t('嘉宾' + slot, 'Guest ' + slot);
    } else {
      const num = Math.floor(10 + Math.random() * 89);
      this.myName = t('嘉宾#' + num, 'Guest #' + num);
      safeSet('player_name', this.myName, this.storageNamespace);
    }

    const savedAvatar = sanitizeAvatar(safeGetJson<Partial<AvatarStyle>>('avatar', {}, this.storageNamespace));
    this.myAvatar = {
      ...DEFAULT_AVATAR,
      ...(this.slot === 'p2' ? { colorIndex: 1, hatId: 'party', badgeId: 'heart' } : {}),
      ...(this.slot === 'p3' ? { colorIndex: 2, hatId: 'headband', badgeId: 'diamond' } : {}),
      ...(this.slot === 'p4' ? { colorIndex: 3, hatId: 'crown', badgeId: 'club' } : {}),
      ...savedAvatar,
    };

    const savedBest = Number(safeGet('personal_best', this.storageNamespace) ?? '0');
    this.personalBest = Number.isFinite(savedBest) && savedBest > 0 ? savedBest : 0;

    const savedLb = safeGetJson<LeaderboardRow[]>('local_leaderboard', [], undefined);
    if (Array.isArray(savedLb) && savedLb.length > 0) {
      this.localLeaderboard = savedLb;
    }

    this.myJoinedAt = Date.now();

    const hostAutoRoom = getHostWindowBridge()?.channel?.context?.autoRoomCode;
    const urlRoom = params.get('room') || params.get('iuiu_room') || hostAutoRoom;
    this.roomCode = urlRoom ? String(urlRoom).trim().toUpperCase().slice(0, 8) : generateRoomCode();
  }

  public getMyPlayerId(): string {
    return this.myPlayerId;
  }

  public getMyName(): string {
    return localizedGuest(this.myName);
  }

  public getMyAvatar(): AvatarStyle {
    return { ...this.myAvatar };
  }

  public getRoomCode(): string {
    return this.roomCode;
  }

  public getIsOnline(): boolean {
    return this.isOnline;
  }

  public getIsHost(): boolean {
    return this.isHostValue;
  }

  public getPersonalBest(): number {
    return this.personalBest;
  }

  public getInitialLeaderboard(): LeaderboardRow[] {
    return this.formatLeaderboard(this.localLeaderboard);
  }

  public isSdkAiManagingBot(playerId: string): boolean {
    if (!this.isOnline || !this.room) return false;
    return this.room.bots.some((b) => b.playerId === playerId);
  }

  public async connect(): Promise<void> {
    if (this.isPreview || this.destroyed) {
      this.handlers.onRoomCodeChange('LIVE', false);
      return;
    }

    const hostCfg = getHostConfig();
    const projectId = (hostCfg?.projectId ?? import.meta.env.VITE_IUIU_PROJECT_ID ?? '').trim();
    const publishableKey = (hostCfg?.publishableKey ?? import.meta.env.VITE_IUIU_KEY ?? '').trim();
    const endpoint = (
      hostCfg?.endpoint ??
      import.meta.env.VITE_IUIU_ENDPOINT ??
      'https://11i.xyz'
    ).trim();

    if (!projectId || !publishableKey) {
      this.setupLocalMultiplayer(this.roomCode);
      this.handlers.onLeaderboardUpdate(this.formatLeaderboard(this.localLeaderboard));
      this.handlers.onPersonalBestUpdate(this.personalBest);
      return;
    }

    try {
      const hostBridge = getHostWindowBridge();
      const hostSession = (await hostBridge?.getSession?.().catch(() => undefined)) as
        | AuthSession
        | undefined;

      this.client = createGameClient({
        projectId,
        publishableKey,
        endpoint,
        initialSession: hostSession,
        storageNamespace: this.storageNamespace,
      });

      const session = await this.client.auth.ensureSession({ displayName: this.myName });
      if (this.destroyed) return;

      this.myPlayerId = session.player.id;
      this.myName = session.player.displayName || this.myName;

      const remoteAvatar = sanitizeAvatar(this.client.avatars.getData(session.player));
      if (remoteAvatar) {
        this.myAvatar = { ...this.myAvatar, ...remoteAvatar };
        safeSetJson('avatar', this.myAvatar, this.storageNamespace);
      } else {
        void this.client.avatars
          .setCustom({ data: this.myAvatar as unknown as Record<string, unknown> })
          .catch(() => undefined);
      }

      // Listen for iuiu Dual-Screen Multiplayer Debugger room sync
      if (this.client.debug && typeof this.client.debug.onRoomSync === 'function') {
        this.debugSyncCleanup = this.client.debug.onRoomSync((syncedCode) => {
          if (syncedCode && syncedCode !== this.roomCode) {
            void this.joinRoom(syncedCode);
          }
        });
      }

      // Start loading progress while the room connects.
      void this.hydrateCloudProgress();

      const params = getQueryParams();
      const targetRoom =
        params.get('room') ||
        params.get('iuiu_room') ||
        this.client.debug?.roomCode ||
        hostBridge?.channel?.context?.autoRoomCode ||
        undefined;

      await this.connectOnlineRoom(targetRoom ? String(targetRoom).trim().toUpperCase() : undefined);

      // Signal channel lifecycle ready if hosted inside a channel shell
      try {
        hostBridge?.channel?.lifecycle?.gameReady?.();
      } catch {
        // Ignore
      }
    } catch {
      // Graceful fallback to local BroadcastChannel multiplayer if network/config fails
      this.isOnline = false;
      this.cleanupOnlineRoom();
      this.setupLocalMultiplayer(this.roomCode);
      this.handlers.onLeaderboardUpdate(this.formatLeaderboard(this.localLeaderboard));
      this.handlers.onPersonalBestUpdate(this.personalBest);
    }
  }

  private async connectOnlineRoom(explicitRoomCode?: string): Promise<void> {
    if (!this.client || this.destroyed) return;
    this.cleanupLocalChannel();
    this.cleanupOnlineRoom();

    const initialPlayerState: Record<string, unknown> = {
      avatar: this.myAvatar,
      ready: true,
    };

    const aiFill = {
      enabled: true,
      targetPlayers: 4,
      maxBots: 3,
      replaceOnJoin: true,
      backfillOnLeave: true,
      fillDelayMs: 1500,
    };

    let room: GameRoomClient<Record<string, unknown>, Record<string, unknown>>;
    if (explicitRoomCode) {
      try {
        room = await this.client.rooms.join<Record<string, unknown>, Record<string, unknown>>(
          explicitRoomCode,
          { initialPlayerState }
        );
      } catch {
        // If room doesn't exist yet, create it with that code; if a sibling tab just created it, retry join!
        try {
          room = await this.client.rooms.create<Record<string, unknown>, Record<string, unknown>>(
            {
              name: 'ON AIR! Studio',
              roomCode: explicitRoomCode,
              maxPlayers: 4,
              isPublic: true,
              aiFill,
            },
            { initialPlayerState }
          );
        } catch {
          room = await this.client.rooms.join<Record<string, unknown>, Record<string, unknown>>(
            explicitRoomCode,
            { initialPlayerState }
          );
        }
      }
    } else {
      room = await this.client.rooms.quickMatch<Record<string, unknown>, Record<string, unknown>>({
        name: 'ON AIR! Studio',
        maxPlayers: 4,
        isPublic: true,
        aiFill,
        initialPlayerState,
      });
    }

    if (this.destroyed) {
      room.leave();
      return;
    }

    this.room = room;
    this.isOnline = true;
    this.roomCode = room.roomCode;
    this.isHostValue = room.isHost;
    this.handlers.onHostChange(this.isHostValue);
    this.handlers.onRoomCodeChange(this.roomCode, true);

    // Wire room.ai controller for host-authoritative AI fill & automatic host migration handoff
    this.sdkAiCleanup = room.ai.registerController({
      aiFill,
      tickMs: 100,
      createBot: ({ index }) => ({
        displayName: botNames()[index % 4],
        avatarStyle: 'bot',
        meta: { persona: BOT_PERSONAS[index % BOT_PERSONAS.length] },
        avatarData: {
          colorIndex: (index + 1) % 4,
          hatId: BOT_HATS[index % BOT_HATS.length],
          glassesId: BOT_GLASSES[index % BOT_GLASSES.length],
          badgeId: BOT_BADGES[index % BOT_BADGES.length],
        },
        initialState: { lastDir: 0, seq: 0 },
      }),
      tick: ({ bot, dtMs }) => {
        const dir = this.handlers.onBotAiTick?.(bot.playerId, dtMs) ?? 0;
        if (dir !== 0) {
          return { lastDir: dir, ts: Date.now() };
        }
        return null;
      },
    });

    const emitParticipants = (players: RoomPlayer<Record<string, unknown>>[]) => {
      const mapped: BridgeParticipant[] = players.filter((p) => p.connected !== false || p.isBot).map((p) => {
        const avatarData =
          sanitizeAvatar(this.client?.avatars.getData(p)) ??
          sanitizeAvatar((p.state as Record<string, unknown> | undefined)?.avatar);
        const personaRaw = p.botMeta?.persona;
        const botPersona =
          personaRaw === 'greedy' || personaRaw === 'honest' || personaRaw === 'copycat'
            ? personaRaw
            : undefined;
        return {
          playerId: p.playerId,
          name: p.displayName || (p.isBot ? t('AI嘉宾', 'AI Guest') : t('嘉宾', 'Guest')),
          isBot: Boolean(p.isBot),
          botPersona,
          avatar: avatarData,
          joinedAt: p.joinedAt || 0,
        };
      });
      this.handlers.onParticipantsChange(
        mapped,
        room.hostPlayerId || this.myPlayerId,
        room.myPlayerId || this.myPlayerId
      );
    };

    this.roomCleanups.push(
      room.onPlayersChange((players) => {
        emitParticipants(players);
      })
    );

    this.roomCleanups.push(
      room.onHostChange((_hostId, isMe) => {
        this.isHostValue = isMe;
        this.handlers.onHostChange(isMe);
        emitParticipants(room.players);
      })
    );

    this.roomCleanups.push(
      room.onStateChange((state) => {
        if (this.isHostValue) return;
        const packet = (state as { show?: SyncedShowPacket } | null)?.show;
        if (packet && typeof packet.matchId === 'string') {
          this.receiveShowState(packet);
        }
      })
    );

    this.roomCleanups.push(
      room.on<{ dir: ActionDir }>('input', (payload, fromPlayerId) => {
        if (payload && (payload.dir === -1 || payload.dir === 1)) {
          this.handlers.onRemoteInput(fromPlayerId, payload.dir);
        }
      })
    );

    this.roomCleanups.push(
      room.on<HoldMessage>('hold', (payload, fromPlayerId) => this.receiveHold(fromPlayerId, payload)),
      room.on<{ mode?: GameMode }>('start_show', (payload, fromPlayerId) => {
        if (this.isHostValue && fromPlayerId !== this.myPlayerId) {
          this.handlers.onRemoteStartShow?.(payload?.mode);
        }
      }),
      room.on('return_to_lobby', (_payload, fromPlayerId) => {
        if (this.isHostValue && fromPlayerId !== this.myPlayerId) this.handlers.onRemoteReturnToLobby?.();
      })
    );

    this.roomCleanups.push(
      room.on<{ id?: string; authorName?: string; text: string; createdAt?: number }>(
        'chat',
        (payload, fromPlayerId) => {
          if (!payload || typeof payload.text !== 'string') return;
          if (fromPlayerId === this.myPlayerId) return;
          this.handlers.onRemoteChat({
            id: payload.id || `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            playerId: fromPlayerId,
            authorName: payload.authorName || t('嘉宾', 'Guest'),
            text: payload.text.slice(0, 48),
            createdAt: payload.createdAt || Date.now(),
          });
        }
      )
    );

    this.roomCleanups.push(
      room.on<{ avatar: Partial<AvatarStyle> }>('avatar', (payload, fromPlayerId) => {
        const clean = sanitizeAvatar(payload?.avatar);
        if (clean) {
          this.handlers.onRemoteAvatar(fromPlayerId, clean);
        }
      })
    );

    this.roomCleanups.push(
      room.on<{ mode?: GameMode }>('replay', (payload) => {
        this.handlers.onRemoteReplay(payload?.mode);
      })
    );

    // Emit initial participants & check existing room state immediately
    emitParticipants(room.players);
    const existingShow = (room.state as { show?: SyncedShowPacket } | null)?.show;
    if (!this.isHostValue && existingShow && existingShow !== this.currentShow && typeof existingShow.matchId === 'string') {
      this.receiveShowState(existingShow);
    }

    // Load recent room chat history cleanly
    void this.client.chat
      .getHistory(`room:${this.roomCode}`, { limit: 6 })
      .then((history) => {
        if (this.destroyed || !Array.isArray(history)) return;
        const recent = history.slice(-3);
        for (const msg of recent) {
          this.handlers.onRemoteChat({
            id: msg.id,
            playerId: msg.senderPlayerId,
            authorName: msg.displayName,
            text: msg.content,
            createdAt: Date.parse(msg.createdAt) || Date.now(),
          });
        }
      })
      .catch(() => undefined);

    void this.refreshLeaderboard();
  }

  private setupLocalMultiplayer(code: string): void {
    this.cleanupLocalChannel();
    this.isOnline = false;
    this.roomCode = code.trim().toUpperCase().slice(0, 8) || generateRoomCode();
    this.localPeers.clear();

    // A regular visitor opening the dual test occupies the same priority as P1.
    const slotRank = this.slot === 'p2' ? 1 : this.slot === 'p3' ? 2 : this.slot === 'p4' ? 3 : 0;

    const myRecord: LocalPeerRecord = {
      playerId: this.myPlayerId,
      name: this.myName,
      slotRank,
      joinedAt: this.myJoinedAt,
      lastSeen: Date.now(),
      avatar: this.myAvatar,
    };
    this.localPeers.set(this.myPlayerId, myRecord);

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel(`on-air-room-${this.roomCode}`);
        this.localChannel = ch;
        ch.onmessage = (ev: MessageEvent<LocalChannelMsg>) => {
          this.handleLocalMessage(ev.data);
        };
        ch.postMessage({ type: 'hello', peer: myRecord } satisfies LocalChannelMsg);
      }
    } catch {
      this.localChannel = null;
    }

    this.recomputeLocalRoster();
    this.handlers.onRoomCodeChange(this.roomCode, false);

    this.localHeartbeatTimer = window.setInterval(() => {
      if (this.destroyed) return;
      const now = Date.now();
      const mine = this.localPeers.get(this.myPlayerId);
      if (mine) mine.lastSeen = now;
      this.postLocal({ type: 'ping', playerId: this.myPlayerId, ts: now });

      let removed = false;
      for (const [pid, peer] of this.localPeers.entries()) {
        if (pid !== this.myPlayerId && now - peer.lastSeen > 4200) {
          this.localPeers.delete(pid);
          removed = true;
        }
      }
      if (removed) {
        this.recomputeLocalRoster();
      }
    }, 1000);

    this.localBeforeUnload = () => {
      this.postLocal({ type: 'bye', playerId: this.myPlayerId });
    };
    window.addEventListener('beforeunload', this.localBeforeUnload);
  }

  private postLocal(msg: LocalChannelMsg): void {
    if (!this.localChannel) return;
    try {
      this.localChannel.postMessage(msg);
    } catch {
      // Ignore closed/blocked BroadcastChannel
    }
  }

  private handleLocalMessage(msg: LocalChannelMsg | null | undefined): void {
    if (!msg || typeof msg !== 'object' || this.destroyed) return;
    const now = Date.now();

    switch (msg.type) {
      case 'hello': {
        if (!msg.peer || msg.peer.playerId === this.myPlayerId) return;
        this.localPeers.set(msg.peer.playerId, { ...msg.peer, lastSeen: now });
        const mine = this.localPeers.get(this.myPlayerId);
        if (mine) {
          // Only the window answering discovery can claim an existing show. A new
          // guest may have clicked Start locally before receiving this acknowledgement.
          mine.liveHost = this.isHostValue && !!this.currentShow && this.currentShow.phase !== 'lobby';
          this.postLocal({ type: 'hello_ack', peer: { ...mine, lastSeen: now } });
        }
        this.recomputeLocalRoster();
        break;
      }
      case 'hello_ack': {
        if (!msg.peer || msg.peer.playerId === this.myPlayerId) return;
        this.localPeers.set(msg.peer.playerId, { ...msg.peer, lastSeen: now });
        this.recomputeLocalRoster();
        break;
      }
      case 'ping': {
        if (msg.playerId === this.myPlayerId) return;
        const peer = this.localPeers.get(msg.playerId);
        if (peer) {
          peer.lastSeen = now;
        } else {
          const mine = this.localPeers.get(this.myPlayerId);
          if (mine) {
            this.postLocal({ type: 'hello', peer: { ...mine, lastSeen: now } });
          }
        }
        break;
      }
      case 'bye': {
        if (this.localPeers.delete(msg.playerId)) {
          this.recomputeLocalRoster();
        }
        break;
      }
      case 'state': {
        if (!this.isHostValue && msg.hostId === this.localHostId && msg.packet) {
          const host = this.localPeers.get(msg.hostId);
          if (host) {
            host.lastSeen = now;
            host.liveHost = msg.packet.phase !== 'lobby';
          }
          this.receiveShowState(msg.packet);
        }
        break;
      }
      case 'hold': {
        this.receiveHold(msg.playerId, msg);
        break;
      }
      case 'start_show': {
        if (this.isHostValue && this.localPeers.has(msg.playerId)) this.handlers.onRemoteStartShow?.(msg.mode);
        break;
      }
      case 'return_to_lobby': {
        if (this.isHostValue && this.localPeers.has(msg.playerId)) this.handlers.onRemoteReturnToLobby?.();
        break;
      }
      case 'input': {
        if (msg.playerId !== this.myPlayerId) {
          this.handlers.onRemoteInput(msg.playerId, msg.dir);
        }
        break;
      }
      case 'chat': {
        if (msg.playerId !== this.myPlayerId) {
          this.handlers.onRemoteChat({
            id: msg.id,
            playerId: msg.playerId,
            authorName: msg.authorName,
            text: msg.text,
            createdAt: msg.createdAt,
          });
        }
        break;
      }
      case 'avatar': {
        if (msg.playerId !== this.myPlayerId) {
          const peer = this.localPeers.get(msg.playerId);
          if (peer) {
            peer.avatar = { ...(peer.avatar ?? DEFAULT_AVATAR), ...msg.avatar };
          }
          this.handlers.onRemoteAvatar(msg.playerId, msg.avatar);
        }
        break;
      }
      case 'replay': {
        if (msg.playerId !== this.myPlayerId) {
          this.handlers.onRemoteReplay(msg.mode);
        }
        break;
      }
    }
  }

  private recomputeLocalRoster(): void {
    const sorted = Array.from(this.localPeers.values()).sort((a, b) => {
      // A new window (including a returning P1) must first join the incumbent's live show.
      if (!!a.liveHost !== !!b.liveHost) return a.liveHost ? -1 : 1;
      if (a.slotRank !== b.slotRank) return a.slotRank - b.slotRank;
      if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt;
      return a.playerId.localeCompare(b.playerId);
    });

    const hostPeer = sorted[0];
    const hostId = hostPeer ? hostPeer.playerId : this.myPlayerId;
    this.localHostId = hostId;
    const nextIsHost = hostId === this.myPlayerId;
    const hostChanged = nextIsHost !== this.isHostValue;
    this.isHostValue = nextIsHost;

    const participants: BridgeParticipant[] = sorted.slice(0, 4).map((p) => ({
      playerId: p.playerId,
      name: p.name,
      isBot: false,
      avatar: p.avatar,
      joinedAt: p.joinedAt,
    }));

    this.handlers.onParticipantsChange(participants, hostId, this.myPlayerId);
    if (hostChanged) {
      this.handlers.onHostChange(this.isHostValue);
    }
  }

  public async joinRoom(rawCode: string): Promise<void> {
    if (this.isPreview || this.destroyed) return;
    const clean = rawCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 8);
    if (!clean) return;

    if (this.client) {
      try {
        await this.connectOnlineRoom(clean);
        return;
      } catch {
        // Fallback to local sync for that room code
      }
    }
    this.setupLocalMultiplayer(clean);
  }

  public broadcastShowState(packet: SyncedShowPacket): void {
    if (this.isPreview || !this.isHostValue || this.destroyed) return;
    this.currentShow = packet;
    if (this.isOnline && this.room) {
      try {
        this.room.setRoomState({ show: packet });
      } catch {
        // Ignore transient WS state errors
      }
    } else if (this.localPeers.size > 1) {
      const mine = this.localPeers.get(this.myPlayerId);
      if (mine) mine.liveHost = packet.phase !== 'lobby';
      this.postLocal({ type: 'state', hostId: this.myPlayerId, packet });
    }
  }

  private receiveShowState(packet: SyncedShowPacket): void {
    this.currentShow = packet;
    this.handlers.onRemoteState(packet);
  }

  private receiveHold(playerId: string, payload: HoldMessage): void {
    if (!this.isHostValue || playerId === this.myPlayerId || !payload) return;
    const { dir, matchId, actId } = payload;
    if (dir !== -1 && dir !== 0 && dir !== 1) return;
    // Reject delayed presses/releases belonging to the previous camera or replay.
    if (matchId !== undefined && matchId !== this.currentShow?.matchId) return;
    if (actId !== undefined && actId !== this.currentShow?.activeAct) return;
    this.handlers.onRemoteHold?.(playerId, dir);
  }

  public sendHold(dir: HoldDir): void {
    if (this.isPreview || this.destroyed || dir === this.lastSentHold) return;
    const payload: HoldMessage = { dir, matchId: this.currentShow?.matchId, actId: this.currentShow?.activeAct };
    if (this.isOnline && this.room) {
      try {
        this.room.emit('hold', payload);
      } catch {
        return;
      }
    } else {
      this.postLocal({ type: 'hold', playerId: this.myPlayerId, ...payload });
    }
    this.lastSentHold = dir;
  }

  public sendStartShow(mode?: GameMode): void {
    if (this.isPreview || this.destroyed) return;
    if (this.isOnline && this.room) {
      try {
        this.room.emit('start_show', { mode });
      } catch {
        // A later click can retry after reconnect.
      }
    } else {
      this.postLocal({ type: 'start_show', playerId: this.myPlayerId, mode });
    }
  }

  public sendReturnToLobby(): void {
    if (this.isPreview || this.destroyed) return;
    if (this.isOnline && this.room) {
      try {
        this.room.emit('return_to_lobby', {});
      } catch {
        // A later click can retry after reconnect.
      }
    } else {
      this.postLocal({ type: 'return_to_lobby', playerId: this.myPlayerId });
    }
  }

  public sendInput(dir: ActionDir): void {
    if (this.isPreview || this.destroyed) return;
    if (this.isOnline && this.room) {
      try {
        this.room.emit('input', { dir, ts: Date.now() });
      } catch {
        // Ignore
      }
    } else {
      this.postLocal({ type: 'input', playerId: this.myPlayerId, dir });
    }
  }

  public sendChat(text: string, authorName: string): void {
    if (this.isPreview || this.destroyed) return;
    const clean = text.trim().slice(0, 48);
    if (!clean) return;
    const id = `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const createdAt = Date.now();

    if (this.isOnline && this.room) {
      try {
        this.room.emit('chat', { id, authorName, text: clean, createdAt });
      } catch {
        // Ignore
      }
      if (this.client) {
        void this.client.chat.send(`room:${this.roomCode}`, clean).catch(() => undefined);
      }
    } else {
      this.postLocal({
        type: 'chat',
        id,
        playerId: this.myPlayerId,
        authorName,
        text: clean,
        createdAt,
      });
    }
  }

  public updateAvatar(patch: Partial<AvatarStyle>): AvatarStyle {
    this.myAvatar = { ...this.myAvatar, ...patch };
    safeSetJson('avatar', this.myAvatar, this.storageNamespace);

    const mine = this.localPeers.get(this.myPlayerId);
    if (mine) {
      mine.avatar = this.myAvatar;
    }

    if (!this.isPreview) {
      if (this.isOnline && this.client) {
        void this.client.avatars
          .patchData(patch as unknown as Record<string, unknown>)
          .catch(() =>
            this.client?.avatars
              .setCustom({ data: this.myAvatar as unknown as Record<string, unknown> })
              .catch(() => undefined)
          );
        try {
          this.room?.setMyState({ avatar: this.myAvatar });
          this.room?.emit('avatar', { avatar: this.myAvatar });
        } catch {
          // Ignore
        }
      } else {
        this.postLocal({ type: 'avatar', playerId: this.myPlayerId, avatar: this.myAvatar });
      }
    }

    return { ...this.myAvatar };
  }

  public sendReplayRequest(mode?: GameMode): void {
    if (this.isPreview || this.destroyed) return;
    if (this.isOnline && this.room) {
      try {
        this.room.emit('replay', { mode });
      } catch {
        // Ignore
      }
    } else {
      this.postLocal({ type: 'replay', playerId: this.myPlayerId, mode });
    }
  }

  public async startLeaderboardRun(): Promise<void> {
    if (this.isPreview || this.destroyed || !this.isOnline || !this.client) return;
    const generation = ++this.runGeneration;
    this.activeRunToken = undefined;
    try {
      const run = await this.client.leaderboards.startRun('global');
      if (generation === this.runGeneration) this.activeRunToken = run.token;
    } catch {
      // Keep the local leaderboard available if a run cannot be started.
    }
  }

  public async submitMatchResult(
    score: number,
    mode: GameMode,
    highlights: Partial<Record<ActId, ActSnapshot>>
  ): Promise<void> {
    if (this.isPreview || this.destroyed) return;
    const cleanScore = Math.max(0, Math.round(score));

    if (cleanScore > this.personalBest) {
      this.personalBest = cleanScore;
      safeSet('personal_best', String(this.personalBest), this.storageNamespace);
      this.handlers.onPersonalBestUpdate(this.personalBest);
    }

    // Always update local fallback leaderboard immediately
    this.upsertLocalLeaderboard(this.myName, cleanScore);

    const compactHighlights = ([1, 2, 3] as ActId[])
      .map((act) => highlights[act])
      .filter((h): h is ActSnapshot => Boolean(h))
      .map((h) => ({
        act: h.act,
        outcome: h.outcome,
        stampText: h.stampText,
        dramaScore: h.dramaScore,
      }));

    if (this.isOnline && this.client) {
      const runToken = this.activeRunToken;
      this.activeRunToken = undefined;
      this.runGeneration++;
      try {
        if (cleanScore > 0) {
          await this.client.leaderboards.submit('global', cleanScore, {
            runToken,
            metadata: { mode, roomCode: this.roomCode },
          });
        }
      } catch {
        // Ignore transient anti-cheat/network error
      }

      void this.refreshLeaderboard();

      try {
        const nextSave: ProgressSave = {
          personalBest: this.personalBest,
          avatar: this.myAvatar,
          lastHighlights: compactHighlights,
        };
        const res = await this.client.storage.set<ProgressSave>('progress', nextSave, {
          expectedVersion: this.cloudSaveVersion,
        });
        this.cloudSaveVersion = res.version;
      } catch {
        // Retry without expectedVersion on version conflict
        try {
          const res = await this.client.storage.set<ProgressSave>('progress', {
            personalBest: this.personalBest,
            avatar: this.myAvatar,
            lastHighlights: compactHighlights,
          });
          this.cloudSaveVersion = res.version;
        } catch {
          // Ignore cloud save failure
        }
      }
    }
  }

  private async hydrateCloudProgress(): Promise<void> {
    if (!this.client || this.destroyed) return;
    try {
      const save = await this.client.storage.get<ProgressSave>('progress');
      if (this.destroyed || !save) return;
      this.cloudSaveVersion = save.version;
      const cloudBest = Number(save.data?.personalBest ?? 0);
      if (Number.isFinite(cloudBest) && cloudBest > this.personalBest) {
        this.personalBest = cloudBest;
        safeSet('personal_best', String(this.personalBest), this.storageNamespace);
        this.handlers.onPersonalBestUpdate(this.personalBest);
      }
    } catch {
      // Ignore missing save slot
    }
  }

  public async refreshLeaderboard(): Promise<void> {
    if (!this.client || !this.isOnline || this.destroyed) {
      this.handlers.onLeaderboardUpdate(this.formatLeaderboard(this.localLeaderboard));
      return;
    }
    try {
      const top = await this.client.leaderboards.getTop('global', { scope: 'all', limit: 10 });
      if (this.destroyed) return;
      if (top && Array.isArray(top.entries) && top.entries.length > 0) {
        const rows: LeaderboardRow[] = top.entries.map((entry, idx) => ({
          rank: entry.rank || idx + 1,
          name: entry.displayName || t('嘉宾', 'Guest'),
          score: entry.score,
          isMe: Boolean(entry.isCurrentPlayer || entry.playerId === this.myPlayerId),
        }));
        this.handlers.onLeaderboardUpdate(rows);
        return;
      }
    } catch {
      // Fallback to local board
    }
    this.handlers.onLeaderboardUpdate(this.formatLeaderboard(this.localLeaderboard));
  }

  private upsertLocalLeaderboard(name: string, score: number): void {
    const filtered = this.localLeaderboard.filter((r) => !(r.isMe && r.name === name && r.score <= score));
    const alreadyBetter = this.localLeaderboard.some((r) => r.isMe && r.name === name && r.score >= score);
    if (!alreadyBetter && score > 0) {
      filtered.push({ rank: 0, name, score, isMe: true });
    }
    filtered.sort((a, b) => b.score - a.score);
    this.localLeaderboard = filtered.slice(0, 10).map((row, idx) => ({
      ...row,
      rank: idx + 1,
    }));
    safeSetJson('local_leaderboard', this.localLeaderboard, undefined);
    this.handlers.onLeaderboardUpdate(this.formatLeaderboard(this.localLeaderboard));
  }

  private formatLeaderboard(rows: LeaderboardRow[]): LeaderboardRow[] {
    return rows.slice(0, 10).map((r, i) => ({
      ...r,
      name: leaderboardName(r.name),
      rank: i + 1,
    }));
  }

  public buildInviteUrl(slotOverride?: string): string {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('room', this.roomCode);
      url.searchParams.delete('iuiu_preview');
      if (slotOverride) {
        url.searchParams.set('slot', slotOverride);
      } else {
        url.searchParams.delete('slot');
      }
      return url.toString();
    } catch {
      return `?room=${this.roomCode}${slotOverride ? `&slot=${slotOverride}` : ''}`;
    }
  }

  public async copyInviteLink(): Promise<string> {
    const inviteUrl = this.buildInviteUrl();
    if (this.isPreview || this.destroyed) return inviteUrl;

    // 1) Hosted channel native invite bridge if available
    try {
      const channelInvite = getHostWindowBridge()?.channel?.invite;
      if (typeof channelInvite === 'function') {
        await channelInvite({ roomCode: this.roomCode });
        return inviteUrl;
      }
    } catch {
      // Continue to clipboard fallbacks
    }

    // 2) Modern clipboard API (may fail in sandboxed opaque-origin iframe)
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(inviteUrl);
        return inviteUrl;
      }
    } catch {
      // Fall through to execCommand fallback
    }

    // 3) Legacy textarea fallback
    try {
      const ta = document.createElement('textarea');
      ta.value = inviteUrl;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {
      // Even if copy fails, room code is always visible in console header
    }

    return inviteUrl;
  }

  public openDualTest(): void {
    if (this.isPreview || this.destroyed) return;
    const nextSlot = this.slot === 'p2' ? 'p3' : 'p2';
    const url = this.buildInviteUrl(nextSlot);
    try {
      window.open(url, '_blank');
    } catch {
      // Ignore popup blocker error
    }
  }

  private cleanupOnlineRoom(): void {
    if (this.sdkAiCleanup) {
      try {
        this.sdkAiCleanup();
      } catch {
        // Ignore
      }
      this.sdkAiCleanup = null;
    }
    for (const fn of this.roomCleanups) {
      try {
        fn();
      } catch {
        // Ignore
      }
    }
    this.roomCleanups = [];
    if (this.room) {
      try {
        this.room.leave();
      } catch {
        // Ignore
      }
      this.room = null;
    }
  }

  private cleanupLocalChannel(): void {
    this.lastSentHold = 0;
    this.currentShow = null;
    this.localHostId = '';
    if (this.localHeartbeatTimer !== null) {
      window.clearInterval(this.localHeartbeatTimer);
      this.localHeartbeatTimer = null;
    }
    if (this.localBeforeUnload) {
      window.removeEventListener('beforeunload', this.localBeforeUnload);
      this.localBeforeUnload = null;
    }
    if (this.localChannel) {
      try {
        this.postLocal({ type: 'bye', playerId: this.myPlayerId });
        this.localChannel.close();
      } catch {
        // Ignore
      }
      this.localChannel = null;
    }
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.debugSyncCleanup) {
      try {
        this.debugSyncCleanup();
      } catch {
        // Ignore
      }
      this.debugSyncCleanup = null;
    }
    this.cleanupOnlineRoom();
    this.cleanupLocalChannel();
  }
}
