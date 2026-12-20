export type ActId = 1 | 2 | 3;

export type ActionDir = -1 | 1;
export type HoldDir = ActionDir | 0;
export type SeatHolds = [HoldDir, HoldDir, HoldDir, HoldDir];

export type SeatId = 0 | 1 | 2 | 3;

export type GameMode = 'medley' | 'act1' | 'act2' | 'act3';

export type ShowPhase = 'lobby' | 'zoom_in' | 'rule_card' | 'playing' | 'switching' | 'result';

export interface RuleCard {
  actId: ActId;
  headline: string;
  subline: string;
  selfTag: string;
  minusVerb: string;
  plusVerb: string;
  isFinalX2: boolean;
  skipReadyMs?: number;
}

export interface AvatarStyle {
  colorIndex: number;
  hatId: 'grad' | 'crown' | 'party' | 'headband';
  glassesId: 'none' | 'round' | 'shades' | 'spiral';
  badgeId: 'star' | 'heart' | 'diamond' | 'club';
}

export interface SeatMeta {
  seatId: SeatId;
  playerId: string;
  name: string;
  isBot: boolean;
  botPersona?: 'greedy' | 'honest' | 'copycat';
  color: string;
  accent: string;
  symbol: string;
  avatar: AvatarStyle;
  score: number;
  actScores: [number, number, number];
  stats: {
    bigCount: number;
    rescueCount: number;
    failCount: number;
    perfectCount: number;
  };
}

export interface ActSnapshot {
  act: ActId;
  roundIndex: number;
  outcome: 'perfect' | 'safe' | 'fail';
  dramaScore: number;
  stampText: string;
  caption: string;
  stateCopy: Record<string, unknown>;
  seatsCopy: SeatMeta[];
}

export type SfxType =
  | 'puff'
  | 'deflate'
  | 'creak'
  | 'warn'
  | 'shutter'
  | 'squish'
  | 'perfect'
  | 'blow'
  | 'wig'
  | 'tilt'
  | 'eject'
  | 'go'
  | 'static'
  | 'button'
  | 'fanfare'
  | 'chat';

export interface SfxEvent {
  type: SfxType;
  intensity?: number;
}

export interface AssetBundle {
  get(key: string): HTMLImageElement | null;
  getTintedPuffer(colorHex: string): HTMLCanvasElement | null;
  loadedCount: number;
  totalCount: number;
  ready: boolean;
}

export interface ActHudInfo {
  suggestedDir?: ActionDir | 0;
  guideHint?: string;
  meterRatio: number;
  meterLabel: string;
  danger: boolean;
  rescueOnly: boolean;
  countdownText: string;
  statusText: string;
}

export interface ActContext {
  act: ActId;
  isSingleActMode: boolean;
  totalDurationMs: number;
  elapsedMs: number;
  seats: SeatMeta[];
  mySeatId: SeatId;
  isHost: boolean;
  isPreview: boolean;
  emitSfx: (e: SfxEvent) => void;
  recordSnapshot: (snap: ActSnapshot) => void;
  addScore: (
    seatId: SeatId,
    delta: number,
    statKey?: 'bigCount' | 'rescueCount' | 'failCount' | 'perfectCount'
  ) => void;
}

export interface ActModule<TState = any> {
  id: ActId;
  camLabel: string;
  titleZh: string;
  titleEn: string;
  verbCardZh: string;
  verbCardEn: string;
  minusLabel: string;
  plusLabel: string;
  quickChats: [string, string, string, string];
  createInitialState(seed: number, isSingleActMode: boolean): TState;
  applyInput(state: TState, seatId: SeatId, dir: ActionDir, nowMs: number): boolean;
  /** Store the direction until changed or released (0). Integrate it in tickHost using dtMs. */
  setHold?(state: TState, seatId: number, dir: HoldDir, nowMs: number): void;
  tickHost(state: TState, dtMs: number, ctx: ActContext): void;
  botDecide(state: TState, seat: SeatMeta, dtMs: number, nowMs: number): ActionDir | 0;
  getHudInfo(state: TState): ActHudInfo;
  render(
    ctx2d: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: TState,
    seats: SeatMeta[],
    mySeatId: SeatId,
    dtMs: number,
    elapsedMs: number,
    assets: AssetBundle,
    quality: 'main' | 'mini'
  ): void;
  renderSnapshot(
    ctx2d: CanvasRenderingContext2D,
    w: number,
    h: number,
    snap: ActSnapshot,
    assets: AssetBundle
  ): void;
}

export interface ChatDanmaku {
  id: string;
  seatId: SeatId;
  authorName: string;
  color: string;
  text: string;
  createdAt: number;
}

export interface LeaderboardRow {
  rank: number;
  name: string;
  score: number;
  isMe?: boolean;
}

export interface ShowSnapshot {
  matchId: string;
  mode: GameMode;
  phase: ShowPhase;
  phaseElapsedMs: number;
  /** Zero for the open-ended lobby and result phases. */
  phaseDurationMs: number;
  ruleCard: RuleCard | null;
  showRemainingSec: number;
  /** During switching this is the incoming camera. The previous camera has a frozen highlight. */
  activeAct: ActId;
  matchElapsedMs: number;
  matchDurationMs: number;
  actElapsedMs: number;
  actDurationMs: number;
  switchProgress: number;
  seats: SeatMeta[];
  mySeatId: SeatId;
  actStates: Record<ActId, any>;
  highlights: Partial<Record<ActId, ActSnapshot>>;
  roomCode: string;
  isOnline: boolean;
  isHost: boolean;
  isPreview: boolean;
  danmaku: ChatDanmaku[];
  leaderboard: LeaderboardRow[];
  personalBest: number;
  muted: boolean;
}

export interface ShellCallbacks {
  onInput(dir: ActionDir): void;
  onHoldChange?: (dir: HoldDir) => void;
  onStartShow?: (mode?: GameMode) => void;
  onSkipRuleCard?: () => void;
  onReturnToLobby?: () => void;
  onOpenLeaderboard?: () => void;
  onQuickChat(text: string): void;
  onReplay(mode?: GameMode): void;
  onToggleMute(): void;
  onUpdateAvatar(patch: Partial<AvatarStyle>): void;
  onCopyInvite(): Promise<string>;
  onOpenDualTest(): void;
  onJoinRoom(code: string): Promise<void>;
}
