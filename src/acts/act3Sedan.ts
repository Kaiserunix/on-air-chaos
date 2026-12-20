import type {
  ActContext,
  ActHudInfo,
  ActModule,
  ActSnapshot,
  ActionDir,
  AssetBundle,
  HoldDir,
  SeatHolds,
  SeatId,
  SeatMeta,
} from '../engine/types';
import { getLang, t } from '../engine/i18n';
import { drawBackdropVeil, drawPlayerLocator, playerLocator } from './act1Puffer';

// ---------------------------------------------------------------------------
// Types & Constants (100% JSON-serializable state for 15Hz room sync & replay)
// ---------------------------------------------------------------------------

export type RoadEventKind = 'banana' | 'sneeze' | 'gold_ingot' | 'crosswind';

export interface BearerSeatState {
  /** Clock-domain timestamp from applyInput(nowMs) for 160ms cooldown */
  lastInputNowMs: number;
  /** Direction of most recent press (-1 left, 1 right, 0 none) */
  lastDir: -1 | 0 | 1;
  /** Elapsed ms since most recent press (ticked in host physics domain) */
  lastDirAgeMs: number;
  /** Visual strain burst timer (ms) when this bearer yanks the sedan */
  strainMs: number;
  /** A bot can release a short correction between two AI decisions. */
  nudgeMs: number;
  /** Clutch save cooldown per seat (ms) */
  clutchCooldownMs: number;
  /** True during eject crash animation if this bearer pushed into the eject */
  guilty: boolean;
  /** Cumulative presses in this act (for visual polish / stats) */
  pressCount: number;
}

export interface RoyalBonusState {
  active: boolean;
  /** Target offset along sedan cushion (-0.55 or +0.55) */
  offset: number;
  /** Remaining lifetime in ms */
  remainingMs: number;
  /** Visual spawn age in ms */
  ageMs: number;
}

export interface RoadEventState {
  kind: RoadEventKind;
  dir: ActionDir;
  labelZh: string;
  labelEn: string;
  /** Countdown before impact hits (ms); >0 means telegraphing */
  telegraphMs: number;
  /** Total telegraph duration for animation interpolation */
  telegraphTotalMs: number;
  /** Elapsed time of the slip, blast, drop or gust after impact. */
  impactAgeMs: number;
}

export interface PendingInputRecord {
  seatId: SeatId;
  dir: ActionDir;
  wasClutch: boolean;
}

type CalloutKind = 'clutch' | 'gold' | 'eject' | 'steady';
type BannerKind = 'start' | 'back' | 'eject';

export interface FloatingCallout {
  id: number;
  kind: CalloutKind;
  streak?: number;
  text: string;
  subtext?: string;
  color: string;
  /** Logical stage coordinates (800x500 space) */
  x: number;
  y: number;
  ageMs: number;
  durationMs: number;
  scale: number;
}

export interface Act3State {
  seed: number;
  rngState: number;
  isSingleActMode: boolean;
  elapsedMs: number;

  // Core 1D Collective Over-Correction Physics
  tiltAngle: number; // radians, clamped [-0.72, +0.72], danger > 0.34
  tiltVel: number; // rad/s
  emperorOffset: number; // -1..+1 along sedan cushion; |offset| >= 1.0 => ROYAL EJECT
  emperorVel: number; // units/s

  // Visual motion & drama feedback
  roadScroll: number; // px scrolled along palace road
  runCycle: number; // continuous leg/bob phase (radians)
  shimmerMs: number; // golden balanced survival shimmer
  shakeMs: number; // camera impact shake timer
  flashMs: number; // crash flash timer
  plopBounceMs: number; // comical post-parachute landing squash timer
  bannerKind: BannerKind;
  bannerText: string;
  bannerSubtext: string;
  bannerColor: string;
  bannerMs: number;

  // Royal Eject & Recovery Loop (1.35s slapstick cycle)
  ejectTimerMs: number; // >0 while ejecting & parachuting back
  ejectDurationMs: number; // 1350ms
  ejectDir: ActionDir;
  ejectCount: number;
  /** Explicit override used in frozen snapshots for peak ejection framing */
  snapshotEjectProgress?: number;
  /** Stamp displayed on eject or perfect snapshot */
  stampText: string;
  stampSubtext: string;
  stampOutcome: 'fail' | 'perfect' | 'safe';

  // Survival ticks & streaks
  survivalAccumMs: number;
  cleanStreakSec: number;
  maxCleanStreakSec: number;
  coinsGrabbed: number;
  rescuesTotal: number;
  recordedPerfectSnap: boolean;
  warnCooldownMs: number;

  // Absolute show clock, independent of crashes and individual prop lifetimes.
  nextEventMs: number;
  eventIndex: number;
  activeEvent: RoadEventState | null;
  bonus: RoyalBonusState;

  // Per-seat states (4 seats)
  seats: [BearerSeatState, BearerSeatState, BearerSeatState, BearerSeatState];
  holds: SeatHolds;
  lastHumanDir: -1 | 0 | 1;
  lastHumanAgeMs: number;

  // Small host-drained queue for inputs (since applyInput has no ctx)
  pendingInputs: PendingInputRecord[];
  calloutSeq: number;
  callouts: FloatingCallout[];
}

// Physics & rule constants
const INPUT_COOLDOWN_MS = 160;
const MAX_TILT_ANGLE = 0.72;
const DANGER_TILT_ANGLE = 0.34;
const EJECT_DURATION_MS = 1350;
const GUILT_WINDOW_MS = 900;
const ACTIVE_PARTICIPANT_WINDOW_MS = 4500;
const BONUS_CREDIT_WINDOW_MS = 2300;
const CLUTCH_COOLDOWN_MS = 2200;
const EVENT_INTERVAL_MS = 4000;
const TELEGRAPH_MS = 1000;
const GUST_MS = 2500;
const GOLD_MS = 2650;
const SLIP_MS = 720;
const BLAST_MS = 640;

// Base rewards. The Medley finale doubles these once, including the displayed bait value.
// A clean 20s earns 240 + 20 in milestones, with one +60 pickup in Medley.
const REWARDS = { balance: 6, streak: 5, clutch: 10, gold: 30 } as const;

function reward(state: Act3State, kind: keyof typeof REWARDS): number {
  return REWARDS[kind] * (state.isSingleActMode ? 1 : 2);
}

// Logical canvas coordinates (all layouts scale cleanly from 800x500)
const STAGE_W = 800;
const STAGE_H = 500;
const PIVOT_X = 400;
const PIVOT_Y = 300;
const topSafeY = 46;
const ROAD_Y = 436;
const SLIDE_HALF_W = 112;

const DEFAULT_SEAT_COLORS = ['#FACC15', '#F43F5E', '#06B6D4', '#34D399'] as const;
const DEFAULT_SEAT_ACCENTS = ['#FEF08A', '#FECDD3', '#CFFAFE', '#D1FAE5'] as const;
const DEFAULT_SEAT_SYMBOLS = ['★', '♥', '◆', '♣'] as const;
const DEFAULT_SEAT_NAMES = ['P1', 'P2', 'P3', 'P4'] as const;

// Fixed lateral lanes keep all four faces apart as the flexible poles swing.
interface BearerSlotLayout {
  seatId: SeatId;
  poleX: number;
  layer: 'back' | 'front';
  phaseOffset: number;
  footYOffset: number;
}

const BEARER_SLOTS: readonly BearerSlotLayout[] = [
  { seatId: 0, poleX: -312, layer: 'back', phaseOffset: 0, footYOffset: -10 },
  { seatId: 2, poleX: 180, layer: 'back', phaseOffset: 2.1, footYOffset: -10 },
  { seatId: 1, poleX: -180, layer: 'front', phaseOffset: Math.PI, footYOffset: 6 },
  { seatId: 3, poleX: 312, layer: 'front', phaseOffset: 5.2, footYOffset: 6 },
];

// ---------------------------------------------------------------------------
// Ephemeral Local Client FX & Bot Think Timers (never serialized over network)
// ---------------------------------------------------------------------------

interface LocalDustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  life: number;
  maxLife: number;
  kind: 'dust' | 'sweat' | 'sparkle' | 'star';
  color: string;
}

const localParticles: LocalDustParticle[] = [];
const lastSeenStrainStamp: [number, number, number, number] = [0, 0, 0, 0];
let lastSeenEjectCount = 0;
let lastSeenCoinsGrabbed = 0;
let dustEmitAccumMs = 0;

// Bot local cadence timers (indexed by seatId 0..3)
const botThinkTimersMs: [number, number, number, number] = [280, 340, 390, 310];
let botLastStateElapsedMs = -1;

// Silky 60fps local smoother for non-host multiplayer peers receiving 15Hz host snapshots
const peerSmooth = {
  initialized: false,
  lastStateElapsedMs: -1,
  tiltAngle: 0,
  emperorOffset: 0,
  roadScroll: 0,
  runCycle: 0,
};

// ---------------------------------------------------------------------------
// Pure Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function nextRand(state: Act3State): number {
  // Park-Miller / LCG deterministic PRNG
  let x = (state.rngState | 0) || 1337;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.rngState = x | 0;
  return ((x >>> 0) % 100000) / 100000;
}

function makeSeatState(): BearerSeatState {
  return {
    lastInputNowMs: -10000,
    lastDir: 0,
    lastDirAgeMs: 99999,
    strainMs: 0,
    nudgeMs: 0,
    clutchCooldownMs: 0,
    guilty: false,
    pressCount: 0,
  };
}

function isSpriteReady(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
}

function drawSpriteContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  cx: number,
  cy: number,
  maxW: number,
  maxH: number,
  anchorY = 0.5
): { drawW: number; drawH: number } {
  const aspect = img.naturalWidth / img.naturalHeight;
  let drawW = maxW;
  let drawH = drawW / aspect;
  if (drawH > maxH) {
    drawH = maxH;
    drawW = drawH * aspect;
  }
  ctx.drawImage(img, cx - drawW * 0.5, cy - drawH * anchorY, drawW, drawH);
  return { drawW, drawH };
}

function calloutLabel(kind: CalloutKind, streak = 0): string {
  switch (kind) {
    case 'clutch': return t('护驾有功!', 'CLUTCH SAVE!');
    case 'gold': return t('抢到元宝!', 'GOLD GRAB!');
    case 'eject': return t('护驾失败!', 'ROYAL EJECT!');
    case 'steady': return streak >= 3 ? `${t('稳住', 'STEADY')} ×${streak}!` : t('稳住龙轿!', 'STEADY!');
  }
}

function bannerLabel(kind: BannerKind, single: boolean): string {
  if (kind === 'back') return t('皇上回轿！继续赶路!', 'BACK ON BOARD!');
  if (kind === 'eject') return t('护驾失败! ROYAL EJECT!', 'ROYAL EJECT!');
  return single ? t('起轿！稳住皇上!', 'KEEP HIM STEADY!') : t('×2 最终幕！稳住皇上!', '×2 KEEP HIM STEADY!');
}

function ejectCaption(dir: ActionDir, names: string[]): string {
  const side = dir > 0 ? t('右', 'right') : t('左', 'left');
  return names.length
    ? names.slice(0, 2).join(' & ') + t(`往${side}猛抬轿，皇上直接起飞！`, ` tipped ${side}! He flew!`)
    : t(`龙轿猛烈向${side}翻车，皇上御驾升空！`, `Tipped ${side}! His Majesty flew!`);
}

function streakCaption(sec: number): string {
  return t(`连续稳住 ${sec} 秒！皇上龙颜大悦！`, `${sec}s steady! His Majesty cheers!`);
}

function pushCallout(
  state: Act3State,
  kind: CalloutKind,
  subtext: string | undefined,
  color: string,
  x: number,
  y: number,
  scale = 1.0,
  durationMs = 1050
): void {
  state.calloutSeq += 1;
  state.callouts.push({
    id: state.calloutSeq,
    kind,
    streak: kind === 'steady' ? state.cleanStreakSec : undefined,
    text: calloutLabel(kind, state.cleanStreakSec),
    subtext,
    color,
    x,
    y,
    ageMs: 0,
    durationMs,
    scale,
  });
  if (state.callouts.length > 6) {
    state.callouts.shift();
  }
}

function setBanner(
  state: Act3State,
  kind: BannerKind,
  subtext: string,
  color: string,
  durationMs: number
): void {
  state.bannerKind = kind;
  state.bannerText = bannerLabel(kind, state.isSingleActMode);
  state.bannerSubtext = subtext;
  state.bannerColor = color;
  state.bannerMs = durationMs;
}

function getSeatSafe(seats: SeatMeta[] | undefined, seatId: SeatId): SeatMeta {
  const found = seats?.find((s) => s.seatId === seatId) ?? seats?.[seatId];
  if (found) return found;
  return {
    seatId,
    playerId: `seat-${seatId}`,
    name: DEFAULT_SEAT_NAMES[seatId],
    isBot: seatId !== 0,
    color: DEFAULT_SEAT_COLORS[seatId],
    accent: DEFAULT_SEAT_ACCENTS[seatId],
    symbol: DEFAULT_SEAT_SYMBOLS[seatId],
    avatar: {
      colorIndex: seatId,
      hatId: 'headband',
      glassesId: 'none',
      badgeId: (['star', 'heart', 'diamond', 'club'] as const)[seatId],
    },
    score: 0,
    actScores: [0, 0, 0],
    stats: { bigCount: 0, rescueCount: 0, failCount: 0, perfectCount: 0 },
  };
}

function cloneSeats(seats: SeatMeta[]): SeatMeta[] {
  return seats.map((s) => ({
    ...s,
    actScores: [s.actScores[0], s.actScores[1], s.actScores[2]],
    avatar: { ...s.avatar },
    stats: { ...s.stats },
  }));
}

function cloneStateForSnapshot(
  state: Act3State,
  overrides: Partial<Act3State>
): Record<string, unknown> {
  const copy: Act3State = {
    ...state,
    activeEvent: state.activeEvent ? { ...state.activeEvent } : null,
    holds: [...state.holds],
    bonus: { ...state.bonus },
    seats: [
      { ...state.seats[0] },
      { ...state.seats[1] },
      { ...state.seats[2] },
      { ...state.seats[3] },
    ],
    pendingInputs: [],
    callouts: state.callouts.map((c) => ({ ...c })),
    ...overrides,
  };
  return copy as unknown as Record<string, unknown>;
}

const ROAD_EVENTS: readonly RoadEventKind[] = ['banana', 'sneeze', 'gold_ingot', 'crosswind'];

function createRoadEvent(state: Act3State): RoadEventState {
  const kind = ROAD_EVENTS[state.eventIndex++ % ROAD_EVENTS.length];
  const dir: ActionDir = Math.abs(state.emperorOffset) > 0.35
    ? (state.emperorOffset > 0 ? -1 : 1) : (nextRand(state) < 0.5 ? -1 : 1);
  const labels: Record<RoadEventKind, [string, string]> = {
    banana: ['🍌 前方巨型香蕉皮!', '🍌 GIANT BANANA PEEL!'],
    sneeze: ['🤧 皇上惊天大喷嚏!', '🤧 ROYAL MEGA SNEEZE!'],
    gold_ingot: [`💰 天降大金元宝 +${reward(state, 'gold')}!`, `💰 ROYAL GOLD +${reward(state, 'gold')}!`],
    crosswind: ['🌪️ 强横风来袭!', '🌪️ HEAVY CROSSWIND!'],
  };
  const [labelZh, labelEn] = labels[kind];
  return { kind, dir, labelZh, labelEn, telegraphMs: TELEGRAPH_MS, telegraphTotalMs: TELEGRAPH_MS, impactAgeMs: 0 };
}

function hitRoadEvent(state: Act3State, ev: RoadEventState, ctx: ActContext): void {
  state.shakeMs = Math.max(state.shakeMs, ev.kind === 'sneeze' ? 510 : ev.kind === 'banana' ? 410 : 260);
  switch (ev.kind) {
    case 'banana':
      state.tiltVel = clamp(state.tiltVel + ev.dir * 1.36, -3.4, 3.4);
      state.tiltAngle = clamp(state.tiltAngle + ev.dir * 0.065, -MAX_TILT_ANGLE, MAX_TILT_ANGLE);
      ctx.emitSfx({ type: 'tilt', intensity: 1 });
      ctx.emitSfx({ type: 'wig', intensity: 0.95 });
      break;
    case 'sneeze':
      state.emperorVel = clamp(state.emperorVel + ev.dir * 0.91, -3, 3);
      state.tiltVel = clamp(state.tiltVel + ev.dir * 1.05, -3.4, 3.4);
      ctx.emitSfx({ type: 'wig', intensity: 1 });
      ctx.emitSfx({ type: 'puff', intensity: 1 });
      ctx.emitSfx({ type: 'blow', intensity: 1 });
      break;
    case 'gold_ingot':
      state.bonus = { active: true, offset: ev.dir * 0.55, remainingMs: GOLD_MS, ageMs: 0 };
      ctx.emitSfx({ type: 'go', intensity: 0.95 });
      break;
    case 'crosswind':
      ctx.emitSfx({ type: 'blow', intensity: 1 });
      ctx.emitSfx({ type: 'creak', intensity: 0.9 });
      break;
  }
}

// Schedule by start time, not time since the previous animation ended. Keep
// the warning running through a crash, but land the impact on an occupied seat.
function tickRoadEvents(state: Act3State, dtMs: number, ctx: ActContext): number {
  if (ctx.isPreview) return 0;
  if (state.elapsedMs >= state.nextEventMs && (state.isSingleActMode || state.eventIndex < ROAD_EVENTS.length)) {
    dtMs = state.elapsedMs - state.nextEventMs;
    state.nextEventMs += EVENT_INTERVAL_MS;
    state.activeEvent = createRoadEvent(state);
    state.shakeMs = Math.max(state.shakeMs, 175);
    ctx.emitSfx({ type: 'warn', intensity: 1 });
  }
  const ev = state.activeEvent;
  if (!ev) return 0;
  if (ev.telegraphMs > 0) {
    const left = ev.telegraphMs - dtMs;
    if (left > 0 || state.ejectTimerMs > 0) {
      ev.telegraphMs = Math.max(1, left);
      return 0;
    }
    ev.telegraphMs = 0;
    hitRoadEvent(state, ev, ctx);
    dtMs = -left;
  }
  const prev = ev.impactAgeMs;
  ev.impactAgeMs += dtMs;
  switch (ev.kind) {
    case 'crosswind': {
      if (Math.floor(prev / 480) !== Math.floor(ev.impactAgeMs / 480)) {
        state.shakeMs = Math.max(state.shakeMs, 145);
        ctx.emitSfx({ type: 'blow', intensity: 0.83 });
      }
      if (ev.impactAgeMs >= GUST_MS) state.activeEvent = null;
      return ev.dir * (1.5 + 0.26 * Math.sin(ev.impactAgeMs * 0.013));
    }
    case 'gold_ingot':
      state.bonus.ageMs = ev.impactAgeMs;
      state.bonus.remainingMs = Math.max(0, GOLD_MS - ev.impactAgeMs);
      if (!state.bonus.active || !state.bonus.remainingMs) {
        state.bonus.active = false;
        state.activeEvent = null;
      }
      break;
    case 'banana':
    case 'sneeze':
      if (ev.impactAgeMs >= (ev.kind === 'banana' ? SLIP_MS : BLAST_MS)) state.activeEvent = null;
      break;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Local Visual FX Spawners
// ---------------------------------------------------------------------------

function spawnLocalBurst(
  x: number,
  y: number,
  count: number,
  kind: LocalDustParticle['kind'],
  color: string,
  dirBiasX = 0
): void {
  for (let i = 0; i < count; i++) {
    if (localParticles.length >= 64) {
      localParticles.shift();
    }
    const angle =
      kind === 'dust'
        ? Math.PI + (Math.random() - 0.5) * 1.1
        : Math.random() * Math.PI * 2;
    const speed =
      kind === 'dust'
        ? 55 + Math.random() * 90
        : kind === 'sweat'
          ? 70 + Math.random() * 110
          : 90 + Math.random() * 150;
    localParticles.push({
      x: x + (Math.random() - 0.5) * 16,
      y: y + (Math.random() - 0.5) * 12,
      vx: Math.cos(angle) * speed + dirBiasX * 70,
      vy: Math.sin(angle) * speed - (kind === 'sweat' ? 85 : kind === 'dust' ? 35 : 40),
      r: kind === 'dust' ? 7 + Math.random() * 9 : kind === 'sweat' ? 4 + Math.random() * 3 : 6 + Math.random() * 5,
      life: 0,
      maxLife: kind === 'dust' ? 420 + Math.random() * 240 : 480 + Math.random() * 220,
      kind,
      color,
    });
  }
}

function updateLocalParticles(
  dtMs: number,
  state: Act3State,
  seats: SeatMeta[],
  isMain: boolean
): void {
  if (!isMain) return;
  const dt = clamp(dtMs, 0, 50) / 1000;

  // Detect fresh bearer strains from synced state to fire comic sweat drops
  for (let i = 0; i < 4; i++) {
    const s = state.seats[i];
    const seatMeta = getSeatSafe(seats, i as SeatId);
    if (s.pressCount !== lastSeenStrainStamp[i]) {
      if (s.pressCount > lastSeenStrainStamp[i]) {
        const slot = BEARER_SLOTS.find((b) => b.seatId === i)!;
        const bx = PIVOT_X + slot.poleX;
        const by = ROAD_Y - 102 + slot.footYOffset;
        spawnLocalBurst(bx, by - 22, 5, 'sweat', '#7DD3FC', s.lastDir);
        spawnLocalBurst(bx, by - 12, 3, 'sparkle', seatMeta.color, s.lastDir);
      }
      lastSeenStrainStamp[i] = s.pressCount;
    }
  }

  // Detect fresh eject burst
  if (state.ejectCount !== lastSeenEjectCount) {
    if (state.ejectCount > lastSeenEjectCount) {
      spawnLocalBurst(
        PIVOT_X + state.ejectDir * 95,
        PIVOT_Y - 30,
        14,
        'star',
        '#FDE047',
        state.ejectDir * 1.4
      );
      spawnLocalBurst(PIVOT_X, ROAD_Y - 12, 10, 'dust', '#FFF3D1', -state.ejectDir);
    }
    lastSeenEjectCount = state.ejectCount;
  }

  // Detect gold coin grab burst
  if (state.coinsGrabbed !== lastSeenCoinsGrabbed) {
    if (state.coinsGrabbed > lastSeenCoinsGrabbed) {
      spawnLocalBurst(
        PIVOT_X + state.emperorOffset * SLIDE_HALF_W,
        PIVOT_Y - 58,
        12,
        'star',
        '#FACC15',
        0
      );
    }
    lastSeenCoinsGrabbed = state.coinsGrabbed;
  }

  // Continuous running dust puffs beneath the 4 frantic bearers
  if (state.ejectTimerMs <= 0) {
    dustEmitAccumMs += dtMs;
    const emitInterval = Math.abs(state.tiltAngle) > DANGER_TILT_ANGLE ? 70 : 120;
    if (dustEmitAccumMs >= emitInterval) {
      dustEmitAccumMs = 0;
      const slot = BEARER_SLOTS[Math.floor(Math.random() * BEARER_SLOTS.length)];
      const bx = PIVOT_X + slot.poleX;
      spawnLocalBurst(bx - 12, ROAD_Y + slot.footYOffset, 1, 'dust', '#FDECC8', -1.2);
    }
  }

  // Step particles
  for (let i = localParticles.length - 1; i >= 0; i--) {
    const p = localParticles[i];
    p.life += dtMs;
    if (p.life >= p.maxLife) {
      localParticles.splice(i, 1);
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.kind === 'sweat') {
      p.vy += 380 * dt;
    } else if (p.kind === 'dust') {
      p.vx *= 0.94;
      p.r += 10 * dt;
    } else {
      p.vy += 120 * dt;
    }
  }
}

// ---------------------------------------------------------------------------
// Drawing Helpers — 90s Rubber-Hose Cel Animation (Thick #141414 Ink!)
// ---------------------------------------------------------------------------

function drawOutlinedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string,
  fill: string,
  stroke = '#141414',
  lineWidth = 5,
  align: CanvasTextAlign = 'center',
  maxWidth?: number
): void {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = stroke;
  ctx.strokeText(text, x, y, maxWidth);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y, maxWidth);
  ctx.restore();
}

function drawStarShape(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points: number,
  fill: string,
  stroke = '#141414',
  lineWidth = 2.5
): void {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / points - Math.PI / 2;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (lineWidth > 0) {
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  ctx.restore();
}

function drawLightningBolt(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  rot: number
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.moveTo(-4, -18);
  ctx.lineTo(10, -2);
  ctx.lineTo(1, 1);
  ctx.lineTo(13, 18);
  ctx.lineTo(-10, 2);
  ctx.lineTo(0, -1);
  ctx.closePath();
  ctx.fillStyle = '#FFE600';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#141414';
  ctx.stroke();
  ctx.restore();
}

function drawScrollingBackground(
  ctx: CanvasRenderingContext2D,
  assets: AssetBundle,
  roadScroll: number,
  isMini: boolean
): void {
  const bgImg = assets.get('act3_bg');
  if (isSpriteReady(bgImg)) {
    // Snap the shared edges in device pixels, including fractional DPR and
    // the cover transform. Two independently antialiased edges leave a hairline.
    const { a, e } = ctx.getTransform();
    const scroll = roadScroll * 0.42;
    const first = Math.floor(scroll / STAGE_W);
    const edge = (i: number) => (Math.round((i * STAGE_W - scroll) * a + e) - e) / a;
    for (let i = first; i <= first + 1; i++) {
      const x = edge(i);
      const tileW = edge(i + 1) - x;
      ctx.save();
      if (Math.abs(i % 2) === 1) {
        ctx.translate(x + tileW, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(bgImg, 0, 0, tileW, STAGE_H);
      } else {
        ctx.drawImage(bgImg, x, 0, tileW, STAGE_H);
      }
      ctx.restore();
    }

    // Subtle bottom edge grounding warmth without hiding act3_bg's painted golden road
    const roadGrad = ctx.createLinearGradient(0, ROAD_Y + 6, 0, STAGE_H);
    roadGrad.addColorStop(0, 'rgba(196, 134, 44, 0)');
    roadGrad.addColorStop(1, 'rgba(130, 74, 22, 0.28)');
    ctx.fillStyle = roadGrad;
    ctx.fillRect(0, ROAD_Y + 6, STAGE_W, STAGE_H - (ROAD_Y + 6));
  } else {
    // Rich 90s cel-painted Ukiyo-e Imperial Courtyard fallback (matches STUDIO CAM 3!)
    const sky = ctx.createLinearGradient(0, 0, 0, ROAD_Y);
    sky.addColorStop(0, '#FDE68A');
    sky.addColorStop(0.55, '#F9C74F');
    sky.addColorStop(1, '#F6AD55');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, STAGE_W, STAGE_H);

    // Subtle rising sun rays
    ctx.save();
    ctx.translate(STAGE_W * 0.52, ROAD_Y - 80);
    ctx.fillStyle = 'rgba(255, 248, 214, 0.25)';
    for (let i = 0; i < 10; i++) {
      const a0 = (i / 10) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 560, a0, a0 + 0.16);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Parallax scrolling ukiyo-e clouds
    const cloudShift = (roadScroll * 0.16) % 920;
    for (let i = 0; i < 4; i++) {
      const cx = ((i * 250 - cloudShift) % 960 + 960) % 960 - 80;
      const cy = 78 + (i % 2) * 44;
      drawUkiyoeCloud(ctx, cx, cy, 0.85 + (i % 2) * 0.2);
    }

    // Distant imperial pagoda & vermilion wall parallax
    const midShift = (roadScroll * 0.38) % 640;
    for (let k = -1; k <= 2; k++) {
      const baseX = k * 640 - midShift;
      drawCourtyardSegment(ctx, baseX, isMini);
    }

    // Golden-tan dusty palace road
    const roadGrad = ctx.createLinearGradient(0, ROAD_Y - 46, 0, STAGE_H);
    roadGrad.addColorStop(0, '#F1C66A');
    roadGrad.addColorStop(0.5, '#DFAB49');
    roadGrad.addColorStop(1, '#C58B32');
    ctx.fillStyle = roadGrad;
    ctx.fillRect(0, ROAD_Y - 46, STAGE_W, STAGE_H - (ROAD_Y - 46));

    // Crisp black ink horizon curb
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, ROAD_Y - 46);
    ctx.lineTo(STAGE_W, ROAD_Y - 46);
    ctx.stroke();
  }

  // Rushing road dashes & stones (synced 1:1 to run speed)
  const dashStep = 110;
  const dashOffset = ((roadScroll * 1.15) % dashStep + dashStep) % dashStep;
  ctx.save();
  ctx.strokeStyle = 'rgba(20, 20, 20, 0.36)';
  ctx.lineCap = 'round';
  for (let x = -dashOffset; x < STAGE_W + dashStep; x += dashStep) {
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(x, ROAD_Y + 26);
    ctx.lineTo(x + 42, ROAD_Y + 26);
    ctx.stroke();

    if (!isMini) {
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(x + 54, ROAD_Y + 50);
      ctx.lineTo(x + 86, ROAD_Y + 50);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawUkiyoeCloud(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = '#FFF6DC';
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(-64, 14);
  ctx.quadraticCurveTo(-76, -4, -50, -6);
  ctx.quadraticCurveTo(-38, -28, -8, -18);
  ctx.quadraticCurveTo(18, -32, 42, -10);
  ctx.quadraticCurveTo(72, -10, 68, 12);
  ctx.quadraticCurveTo(50, 22, -64, 14);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawCourtyardSegment(ctx: CanvasRenderingContext2D, bx: number, isMini: boolean): void {
  const groundY = ROAD_Y - 46;
  ctx.save();
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 3.5;
  ctx.lineJoin = 'round';

  // Cream imperial stone wall
  ctx.fillStyle = '#EBD39D';
  ctx.fillRect(bx + 20, groundY - 86, 260, 86);
  ctx.strokeRect(bx + 20, groundY - 86, 260, 86);

  // Vermilion timber cornice & dark teal roof tiles on wall
  ctx.fillStyle = '#C93A2B';
  ctx.fillRect(bx + 14, groundY - 96, 272, 14);
  ctx.strokeRect(bx + 14, groundY - 96, 272, 14);

  ctx.fillStyle = '#3B596A';
  ctx.beginPath();
  ctx.moveTo(bx + 6, groundY - 94);
  ctx.lineTo(bx + 28, groundY - 114);
  ctx.lineTo(bx + 272, groundY - 114);
  ctx.lineTo(bx + 294, groundY - 94);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Golden pagoda tower in background
  const px = bx + 440;
  ctx.fillStyle = '#D1412B';
  ctx.fillRect(px - 36, groundY - 148, 72, 148);
  ctx.strokeRect(px - 36, groundY - 148, 72, 148);

  // Two upturned pagoda eaves
  for (let tier = 0; tier < 2; tier++) {
    const ty = groundY - 96 - tier * 52;
    const tw = 64 - tier * 10;
    ctx.fillStyle = '#2F4858';
    ctx.beginPath();
    ctx.moveTo(px - tw - 12, ty + 6);
    ctx.quadraticCurveTo(px - tw * 0.4, ty - 4, px - tw * 0.5, ty - 22);
    ctx.lineTo(px + tw * 0.5, ty - 22);
    ctx.quadraticCurveTo(px + tw * 0.4, ty - 4, px + tw + 12, ty + 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Stylized ukiyo-e pine tree on left of segment
  if (!isMini) {
    const tx = bx + 335;
    ctx.fillStyle = '#7C4A27';
    ctx.beginPath();
    ctx.moveTo(tx - 10, groundY);
    ctx.quadraticCurveTo(tx - 18, groundY - 62, tx + 6, groundY - 110);
    ctx.lineTo(tx + 20, groundY - 106);
    ctx.quadraticCurveTo(tx + 2, groundY - 56, tx + 10, groundY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const puffs = [
      { ox: -16, oy: -102, rx: 36, ry: 18 },
      { ox: 26, oy: -124, rx: 42, ry: 20 },
      { ox: -2, oy: -144, rx: 32, ry: 16 },
    ];
    for (const pf of puffs) {
      ctx.fillStyle = '#4B7F3C';
      ctx.beginPath();
      ctx.ellipse(tx + pf.ox, groundY + pf.oy, pf.rx, pf.ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  ctx.restore();
}

function drawComicSpeedLines(
  ctx: CanvasRenderingContext2D,
  intensity: number,
  elapsedMs: number,
  ejecting: boolean
): void {
  if (intensity <= 0.05) return;
  ctx.save();
  const count = ejecting ? 26 : 16;
  const cx = PIVOT_X;
  const cy = PIVOT_Y - 24;
  const pulse = Math.floor(elapsedMs / 55);

  for (let i = 0; i < count; i++) {
    const angle = ((i / count) * Math.PI * 2) + ((pulse * 0.19 + i * 0.7) % 0.14);
    const innerR = (ejecting ? 185 : 245) + ((i * 37 + pulse * 29) % 45);
    const outerR = 560;
    const spread = ejecting ? 0.024 : 0.014;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * innerR, cy + Math.sin(angle) * innerR);
    ctx.lineTo(cx + Math.cos(angle - spread) * outerR, cy + Math.sin(angle - spread) * outerR);
    ctx.lineTo(cx + Math.cos(angle + spread) * outerR, cy + Math.sin(angle + spread) * outerR);
    ctx.closePath();
    ctx.fillStyle =
      ejecting && i % 3 === 0
        ? `rgba(255, 230, 0, ${clamp(intensity * 0.55, 0, 0.55)})`
        : i % 2 === 0
          ? `rgba(255, 252, 235, ${clamp(intensity * 0.42, 0, 0.42)})`
          : `rgba(20, 20, 20, ${clamp(intensity * 0.24, 0, 0.24)})`;
    ctx.fill();
  }
  ctx.restore();
}

// Props use the host's event clock, so a peer joining halfway through a gag
// sees the same landing point, push direction and pickup window.
function drawRoadWarning(ctx: CanvasRenderingContext2D, ev: RoadEventState, time: number): void {
  const blink = Math.floor(time / 145) % 2 === 0;
  const gale = ev.kind === 'crosswind' && !ev.telegraphMs;
  const label = gale ? (ev.dir > 0 ? t('>>> 强横风 >>>', '>>> GALE >>>') : t('<<< 强横风 <<<', '<<< GALE <<<')) : t(ev.labelZh, ev.labelEn);
  ctx.save();
  ctx.translate(224, 32);
  ctx.scale(1, 1 + 0.055 * Math.sin(time * 0.023));
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-214, -24);
  ctx.lineTo(214, -24);
  ctx.lineTo(199, -3);
  ctx.lineTo(215, 24);
  ctx.lineTo(-215, 24);
  ctx.lineTo(-198, 0);
  ctx.closePath();
  ctx.lineWidth = 9;
  ctx.strokeStyle = '#141414';
  ctx.stroke();
  ctx.fillStyle = blink ? '#df0a28' : '#ffe32f';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = blink ? '#ffdf37' : '#ff4024';
  ctx.stroke();
  if (!gale) {
    ctx.save();
    ctx.scale(ev.dir, 1);
    for (const x of [-185, 164]) {
      ctx.beginPath();
      ctx.moveTo(x, -16);
      ctx.lineTo(x + 21, 0);
      ctx.lineTo(x, 16);
      ctx.lineTo(x + 6, 0);
      ctx.closePath();
      ctx.fillStyle = blink ? '#fff78c' : '#e21b22';
      ctx.strokeStyle = '#141414';
      ctx.stroke();
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.font = `1000 ${gale ? 39 : 33}px "Microsoft YaHei", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#141414';
  ctx.fillStyle = blink ? '#ffea4d' : '#fffdf1';
  const limit = gale ? 380 : 314;
  ctx.strokeText(label, 0, 2, limit);
  ctx.fillText(label, 0, 2, limit);
  ctx.restore();
}

function drawBanana(ctx: CanvasRenderingContext2D, ev: RoadEventState, time: number, locating: boolean): void {
  const p = 1 - ev.telegraphMs / TELEGRAPH_MS;
  const x = PIVOT_X + ev.dir * (180 - (1 - p) * 625);
  const y = ROAD_Y - 10 - Math.sin(p * Math.PI) * 13;
  const slip = ev.impactAgeMs / SLIP_MS;
  ctx.save();
  ctx.translate(x, y);
  ctx.lineJoin = ctx.lineCap = 'round';
  if (ev.telegraphMs > 0) {
    const flash = Math.sin(time * 0.034) > 0;
    ctx.save();
    // The first telegraph sweeps across all four lanes during onboarding.
    ctx.translate(clamp(x, 87, STAGE_W - 87) - x, (locating ? -66 : -129) + Math.sin(time * 0.025) * 6);
    ctx.fillStyle = flash ? '#fd0028' : '#aa0018';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-81, -20);
    ctx.lineTo(81, -20);
    ctx.lineTo(77, 18);
    ctx.lineTo(19, 18);
    ctx.lineTo(0, 44);
    ctx.lineTo(-19, 18);
    ctx.lineTo(-77, 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    drawOutlinedText(ctx, t('⚠ 香蕉皮!', '⚠ BANANA!'), 0, 0, '1000 27px "Microsoft YaHei", sans-serif',
      flash ? '#fff9d7' : '#ffe234', '#67110c', 4, 'center', 142);
    ctx.restore();
    ctx.save();
    ctx.scale(ev.dir, 1);
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(-72, -7 - i * 16);
      ctx.lineTo(-166 + i * 23, i * -15);
      ctx.lineWidth = 8;
      ctx.strokeStyle = '#141414';
      ctx.stroke();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#fff5a6';
      ctx.stroke();
    }
    ctx.restore();
  } else {
    for (let i = 0; i < 13; i++) {
      const a = Math.PI * (i + 0.3) / 13;
      const r = 28 + Math.sqrt(slip) * (110 + i % 3 * 52);
      const size = (1 - slip) * (i % 2 ? 21 : 30);
      drawStarShape(ctx, Math.cos(a) * r, 18 - Math.sin(a) * r, size, size * 0.48, 5,
        i % 2 ? '#ffe514' : '#fff3a0', '#141414', 3 * (1 - slip));
    }
  }
  ctx.globalAlpha = clamp(1 - slip * 2.5, 0, 1);
  ctx.rotate(Math.sin(p * 20) * 0.1 + ev.dir * slip * 2);
  ctx.scale(1 + slip, Math.max(0.15, 1 - slip * 4));
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#141414';
  ctx.fillStyle = '#ffdb13';
  ctx.beginPath();
  ctx.moveTo(-10, -27);
  ctx.bezierCurveTo(-6, -45, -26, -60, -17, -70);
  ctx.lineTo(0, -72);
  ctx.quadraticCurveTo(-2, -42, 15, -30);
  ctx.bezierCurveTo(40, -38, 45, 1, 79, -15);
  ctx.quadraticCurveTo(66, 22, 18, 5);
  ctx.quadraticCurveTo(11, 23, -17, 22);
  ctx.lineTo(-29, 14);
  ctx.quadraticCurveTo(-7, 10, -5, -7);
  ctx.bezierCurveTo(-32, -5, -50, 23, -79, -9);
  ctx.bezierCurveTo(-45, 0, -37, -37, -10, -27);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fff79d';
  ctx.beginPath();
  ctx.moveTo(-57, -3);
  ctx.quadraticCurveTo(-21, -31, 0, -24);
  ctx.quadraticCurveTo(38, -27, 59, 1);
  ctx.quadraticCurveTo(4, -20, -57, -3);
  ctx.fill();
  ctx.fillStyle = '#643325';
  ctx.fillRect(-19, -75, 20, 10);
  ctx.strokeRect(-19, -75, 20, 10);
  ctx.restore();
}

function drawRoyalSneeze(
  ctx: CanvasRenderingContext2D, ev: RoadEventState, time: number, tilt: number, offset: number
): void {
  // Project the mouth through the chair's rotation before painting in screen space.
  const x = PIVOT_X + offset * SLIDE_HALF_W * Math.cos(tilt) + 73 * Math.sin(tilt);
  const y = PIVOT_Y - 73 * Math.cos(tilt) + offset * SLIDE_HALF_W * Math.sin(tilt);
  ctx.save();
  ctx.translate(x, y);
  ctx.lineJoin = 'round';
  if (ev.telegraphMs > 0) {
    const p = 1 - ev.telegraphMs / TELEGRAPH_MS;
    const side = x < PIVOT_X ? 1 : -1;
    const scale = 0.82 + p * 0.27 + Math.sin(time * 0.033) * 0.05;
    ctx.translate(side * 118, -69 - 14 * p);
    ctx.rotate(-side * 0.15 + Math.sin(time * 0.031) * 0.08);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#fffde5';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 5;
    ctx.beginPath();
    for (let i = 0; i < 32; i++) {
      const angle = i * Math.PI / 16;
      const r = i % 2 ? 0.78 : 1;
      ctx.lineTo(136 * r * Math.cos(angle), 59 * r * Math.sin(angle));
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    drawOutlinedText(ctx, t('阿——嚏!!', 'A-CHOOO!!'), 0, 3, '1000 40px "Microsoft YaHei", sans-serif', '#ed1830', '#461322', 4, 'center', 191);
  } else {
    const t = ev.impactAgeMs / BLAST_MS;
    const length = 85 + 430 * (1 - (1 - t) ** 4);
    ctx.scale(ev.dir, 1);
    ctx.translate(14, 0);
    ctx.globalAlpha = Math.min(1, (1 - t) * 2);
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 6;
    ctx.fillStyle = '#ffce27';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (let j = -6; j <= 6; j++) {
      ctx.lineTo(length * (j % 2 ? 0.71 : 1), length * j * 0.047);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fffff6';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(length * 0.85, -length * 0.16);
    ctx.lineTo(length * 0.61, -length * 0.05);
    ctx.lineTo(length * 0.97, 0);
    ctx.lineTo(length * 0.52, length * 0.05);
    ctx.lineTo(length * 0.86, length * 0.17);
    ctx.fill();
    for (let i = 0; i < 3; i++) {
      const r = length * (0.18 + 0.2 * i);
      ctx.beginPath();
      ctx.ellipse(r, 0, r * 0.15, r * 0.39, 0, -1.44, 1.44);
      ctx.lineWidth = 12;
      ctx.strokeStyle = '#141414';
      ctx.stroke();
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }
  ctx.restore();
}

function goldPointer(dir: number): string {
  return dir < 0 ? t('← 抢元宝!', '← GRAB GOLD!') : t('抢元宝! →', 'GRAB GOLD! →');
}

function drawRoyalGold(
  ctx: CanvasRenderingContext2D, state: Act3State, ev: RoadEventState, time: number
): void {
  const drop = ev.telegraphMs / TELEGRAPH_MS;
  const t = time / 1000;
  const x = PIVOT_X + ev.dir * 258;
  const y = 202 - drop ** 2 * 197 + Math.sin(t * 8) * 8;
  ctx.save();
  ctx.translate(x, y);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#141414';
  ctx.save();
  ctx.rotate(t * 1.8);
  for (let i = 0; i < 16; i++) {
    ctx.rotate(Math.PI / 8);
    ctx.beginPath();
    ctx.moveTo(-9, -39);
    ctx.lineTo(0, -(i % 2 ? 104 : 127));
    ctx.lineTo(10, -36);
    ctx.fillStyle = i % 2 ? '#fff7cecb' : '#ffe314d6';
    ctx.fill();
  }
  ctx.restore();
  ctx.save();
  ctx.rotate(Math.sin(t * 8) * 0.18);
  ctx.scale(0.38 + 0.62 * Math.abs(Math.cos(t * 6.5)), 1);
  ctx.lineWidth = 6;
  const gold = ctx.createLinearGradient(0, -45, 0, 44);
  gold.addColorStop(0, '#ffffe1');
  gold.addColorStop(0.36, '#ffea31');
  gold.addColorStop(0.75, '#ffb100');
  gold.addColorStop(1, '#e56c00');
  ctx.fillStyle = gold;
  ctx.beginPath();
  ctx.moveTo(-83, -26);
  ctx.quadraticCurveTo(0, -65, 83, -26);
  ctx.bezierCurveTo(65, 12, 54, 47, 0, 47);
  ctx.bezierCurveTo(-54, 47, -65, 12, -83, -26);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(0, -22, 70, 16, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#af4406';
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-39, -14);
  ctx.bezierCurveTo(-39, -68, 39, -68, 39, -14);
  ctx.quadraticCurveTo(0, -2, -39, -14);
  ctx.fillStyle = gold;
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fffbea';
  ctx.beginPath();
  ctx.ellipse(-14, -38, 12, 5, -0.46, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#fff297';
  ctx.beginPath();
  ctx.moveTo(-52, 1);
  ctx.quadraticCurveTo(0, 58, 52, 1);
  ctx.stroke();
  ctx.restore();
  for (let i = 0; i < 4; i++) {
    const a = t * 2 + i * Math.PI / 2;
    const r = 13 + Math.sin(a * 3) * 7;
    drawStarShape(ctx, 84 * Math.cos(a), 51 * Math.sin(a), r, r / 3, 4, '#fffef0', '#c46603', 2);
  }
  const bounce = Math.abs(Math.sin(t * 7)) * 11;
  drawOutlinedText(ctx, `+${reward(state, 'gold')}!`, 0, -68 - bounce,
    '1000 43px "Arial Black", sans-serif', '#ffdf2f', '#49101b', 8);
  const pointer = goldPointer(ev.dir);
  drawOutlinedText(ctx, pointer, 0, 70, '1000 30px "Microsoft YaHei", sans-serif',
    Math.sin(t * 21) > 0 ? '#fffccc' : '#ffdd25', '#840e1f', 7, 'center', 215);
  ctx.restore();
}

function drawGale(
  ctx: CanvasRenderingContext2D, w: number, h: number, ev: RoadEventState, time: number
): void {
  const t = time / 1000;
  const force = ev.telegraphMs > 0 ? 0.4 * (1 - ev.telegraphMs / TELEGRAPH_MS) + 0.2 : 1;
  // Work in monitor coordinates, beyond the letterboxed character transform.
  ctx.save();
  ctx.translate(ev.dir > 0 ? 0 : w, 0);
  ctx.scale(ev.dir * w / STAGE_W, h / STAGE_H);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (let i = 0; i < 22; i++) {
    const speed = 0.82 + 0.19 * (i % 5);
    const x = ((t * speed + i * 0.618) % 1) * 1210 - 115;
    const y = 14 + ((i * 153) % 454) + 25 * Math.sin(t * 8 + i);
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = force * (i % 3 === 0 ? 0.92 : 0.68);
    ctx.scale(0.69 + 0.15 * (i % 4), 0.86);
    ctx.rotate(Math.sin(t * 5 + i) * 0.08);
    ctx.beginPath();
    ctx.moveTo(-250, 6);
    ctx.quadraticCurveTo(-94, -10, 0, 0);
    if (i % 4 === 0) {
      ctx.bezierCurveTo(64, 3, 42, -61, 12, -40);
      ctx.quadraticCurveTo(-5, -21, 20, -21);
    }
    ctx.moveTo(-120, 11);
    ctx.lineTo(-24, 10);
    ctx.lineWidth = 9;
    ctx.strokeStyle = '#291521';
    ctx.stroke();
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = i % 3 === 0 ? '#ffdb42' : '#fffdeb';
    ctx.stroke();
    ctx.restore();
  }
  for (let i = 0; i < 19; i++) {
    const a = t * (5 + i % 4) + i * 1.36;
    const x = ((t * (0.54 + i % 5 * 0.09) + i * 0.384) % 1) * 940 - 70;
    const y = 44 + (i * 91) % 400 + Math.cos(a) * 61;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    const size = (0.55 + (i % 3) * 0.32) * force;
    ctx.scale(size * (0.65 + 0.32 * Math.sin(a)), size);
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = '#321328';
    ctx.fillStyle = i % 2 ? '#ff5322' : '#ff9525';
    ctx.beginPath();
    for (const side of [1, -1]) {
      ctx.moveTo(0, -24);
      ctx.lineTo(5 * side, -9);
      ctx.lineTo(14 * side, -14);
      ctx.lineTo(12 * side, -3);
      ctx.lineTo(21 * side, -4);
      ctx.lineTo(16 * side, 5);
      ctx.lineTo(19 * side, 9);
      ctx.lineTo(0, 14);
    }
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(0, 21);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawRubberHoseLimb(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  thickness: number,
  innerColor: string
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Outer thick black ink border
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = thickness + 6;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.quadraticCurveTo(cx, cy, x1, y1);
  ctx.stroke();

  // Inner cel fill
  ctx.strokeStyle = innerColor;
  ctx.lineWidth = thickness;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.quadraticCurveTo(cx, cy, x1, y1);
  ctx.stroke();
  ctx.restore();
}

const POLE_END = 372;
const POLE_SOCKET = 92;

// The shafts leave the chair tangentially, then flex under load. This is the
// same quadratic used to paint the shaft and to solve both wrists on each runner.
function poleY(x: number, tilt: number): number {
  const flex = Math.max(0, Math.abs(x) - POLE_SOCKET);
  const run = Math.abs(x) - flex * flex / (2 * (POLE_END - POLE_SOCKET));
  return PIVOT_Y + 18 / Math.cos(tilt) + Math.sign(x) * run * Math.tan(tilt);
}

function drawCarryingPoles(ctx: CanvasRenderingContext2D, tilt: number): void {
  ctx.save();
  ctx.translate(PIVOT_X, 0);
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    const root = side * POLE_SOCKET;
    const end = side * POLE_END;
    const tipY = poleY(end, tilt);
    ctx.beginPath();
    ctx.moveTo(root, poleY(root, tilt));
    ctx.quadraticCurveTo((root + end) / 2, tipY, end, tipY);
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 17;
    ctx.stroke();
    ctx.strokeStyle = '#98172B';
    ctx.lineWidth = 11;
    ctx.stroke();
    ctx.strokeStyle = '#F86545';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#FFCE42';
    ctx.strokeStyle = '#141414';
    ctx.beginPath();
    ctx.roundRect(end - 6, tipY - 10, 12, 20, 5);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawGrippingArm(
  ctx: CanvasRenderingContext2D, bx: number, shoulderY: number,
  side: number, wristX: number, wristY: number, tilt: number
): void {
  const sx = bx + side * 23;
  const dy = wristY - shoulderY;
  const dx = (wristX - sx) * side;
  // Bend outwards and down around the cheek. Keep an elbow even at full reach.
  const reach = Math.hypot(dx, dy);
  const bend = Math.sqrt(Math.max(17 ** 2, 36 ** 2 - reach ** 2 / 4));
  const ex = sx + side * clamp(dx * 0.57 + bend * 0.58 + Math.max(0, -dy) * 0.15, 27, 34);
  const ey = shoulderY + dy * 0.48 + bend * 0.68;
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(sx, shoulderY);
  ctx.lineTo(ex, ey);
  ctx.quadraticCurveTo(ex + side * 5, (ey + wristY) / 2, wristX, wristY);
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 17;
  ctx.stroke();
  ctx.strokeStyle = '#FFCB99';
  ctx.lineWidth = 11;
  ctx.stroke();
  drawRubberHoseLimb(ctx, sx, shoulderY, sx + side * 14, shoulderY + 9,
    ex, ey, 14, side < 0 ? '#202575' : '#293993');
  // Knuckles curl over the lacquer and the thumb hooks underneath it.
  ctx.translate(wristX, wristY);
  ctx.rotate(Math.atan((poleY(wristX + 1 - PIVOT_X, tilt) - poleY(wristX - 1 - PIVOT_X, tilt)) / 2));
  ctx.scale(side, 1);
  ctx.fillStyle = '#FFFEF2';
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#141414';
  ctx.beginPath();
  ctx.moveTo(-10, 3);
  ctx.bezierCurveTo(-14, -13, -6, -11, -4, -10);
  ctx.quadraticCurveTo(0, -15, 5, -10);
  ctx.bezierCurveTo(13, -12, 13, 3, 8, 7);
  ctx.quadraticCurveTo(-2, 14, -10, 3);
  ctx.fill();
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-4, -9);
  ctx.lineTo(-3, -3);
  ctx.moveTo(4, -9);
  ctx.lineTo(5, -3);
  ctx.moveTo(-9, 4);
  ctx.quadraticCurveTo(-2, -3, 2, 4);
  ctx.stroke();
  ctx.restore();
}

function drawSprint(
  ctx: CanvasRenderingContext2D, bx: number, hip: number, ground: number,
  phase: number, fast: boolean, mini: boolean
): void {
  ctx.save();
  ctx.translate(bx, 0);
  ctx.lineJoin = ctx.lineCap = 'round';
  // A dust cloud follows each heel strike, including in the frozen photo.
  const age = (phase / Math.PI) % 1;
  ctx.save();
  ctx.translate(-31 - age * 36, ground - 4 - age * 6);
  const puff = (0.65 + Math.sin(age * Math.PI) * 0.5) * (fast ? 1.16 : 0.88);
  ctx.scale(puff, puff);
  ctx.fillStyle = '#FFF0CD';
  ctx.strokeStyle = '#402433';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(18, 3);
  ctx.quadraticCurveTo(10, -10, 3, -7);
  ctx.bezierCurveTo(-1, -23, -20, -17, -18, -7);
  ctx.bezierCurveTo(-33, -5, -23, 11, -12, 5);
  ctx.quadraticCurveTo(-5, 10, 2, 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  if (fast && !mini) {
    ctx.strokeStyle = 'rgba(255, 248, 201, 0.78)';
    ctx.lineWidth = 3;
    for (let i = 0; i < 2; i++) {
      ctx.beginPath();
      ctx.ellipse(0, ground - 23, 53 - i * 4, 24, -0.1,
        phase + i * Math.PI, phase + i * Math.PI + 1.55);
      ctx.stroke();
    }
  }
  for (let i = 0; i < 2; i++) {
    const t = phase + i * Math.PI;
    const step = Math.sin(t);
    const lift = Math.max(0, Math.cos(t));
    const footX = step * (fast ? 41 : 35) - 5 + lift * 12;
    const footY = ground - 9 - lift * (ground - hip) * (0.48 - step * 0.28);
    const kneeX = footX * 0.48 + 11 + lift * 9;
    const kneeY = hip + (footY - hip) * 0.45 - lift * 9;
    drawRubberHoseLimb(ctx, kneeX, kneeY, kneeX - 8, footY - 2, footX, footY, 10, '#FFF9E7');
    drawRubberHoseLimb(ctx, i ? 8 : -8, hip - 4, kneeX, hip, kneeX, kneeY, 15,
      i ? '#1F3673' : '#172044');
    ctx.save();
    ctx.translate(footX, footY);
    ctx.rotate(-step * 0.46 + lift * 0.38);
    ctx.fillStyle = '#141414';
    ctx.beginPath();
    ctx.ellipse(4, 3, 16, 7.5, -0.08, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFFDF1';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-9, 3);
    ctx.quadraticCurveTo(-10, -8, 0, -7);
    ctx.bezierCurveTo(5, -9, 19, -6, 16, 1);
    ctx.quadraticCurveTo(11, 5, -9, 3);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(4, -5);
    ctx.lineTo(9, 3);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawAvatarGlasses(
  ctx: CanvasRenderingContext2D,
  glassesId: SeatMeta['avatar']['glassesId'],
  cx: number,
  cy: number
): void {
  if (glassesId === 'none') return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 2.4;
  if (glassesId === 'round') {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath();
    ctx.arc(-8, 0, 6.5, 0, Math.PI * 2);
    ctx.arc(8, 0, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-1.5, 0);
    ctx.lineTo(1.5, 0);
    ctx.stroke();
  } else if (glassesId === 'shades') {
    ctx.fillStyle = '#141414';
    ctx.fillRect(-15, -5, 13, 9);
    ctx.fillRect(2, -5, 13, 9);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(-13, -3, 4, 2);
    ctx.fillRect(4, -3, 4, 2);
    ctx.beginPath();
    ctx.moveTo(-2, -1);
    ctx.lineTo(2, -1);
    ctx.stroke();
  } else if (glassesId === 'spiral') {
    ctx.fillStyle = '#FFFDF5';
    ctx.beginPath();
    ctx.arc(-8, 0, 7, 0, Math.PI * 2);
    ctx.arc(8, 0, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.lineWidth = 1.8;
    for (const ox of [-8, 8]) {
      ctx.beginPath();
      for (let t = 0; t < 14; t++) {
        const a = t * 0.85;
        const r = t * 0.42;
        const px = ox + Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (t === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawBearer(
  ctx: CanvasRenderingContext2D,
  slot: BearerSlotLayout,
  seatMeta: SeatMeta,
  seatState: BearerSeatState,
  state: Act3State,
  tiltAngle: number,
  runCycle: number,
  assets: AssetBundle,
  isMini: boolean
): { x: number; top: number } {
  const isEjecting = state.ejectTimerMs > 0;
  const strainRatio = clamp(seatState.strainMs / 380, 0, 1);
  const isBack = slot.layer === 'back';
  const phase = runCycle + slot.phaseOffset;
  const ev = state.activeEvent;
  const slip = ev?.kind === 'banana' && !ev.telegraphMs ? ev.impactAgeMs / SLIP_MS : 0;
  const flail = Math.sin(slip * Math.PI);
  const fast = slip > 0 || isEjecting || Math.abs(tiltAngle) > 0.2 || strainRatio > 0;
  const bx = PIVOT_X + slot.poleX + Math.cos(phase) * 3;
  const deltaY = poleY(slot.poleX, tiltAngle) - (PIVOT_Y + 18);
  const ground = ROAD_Y + slot.footYOffset;
  const jump = Math.max(0, -deltaY - 14) * 0.49 + flail * 26;
  const stride = Math.abs(Math.sin(phase)) * 7 + Math.sin(strainRatio * Math.PI) * 7;
  const hipY = ground - 50 - stride - jump + clamp(deltaY * 0.21, -14, 18);
  const stretch = clamp(1 - deltaY * 0.0016, 0.86, 1.12);
  const shoulderY = hipY - 26 * stretch;
  const grip = (side: number) => {
    const x = slot.poleX + side * 42;
    drawGrippingArm(ctx, bx, shoulderY, side, PIVOT_X + x, poleY(x, tiltAngle), tiltAngle);
  };

  ctx.save();
  ctx.fillStyle = 'rgba(20, 20, 20, 0.26)';
  ctx.beginPath();
  ctx.ellipse(bx, ground + 2, 33 - jump * 0.24, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  drawSprint(ctx, bx, hipY, ground - jump, phase + slip * 10 * Math.PI, fast, isMini);
  grip(-1);

  const porterImg = assets.get('porter_body');
  ctx.save();
  ctx.translate(bx, hipY - 32 * stretch);
  const effort = isEjecting ? 0 : state.holds[slot.seatId] || seatState.lastDir * strainRatio;
  const lean = clamp(tiltAngle * 0.22 + effort * 0.17 + 0.04 - flail * (ev?.dir ?? 1) * 0.32, -0.32, 0.28);
  ctx.rotate(lean);
  ctx.scale((isBack ? 0.95 : 1) / Math.sqrt(stretch), stretch);
  const hasSprite = isSpriteReady(porterImg);
  if (hasSprite) {
    drawSpriteContained(ctx, porterImg, 0, -10, 90, 104, 0.56);
    // Trace the white hachimaki in the 353 x 416 sprite, above both eyes.
    ctx.save();
    ctx.translate(-353 / 8, -10 - 104 * 0.56);
    ctx.scale(0.25, 0.25);
    const wag = Math.sin(phase * 1.6) * 14;
    ctx.strokeStyle = '#141414';
    ctx.fillStyle = seatMeta.color;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(80, 142);
    ctx.quadraticCurveTo(138, 51, 237, 63);
    ctx.lineTo(249, 83);
    ctx.quadraticCurveTo(165, 82, 87, 157);
    ctx.closePath();
    ctx.moveTo(81, 146);
    ctx.quadraticCurveTo(37, 97 + wag, 6, 117 + wag);
    ctx.lineTo(19, 155 + wag);
    ctx.closePath();
    ctx.moveTo(81, 146);
    ctx.quadraticCurveTo(18, 147, 9, 180 - wag);
    ctx.lineTo(46, 201 - wag);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = seatMeta.accent;
    ctx.beginPath();
    ctx.arc(80, 148, 19, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    if (!isMini) drawAvatarGlasses(ctx, seatMeta.avatar.glassesId, 13, -35);
  } else {
    // Crisp Cuphead / STUDIO CAM 3 style Japanese festival porter fallback
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';

    // Blue happi coat torso with white wave pattern hem
    ctx.fillStyle = isBack ? '#244A7E' : '#2E5FA1';
    ctx.beginPath();
    ctx.moveTo(-17, -16);
    ctx.lineTo(17, -16);
    ctx.lineTo(22, 18);
    ctx.lineTo(-22, 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // White collar V-lapels
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.moveTo(-9, -16);
    ctx.lineTo(0, 1);
    ctx.lineTo(9, -16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Expressive cartoon head
    ctx.fillStyle = '#FFDBB5';
    ctx.beginPath();
    ctx.arc(0, -32, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Dark hair cap
    ctx.fillStyle = '#1A1A1A';
    ctx.beginPath();
    ctx.arc(0, -35, 20, Math.PI * 1.05, Math.PI * 1.95);
    ctx.closePath();
    ctx.fill();

    // Seat-colored knotted Hachimaki headband + fluttering tail!
    ctx.fillStyle = seatMeta.color;
    ctx.beginPath();
    ctx.roundRect(-21, -46, 42, 10, 4);
    ctx.fill();
    ctx.stroke();

    // Fluttering headband tails behind head
    const tailWag = Math.sin(runCycle * 1.5 + slot.phaseOffset) * 5;
    ctx.beginPath();
    ctx.moveTo(-20, -42);
    ctx.quadraticCurveTo(-32, -46 + tailWag, -36, -35 + tailWag);
    ctx.lineTo(-28, -32 + tailWag);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Rosy exertion cheeks
    ctx.fillStyle = 'rgba(244, 63, 94, 0.45)';
    ctx.beginPath();
    ctx.arc(-11, -24, 4.5, 0, Math.PI * 2);
    ctx.arc(11, -24, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Wild bulging rubber-hose eyes (looking up toward Emperor!)
    const lookX = clamp(state.emperorOffset * 3.5, -3.5, 3.5);
    const eyeR = isEjecting || strainRatio > 0.2 ? 6.8 : 5.6;
    ctx.fillStyle = '#FFFFFF';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(-6, -31, eyeR, 0, Math.PI * 2);
    ctx.arc(7, -31, eyeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#141414';
    ctx.beginPath();
    ctx.arc(-6 + lookX, -32, isEjecting ? 2.1 : 2.8, 0, Math.PI * 2);
    ctx.arc(7 + lookX, -32, isEjecting ? 2.1 : 2.8, 0, Math.PI * 2);
    ctx.fill();

    if (!isMini) {
      drawAvatarGlasses(ctx, seatMeta.avatar.glassesId, 0.5, -31);
    }

    // Mouth: jaw-dropped horror on eject, clenched gritted teeth while straining!
    if (isEjecting) {
      ctx.fillStyle = '#991B1B';
      ctx.beginPath();
      ctx.ellipse(1, -18, 8.5, 9.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(-8, -23, 17, 7.5, 3);
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-2, -23);
      ctx.lineTo(-2, -15.5);
      ctx.moveTo(4, -23);
      ctx.lineTo(4, -15.5);
      ctx.stroke();
    }
  }
  ctx.restore();

  grip(1);
  if (!isMini) {
    // Sweat flies clear of the forehead even in a still photograph.
    for (let i = 0; i < (fast ? 3 : 1); i++) {
      const t = (phase * 0.21 + i * 0.35) % 1;
      const side = i === 1 ? -1 : 1;
      ctx.save();
      ctx.translate(bx + side * (29 + t * 24), shoulderY - (55 + Math.sin(t * 2.2) * 23) * stretch);
      ctx.rotate(side * (0.6 + t * 0.6));
      ctx.fillStyle = '#5ED6FF';
      ctx.strokeStyle = '#141414';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(0, 9);
      ctx.bezierCurveTo(-17, -11, 12, -14, 0, 9);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
  // Project the same leaning, stretching portrait used above. The head
  // center and hairline are 38 and 65 units above its rotation pivot.
  return {
    x: bx + (hasSprite ? 38 : 32) * stretch * Math.sin(lean),
    top: hipY - (32 + (hasSprite ? 65 : 55) * Math.cos(lean)) * stretch - 15 * Math.abs(Math.sin(lean)),
  };
}

// Draw last, outside the shaking stage. The closest two lane centers are 132
// units apart. Even a four-digit score, YOU and an arrow stay inside 122.
function drawBearerPill(
  ctx: CanvasRenderingContext2D, slot: BearerSlotLayout, meta: SeatMeta, state: Act3State, local: boolean
): void {
  const seat = state.seats[slot.seatId];
  const guilty = state.ejectTimerMs > 0 && seat.guilty;
  const dir = state.ejectTimerMs > 0 ? 0 : state.holds[slot.seatId] || (seat.strainMs > 0 ? seat.lastDir : 0);
  const action = guilty ? '−15' : dir < 0 ? '◀' : dir > 0 ? '▶' : '';
  const accentW = guilty ? 34 : action ? 25 : 0;
  ctx.save();
  ctx.translate(PIVOT_X + slot.poleX, ROAD_Y + slot.footYOffset + 25);
  ctx.fillStyle = meta.color;
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(-61, -15, 122, 30, 11);
  ctx.fill();
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#141414';
  ctx.font = '1000 21px "Arial Black", "Microsoft YaHei", sans-serif';
  ctx.fillText(`P${slot.seatId + 1} · ${meta.score}`, -accentW / 2, 1, 106 - accentW);
  if (action) {
    ctx.fillStyle = guilty ? '#ac102a' : '#211827';
    ctx.beginPath();
    ctx.roundRect(59 - accentW, -13, accentW, 26, 8);
    ctx.fill();
    ctx.fillStyle = '#fff9cb';
    ctx.font = '900 17px system-ui, sans-serif';
    ctx.fillText(action, 59 - accentW / 2, 1, accentW - 3);
  }
  if (local) {
    ctx.fillStyle = '#211827';
    ctx.beginPath();
    ctx.roundRect(-48, 13, 43, 16, 5);
    ctx.fill();
    ctx.fillStyle = '#ffe66a';
    ctx.font = '900 14px "Arial Black", sans-serif';
    ctx.fillText('YOU', -26, 22, 38);
  }
  ctx.restore();
}

function drawCrownGraphic(
  ctx: CanvasRenderingContext2D,
  assets: AssetBundle,
  x: number,
  y: number,
  rot: number,
  scale: number,
  tasselSwing: number
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale);

  const crownImg = assets.get('emperor_crown');
  if (isSpriteReady(crownImg)) {
    drawSpriteContained(ctx, crownImg, 0, 0, 86, 68, 0.55);
  } else {
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';

    // Swinging golden beaded tassels (left & right)
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * 24, -4);
      ctx.rotate(tasselSwing * 0.4 + side * 0.12);
      ctx.strokeStyle = '#141414';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 22);
      ctx.stroke();
      for (let b = 0; b < 3; b++) {
        ctx.fillStyle = b === 2 ? '#EF4444' : '#FACC15';
        ctx.beginPath();
        ctx.arc(0, 7 + b * 6, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // Crimson imperial cap dome
    ctx.fillStyle = '#C81E1E';
    ctx.beginPath();
    ctx.arc(0, 4, 20, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Ornate golden top board (Mianguan)
    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.roundRect(-30, -14, 60, 11, 4);
    ctx.fill();
    ctx.stroke();

    // Central golden dragon jewel crest
    ctx.fillStyle = '#FEF08A';
    ctx.beginPath();
    ctx.arc(0, -1, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawSneezeFlush(ctx: CanvasRenderingContext2D, flush: number, drawW: number, drawH: number): void {
  // Work in emperor.png pixels so the blush follows the head through the windup squash.
  ctx.save();
  ctx.translate(-drawW * 0.5, -drawH * 0.62);
  ctx.scale(drawW / 448, drawH / 348);
  ctx.globalAlpha *= flush;
  const pulse = 0.5 + 0.5 * Math.sin(flush * Math.PI * 6);

  // A single wash across the brow and jaw, then hotter patches on the cheeks.
  ctx.fillStyle = '#b600684d';
  ctx.beginPath();
  ctx.ellipse(265, 77, 50, 46, 0, 0, Math.PI * 2);
  ctx.moveTo(305, 125);
  ctx.ellipse(236, 125, 69, 39, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ff053b99';
  ctx.beginPath();
  ctx.ellipse(182, 117, 10, 14, 0.38, 0, Math.PI * 2);
  ctx.moveTo(306, 131);
  ctx.ellipse(291, 131, 15, 10 + 3 * pulse, 0, 0, Math.PI * 2);
  ctx.fill();

  // Paired steam clouds pulse clear of the painted sweat drops and crown.
  ctx.fillStyle = '#fff8e9';
  ctx.strokeStyle = '#562034';
  ctx.lineWidth = 5;
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side < 0 ? 154 : 354, 84);
    ctx.scale(side, 1);
    ctx.translate(12 * pulse, -18 * pulse);
    ctx.beginPath();
    ctx.arc(-11, 2, 5, 0, Math.PI * 2);
    ctx.moveTo(0, -13);
    ctx.bezierCurveTo(-18, -18, -12, -40, 3, -36);
    ctx.bezierCurveTo(10, -55, 34, -43, 28, -30);
    ctx.bezierCurveTo(48, -20, 28, 1, 17, -11);
    ctx.quadraticCurveTo(9, -3, 0, -13);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.translate(297, 54);
  ctx.rotate(0.32);
  ctx.lineCap = 'round';
  ctx.lineWidth = 5.5;
  ctx.strokeStyle = '#c31338';
  const arm = 11 + pulse * 5;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    ctx.moveTo(4, arm);
    ctx.quadraticCurveTo(4, 4, arm, 4);
    ctx.rotate(Math.PI / 2);
  }
  ctx.stroke();
  ctx.restore();
}

function drawEmperorGraphic(
  ctx: CanvasRenderingContext2D,
  assets: AssetBundle,
  x: number,
  y: number,
  rot: number,
  scaleX: number,
  scaleY: number,
  panicLevel: number, // 0..1+
  flailPhase: number,
  ejected: boolean,
  flush = 0
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scaleX, scaleY);

  const empImg = assets.get('emperor');
  if (isSpriteReady(empImg)) {
    const { drawW, drawH } = drawSpriteContained(ctx, empImg, 0, 0, 148, 128, 0.62);
    if (flush > 0) drawSneezeFlush(ctx, flush, drawW, drawH);
  } else {
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 3.5;
    ctx.lineJoin = 'round';

    const armWave = Math.sin(flailPhase * (ejected ? 1.8 : 1.0)) * (0.45 + panicLevel * 0.55);

    // Flailing wide purple-and-gold imperial sleeves (behind/beside torso)
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * 28, -14);
      ctx.rotate(side * (-0.75 + armWave * side));
      ctx.fillStyle = '#6D28D9';
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(side * 38, -22);
      ctx.lineTo(side * 42, 10);
      ctx.lineTo(0, 12);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Gold cuff trim
      ctx.fillStyle = '#FACC15';
      ctx.fillRect(side > 0 ? 31 : -40, -19, 9, 27);
      ctx.strokeRect(side > 0 ? 31 : -40, -19, 9, 27);
      // Panicking splayed cartoon hand
      ctx.fillStyle = '#FFDBB5';
      ctx.beginPath();
      ctx.arc(side * 46, -5, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Kicking chubby legs / imperial boots
    for (const side of [-1, 1]) {
      const kick = Math.sin(flailPhase * 1.4 + side) * (8 + panicLevel * 12);
      ctx.fillStyle = '#FDE68A';
      ctx.beginPath();
      ctx.roundRect(side * 16 - 9, 28, 18, 22, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#1F2937';
      ctx.beginPath();
      ctx.ellipse(side * 20, 50 + kick * 0.35, 12, 7.5, side * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Chubby Imperial Dragon Robe (rich royal purple + golden medallions — exact STUDIO CAM 3 look!)
    ctx.fillStyle = '#7E22CE';
    ctx.beginPath();
    ctx.ellipse(0, 8, 36, 36, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Ornate golden collar & chest trim
    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.moveTo(-24, -18);
    ctx.lineTo(0, 8);
    ctx.lineTo(24, -18);
    ctx.lineTo(14, -24);
    ctx.lineTo(0, -8);
    ctx.lineTo(-14, -24);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Golden chrysanthemum medallions on robe
    for (const [mx, my] of [
      [-17, 14],
      [17, 14],
      [0, 26],
    ]) {
      ctx.fillStyle = '#FACC15';
      ctx.beginPath();
      ctx.arc(mx, my, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Plump panicked Emperor head
    ctx.fillStyle = `rgb(255, ${224 - flush * 155}, ${189 - flush * 49})`;
    ctx.beginPath();
    ctx.arc(0, -34, 27, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Bald shiny top with tiny imperial hair puffs on sides
    ctx.fillStyle = '#FFFDF5';
    ctx.beginPath();
    ctx.ellipse(-6, -48, 8, 4, -0.3, 0, Math.PI * 2);
    ctx.fill();

    // Side eyebrows raised in terror
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(-18, -48);
    ctx.lineTo(-5, -45);
    ctx.moveTo(18, -48);
    ctx.lineTo(5, -45);
    ctx.stroke();

    // Iconic round spectacles + huge popping bug-eyes!
    const eyeScale = 1 + panicLevel * 0.28 + (ejected ? 0.25 : 0);
    ctx.fillStyle = '#FFFFFF';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(-10, -37, 8.5 * eyeScale, 0, Math.PI * 2);
    ctx.arc(10, -37, 8.5 * eyeScale, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Tiny shaking pupils
    const jitter = panicLevel > 0.45 ? Math.sin(flailPhase * 3.5) * 1.8 : 0;
    ctx.fillStyle = '#141414';
    ctx.beginPath();
    ctx.arc(-10 + jitter, -37, ejected ? 2.2 : 3.1, 0, Math.PI * 2);
    ctx.arc(10 + jitter, -37, ejected ? 2.2 : 3.1, 0, Math.PI * 2);
    ctx.fill();

    // Thin curly imperial mustache
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-3, -25);
    ctx.quadraticCurveTo(-15, -27, -21, -20);
    ctx.moveTo(3, -25);
    ctx.quadraticCurveTo(15, -27, 21, -20);
    ctx.stroke();

    // Screaming slapstick mouth + flapping pink tongue!
    const mouthOpen = ejected ? 15 : 6 + panicLevel * 9;
    ctx.fillStyle = '#991B1B';
    ctx.beginPath();
    ctx.ellipse(0, -15, 11, mouthOpen, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#FB7185';
    ctx.beginPath();
    ctx.ellipse(0, -15 + mouthOpen * 0.45, 7, Math.max(3, mouthOpen * 0.42), 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSedanAndEmperor(
  ctx: CanvasRenderingContext2D,
  state: Act3State,
  tiltAngle: number,
  emperorOffset: number,
  assets: AssetBundle,
  isMini: boolean
): void {
  const sedanImg = assets.get('sedan_chair');
  const hasSedanSprite = isSpriteReady(sedanImg);
  const isEjecting = state.ejectTimerMs > 0;
  const panicLevel = clamp(Math.abs(emperorOffset) * 1.05 + Math.abs(tiltAngle) * 0.65, 0, 1.3);

  ctx.save();
  ctx.translate(PIVOT_X, PIVOT_Y);
  ctx.rotate(tiltAngle);

  if (hasSedanSprite) {
    // Keep the dragon panel and gold sockets, trimming only the short baked
    // shafts where the articulated longer poles take over.
    ctx.save();
    ctx.beginPath();
    ctx.rect(-240, -180, 480, 186);
    ctx.rect(-103, 6, 206, 75);
    ctx.clip();
    drawSpriteContained(ctx, sedanImg, 0, 18, 472, 248, 252 / 321);
    ctx.restore();
  } else {
    drawSedanFallbackBody(ctx, tiltAngle, state.shimmerMs > 0);
  }

  // Golden balance shimmer halo when sustaining clean balance!
  if (state.shimmerMs > 0 && !isMini) {
    const a = clamp(state.shimmerMs / 450, 0, 1) * 0.45;
    ctx.save();
    ctx.strokeStyle = `rgba(254, 240, 138, ${a})`;
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.roundRect(-124, -148, 248, 174, 20);
    ctx.stroke();
    ctx.restore();
  }

  // 4. Sliding Chubby Emperor + Independent Wobbling Crown (when aboard!)
  if (!isEjecting) {
    const ev = state.activeEvent;
    const windup = ev?.kind === 'sneeze' && ev.telegraphMs > 0 ? 1 - ev.telegraphMs / TELEGRAPH_MS : 0;
    const empX = emperorOffset * SLIDE_HALF_W + Math.sin(state.elapsedMs * 0.106) * 9 * windup;
    const plopT = clamp(state.plopBounceMs / 340, 0, 1);
    const bounceSquash = plopT > 0 ? Math.sin(plopT * Math.PI * 2) * 0.16 * plopT : 0;
    const empY = -52 + Math.abs(emperorOffset) * 7 + bounceSquash * 18 - windup * 10 +
      windup * 6 * Math.cos(state.elapsedMs * 0.077);
    const empRot = clamp(tiltAngle * 0.52 + state.emperorVel * 0.24 + emperorOffset * 0.28, -0.78, 0.78);

    // Slippery silk cushion visual skid lines when sliding fast
    if (!isMini && Math.abs(state.emperorVel) > 0.55) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = 3;
      const dir = Math.sign(state.emperorVel);
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.moveTo(empX - dir * (28 + k * 12), empY + 26 + k * 6);
        ctx.lineTo(empX - dir * (56 + k * 14), empY + 26 + k * 6);
        ctx.stroke();
      }
      ctx.restore();
    }

    drawEmperorGraphic(
      ctx,
      assets,
      empX,
      empY,
      empRot,
      1 + bounceSquash + windup * 0.58,
      1 - bounceSquash + windup * 0.34,
      panicLevel + windup * 0.7,
      state.runCycle * 1.2,
      false,
      windup
    );

    // Independent golden tassel crown bobbing/floating loose above Emperor's topknot!
    const crownLagX = clamp(-state.emperorVel * 14 - emperorOffset * 9, -28, 28);
    const crownLift = Math.abs(emperorOffset) * 16 + Math.abs(state.emperorVel) * 9 + Math.abs(Math.sin(state.runCycle * 0.9)) * 4;
    const crownRot = empRot * 0.65 - state.emperorVel * 0.28;
    drawCrownGraphic(
      ctx,
      assets,
      empX + 5 + crownLagX + Math.sin(empRot) * 52,
      empY - 76 - crownLift - windup * 25,
      crownRot,
      0.96,
      -state.emperorVel - tiltAngle
    );

    // Comic danger shock lightning bolts around Emperor when > 0.62!
    if (!isMini && Math.abs(emperorOffset) > 0.62) {
      const side = Math.sign(emperorOffset);
      drawLightningBolt(ctx, empX + side * 56, empY - 52, 0.85, side * 0.45);
    }
  }

  // 5. Fallback-only front gold rail lip (sedan_chair.png already has its ornate dragon panel!)
  if (!hasSedanSprite) {
    ctx.save();
    ctx.fillStyle = '#B91C1C';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.roundRect(-104, -14, 208, 22, 6);
    ctx.fill();
    ctx.stroke();

    // Golden imperial rail ornament & center dragon seal
    ctx.fillStyle = '#FACC15';
    ctx.fillRect(-98, -10, 196, 5);
    ctx.beginPath();
    ctx.arc(0, -3, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawSedanFallbackBody(
  ctx: CanvasRenderingContext2D,
  tiltAngle: number,
  shimmering: boolean
): void {
  ctx.save();
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 3.8;
  ctx.lineJoin = 'round';

  // Rear dark interior depth
  ctx.fillStyle = '#581212';
  ctx.beginPath();
  ctx.roundRect(-104, -126, 208, 134, 8);
  ctx.fill();
  ctx.stroke();

  // Ornate lower red-and-gold lacquer box with golden dragon medallion
  ctx.fillStyle = '#C92525';
  ctx.fillRect(-102, -32, 204, 44);
  ctx.strokeRect(-102, -32, 204, 44);

  // Decorative gold frame panel
  ctx.strokeStyle = '#FACC15';
  ctx.lineWidth = 4;
  ctx.strokeRect(-92, -25, 184, 30);

  // Side crimson lacquer pillars
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 3.5;
  ctx.fillStyle = '#DC2626';
  ctx.fillRect(-104, -126, 22, 134);
  ctx.strokeRect(-104, -126, 22, 134);
  ctx.fillRect(82, -126, 22, 134);
  ctx.strokeRect(82, -126, 22, 134);

  // Rolled crimson curtains at top corners
  ctx.fillStyle = '#991B1B';
  ctx.beginPath();
  ctx.moveTo(-82, -120);
  ctx.quadraticCurveTo(-50, -90, -82, -62);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(82, -120);
  ctx.quadraticCurveTo(50, -90, 82, -62);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Golden silk cushion pad inside seat
  ctx.fillStyle = shimmering ? '#FEF08A' : '#F59E0B';
  ctx.beginPath();
  ctx.roundRect(-80, -34, 160, 18, 8);
  ctx.fill();
  ctx.stroke();

  // Iconic Upturned Imperial Pagoda Roof (red lacquer + golden eaves!)
  ctx.fillStyle = '#B91C1C';
  ctx.beginPath();
  ctx.moveTo(-136, -122);
  ctx.quadraticCurveTo(-94, -134, -76, -162);
  ctx.lineTo(76, -162);
  ctx.quadraticCurveTo(94, -134, 136, -122);
  ctx.quadraticCurveTo(0, -114, -136, -122);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Golden roof edge trim & finial pearl on top!
  ctx.strokeStyle = '#FACC15';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-130, -123);
  ctx.quadraticCurveTo(0, -116, 130, -123);
  ctx.stroke();

  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 3.2;
  ctx.fillStyle = '#FACC15';
  ctx.beginPath();
  ctx.arc(0, -172, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Swaying red silk corner tassels hanging from upturned eaves (physics-reactive!)
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 124, -122);
    ctx.rotate(-tiltAngle * 0.85);
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2.6;
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-6, 30);
    ctx.lineTo(6, 30);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.arc(0, 4, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawEjectedEmperorAndCrown(
  ctx: CanvasRenderingContext2D,
  state: Act3State,
  assets: AssetBundle,
  isMini: boolean
): void {
  if (state.ejectTimerMs <= 0 && state.snapshotEjectProgress === undefined) return;
  const p =
    state.snapshotEjectProgress !== undefined
      ? state.snapshotEjectProgress
      : clamp(1 - state.ejectTimerMs / Math.max(1, state.ejectDurationMs), 0, 1);

  const dir = state.ejectDir;

  if (p < 0.66) {
    // PHASE A: ROCKET EJECTION PARABOLA!
    const launchT = clamp(p / 0.66, 0, 1);
    const empX = PIVOT_X + dir * (92 + launchT * 200);
    const empY = PIVOT_Y - 49 - Math.sin(launchT * Math.PI * 0.88) * 79;
    const empRot = dir * (0.12 + launchT * 0.58 + launchT ** 7 * 4.9);

    // Comic launch starburst at sedan exit doorway
    if (launchT < 0.72) {
      ctx.save();
      ctx.globalAlpha = clamp(1 - launchT / 0.72, 0, 1);
      drawStarShape(
        ctx,
        PIVOT_X + dir * 102,
        PIVOT_Y - 54,
        54 + launchT * 28,
        24 + launchT * 10,
        9,
        '#FEF08A',
        '#141414',
        3.5
      );
      ctx.restore();
    }

    // Curved cartoon flight trail swoosh arcs
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 4;
    ctx.setLineDash([12, 8]);
    ctx.beginPath();
    ctx.moveTo(PIVOT_X + dir * 60, PIVOT_Y - 55);
    ctx.quadraticCurveTo(
      PIVOT_X + dir * (95 + launchT * 90),
      PIVOT_Y - 195,
      empX,
      empY
    );
    ctx.stroke();
    ctx.restore();

    // Emperor tumbling wildly!
    drawEmperorGraphic(
      ctx,
      assets,
      empX,
      empY,
      empRot,
      1.34 + Math.sin(p * 32) * 0.06,
      1.32 - Math.sin(p * 32) * 0.06,
      1.3,
      p * 32,
      true
    );

    // Detached Golden Tassel Crown spinning separately overhead!
    const crownX = empX - dir * (66 + launchT * 58);
    const crownY = empY - 72 - Math.sin(launchT * Math.PI) * 28;
    const crownRot = -dir * (0.6 + launchT * 8.2);
    if (!isMini) {
      ctx.save();
      ctx.translate(crownX, crownY);
      ctx.rotate(crownRot);
      ctx.strokeStyle = '#FFFAE0';
      ctx.lineWidth = 3;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(0, 0, 56, 40, 0, side * Math.PI / 2 - 0.76, side * Math.PI / 2 + 0.62);
        ctx.stroke();
      }
      ctx.restore();
      drawLightningBolt(ctx, empX + dir * 70, empY - 57, 1.05, dir * 0.5);
      drawLightningBolt(ctx, crownX - dir * 51, crownY + 4, 0.9, -dir * 0.7);
    }
    drawCrownGraphic(ctx, assets, crownX, crownY, crownRot, 1.05, Math.sin(p * 26) * 1.4);
  } else {
    // PHASE B: COMICAL IMPERIAL SILK PARACHUTE PLOP BACK ONTO CUSHION!
    const dropT = clamp((p - 0.66) / 0.34, 0, 1);
    const sway = Math.sin(dropT * Math.PI * 3) * (1 - dropT) * 28;
    const empX = PIVOT_X + sway;
    const empY = 144 + dropT * (PIVOT_Y - 58 - 144);

    ctx.save();
    // Parachute strings
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(empX - 46, empY - 88);
    ctx.lineTo(empX - 14, empY - 22);
    ctx.moveTo(empX + 46, empY - 88);
    ctx.lineTo(empX + 14, empY - 22);
    ctx.moveTo(empX, empY - 94);
    ctx.lineTo(empX, empY - 26);
    ctx.stroke();

    // Oversized golden-and-red imperial silk canopy
    ctx.fillStyle = '#FACC15';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(empX, empY - 86, 52, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Red imperial stripe on canopy
    ctx.fillStyle = '#DC2626';
    ctx.beginPath();
    ctx.arc(empX, empY - 86, 52, Math.PI * 1.32, Math.PI * 1.68);
    ctx.lineTo(empX, empY - 86);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    drawEmperorGraphic(
      ctx,
      assets,
      empX,
      empY,
      sway * 0.008,
      0.96,
      1.04,
      0.35,
      dropT * 12,
      false
    );
    drawCrownGraphic(ctx, assets, empX, empY - 56, sway * 0.01, 0.9, 0);
  }
}

function drawVarietyStamp(
  ctx: CanvasRenderingContext2D,
  mainText: string,
  subText: string,
  outcome: 'fail' | 'perfect' | 'safe',
  slamProgress: number, // 0..1
  x: number,
  y: number,
  scaleMult = 1
): void {
  const isFail = outcome === 'fail';
  const primary = isFail ? '#D92323' : '#B45309';
  const bg = isFail ? 'rgba(255, 246, 232, 0.94)' : 'rgba(254, 249, 195, 0.95)';

  // Spring slam overshoot scale
  const s =
    slamProgress < 0.25
      ? 1.15 - (slamProgress / 0.25) * 0.23
      : slamProgress < 0.4
        ? 0.92 + ((slamProgress - 0.25) / 0.15) * 0.11
        : 1.0;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(isFail ? -0.14 : -0.08);
  ctx.scale(s * scaleMult, s * scaleMult);

  // Heavy stamp card box (matches STUDIO CAM 1's iconic distressed red stamp!)
  const bw = 274;
  const bh = 96;
  ctx.fillStyle = bg;
  ctx.strokeStyle = primary;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.roundRect(-bw / 2, -bh / 2, bw, bh, 10);
  ctx.fill();
  ctx.stroke();

  // Inner double-border frame
  ctx.lineWidth = 2.6;
  ctx.strokeRect(-bw / 2 + 9, -bh / 2 + 9, bw - 18, bh - 18);

  // Main stamp title
  ctx.font = '900 38px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = primary;
  ctx.fillText(mainText, 0, -10, bw - 34);

  // Subtext
  ctx.font = '900 18px system-ui, sans-serif';
  ctx.fillText(getLang() === 'en' ? (isFail ? 'MAN OVERBOARD!' : 'PERFECT BALANCE!') : subText, 0, 24, bw - 34);

  ctx.restore();
}

function drawBalanceArcGauge(
  ctx: CanvasRenderingContext2D,
  state: Act3State,
  effectiveOffset: number,
  elapsedMs: number
): void {
  const cx = STAGE_W * 0.5;
  // Wide gentle curved balance arc tucked cleanly below ConsoleShell's top HUD bar!
  const arcRadius = 480;
  const arcCenterY = 18 + arcRadius;
  const maxHalfAngle = 0.283;
  const startA = -Math.PI * 0.5 - maxHalfAngle;
  const endA = -Math.PI * 0.5 + maxHalfAngle;

  const angleForNorm = (norm: number): number => -Math.PI * 0.5 + clamp(norm, -1, 1) * maxHalfAngle;

  ctx.save();
  ctx.lineCap = 'round';

  // Outer dark lacquer & gold rim backing arc
  ctx.strokeStyle = 'rgba(20, 14, 10, 0.86)';
  ctx.lineWidth = 28;
  ctx.beginPath();
  ctx.arc(cx, arcCenterY, arcRadius, startA - 0.03, endA + 0.03);
  ctx.stroke();

  ctx.strokeStyle = '#FACC15';
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.arc(cx, arcCenterY, arcRadius, startA - 0.015, endA + 0.015);
  ctx.stroke();

  // Red danger base arc (-1..+1)
  ctx.strokeStyle = '#DC2626';
  ctx.lineWidth = 15;
  ctx.beginPath();
  ctx.arc(cx, arcCenterY, arcRadius, startA, endA);
  ctx.stroke();

  // Amber warning band (-0.72..+0.72)
  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 15;
  ctx.beginPath();
  ctx.arc(cx, arcCenterY, arcRadius, angleForNorm(-0.72), angleForNorm(0.72));
  ctx.stroke();

  // Green safe band (-0.45..+0.45)
  ctx.strokeStyle = '#22C55E';
  ctx.lineWidth = 15;
  ctx.beginPath();
  ctx.arc(cx, arcCenterY, arcRadius, angleForNorm(-0.45), angleForNorm(0.45));
  ctx.stroke();

  // Center equilibrium notch
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx, 8);
  ctx.lineTo(cx, 28);
  ctx.stroke();

  // Bonus gold ingot marker on the arc if active!
  if (state.bonus.active) {
    const ba = angleForNorm(state.bonus.offset);
    const bx = cx + Math.cos(ba) * arcRadius;
    const by = arcCenterY + Math.sin(ba) * arcRadius;
    const pulse = 1 + Math.sin(elapsedMs * 0.015) * 0.18;
    drawStarShape(ctx, bx, by, 11 * pulse, 5.5 * pulse, 5, '#FEF08A', '#141414', 2.2);
  }

  // Sliding Emperor crown marker along arc
  const ma = angleForNorm(effectiveOffset);
  const mx = cx + Math.cos(ma) * arcRadius;
  const my = arcCenterY + Math.sin(ma) * arcRadius;
  const inDanger = Math.abs(effectiveOffset) > 0.58 || state.ejectTimerMs > 0;
  ctx.save();
  ctx.translate(mx, my);
  ctx.rotate((ma + Math.PI * 0.5) * 0.8 + (inDanger ? Math.sin(elapsedMs * 0.04) * 0.22 : 0));
  ctx.fillStyle = inDanger ? '#FF2E2E' : '#FACC15';
  ctx.strokeStyle = '#141414';
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.arc(0, 0, 13.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#141414';
  ctx.beginPath();
  ctx.moveTo(-9, -5);
  ctx.lineTo(-4, -1);
  ctx.lineTo(0, -8);
  ctx.lineTo(4, -1);
  ctx.lineTo(9, -5);
  ctx.lineTo(7, 6);
  ctx.lineTo(-7, 6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Left & right directional cues at arc tips
  const lx = cx + Math.cos(startA - 0.075) * arcRadius;
  const ly = arcCenterY + Math.sin(startA - 0.075) * arcRadius;
  const rx = cx + Math.cos(endA + 0.075) * arcRadius;
  const ry = arcCenterY + Math.sin(endA + 0.075) * arcRadius;
  drawOutlinedText(ctx, t('◀左', '◀L'), lx, ly + 2, '900 14px "Microsoft YaHei", system-ui, sans-serif', '#5EEAD4', '#141414', 4);
  drawOutlinedText(ctx, t('右▶', 'R▶'), rx, ry + 2, '900 14px "Microsoft YaHei", system-ui, sans-serif', '#FB7185', '#141414', 4);

  ctx.restore();
}

// One lane on either side of the arc. A clutch save takes precedence over
// ordinary ticks, including when several bearers correct the same slide.
function drawBroadcastFeedback(ctx: CanvasRenderingContext2D, state: Act3State): void {
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const alert = state.bannerMs > 0;
  const slipping = Math.abs(state.emperorOffset) > 0.62;
  const label = alert ? bannerLabel(state.bannerKind, state.isSingleActMode) : slipping
    ? (state.emperorOffset > 0 ? t('快按 − 左扶!', '− PUSH LEFT!') : t('快按 + 右扶!', '+ PUSH RIGHT!'))
    : state.isSingleActMode ? t('稳住龙轿!', 'STEADY!') : t('×2 终极护驾!', '×2 FINALE!');
  const color = alert ? state.bannerColor : slipping ? '#FF9575' : '#FFDF66';
  ctx.fillStyle = '#281525';
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(10, 4, 188, 34, 8);
  ctx.fill();
  ctx.stroke();
  ctx.font = '900 19px "Microsoft YaHei", sans-serif';
  ctx.fillStyle = color;
  ctx.fillText(label, 104, 22, 174);

  let active: FloatingCallout | undefined;
  for (const c of state.callouts) {
    if (!active || c.scale >= active.scale) active = c;
  }
  if (active) {
    const t = active.ageMs / active.durationMs;
    ctx.globalAlpha = clamp((1 - t) * 6, 0, 1);
    ctx.translate(696, 27 - 7 * t);
    ctx.font = '900 20px "Microsoft YaHei", sans-serif';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#141414';
    ctx.fillStyle = active.color;
    const text = `${calloutLabel(active.kind, active.streak)} ${active.subtext ?? ''}`;
    ctx.strokeText(text, 0, 0, 182);
    ctx.fillText(text, 0, 0, 182);
  }
  ctx.restore();
}

function drawLocalParticles(ctx: CanvasRenderingContext2D): void {
  for (let i = 0; i < localParticles.length; i++) {
    const p = localParticles[i];
    const t = clamp(p.life / p.maxLife, 0, 1);
    ctx.save();
    ctx.globalAlpha = 1 - t;
    if (p.kind === 'dust') {
      ctx.fillStyle = p.color;
      ctx.strokeStyle = 'rgba(20, 20, 20, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (p.kind === 'sweat') {
      ctx.fillStyle = p.color;
      ctx.strokeStyle = '#141414';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, p.r * 0.75, p.r * 1.25, Math.atan2(p.vy, p.vx) + Math.PI * 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      drawStarShape(ctx, p.x, p.y, p.r * (1.15 - t * 0.4), p.r * 0.45, 4, p.color, '#141414', 1.8);
    }
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// Core Act 3 Module Implementation
// ---------------------------------------------------------------------------

function createInitialState(seed: number, isSingleActMode: boolean): Act3State {
  // Reset local FX arrays cleanly when a new match/act begins
  localParticles.length = 0;
  lastSeenStrainStamp[0] = 0;
  lastSeenStrainStamp[1] = 0;
  lastSeenStrainStamp[2] = 0;
  lastSeenStrainStamp[3] = 0;
  lastSeenEjectCount = 0;
  lastSeenCoinsGrabbed = 0;
  botThinkTimersMs[0] = 280;
  botThinkTimersMs[1] = 340;
  botThinkTimersMs[2] = 390;
  botThinkTimersMs[3] = 310;
  botLastStateElapsedMs = -1;
  peerSmooth.initialized = false;
  peerSmooth.lastStateElapsedMs = -1;

  return {
    seed: seed | 0,
    rngState: ((seed | 0) ^ 0x5a3c9e21) || 7777,
    isSingleActMode,
    elapsedMs: 0,

    tiltAngle: 0,
    tiltVel: 0,
    emperorOffset: 0,
    emperorVel: 0,

    roadScroll: 0,
    runCycle: 0,
    shimmerMs: 0,
    shakeMs: 0,
    flashMs: 0,
    plopBounceMs: 0,
    bannerKind: 'start',
    bannerText: bannerLabel('start', isSingleActMode),
    bannerSubtext: t('左扶 / 右扶 · 别把朕甩出去!', 'Tilt L/R · Keep me in!'),
    bannerColor: '#FACC15',
    bannerMs: 1450,

    ejectTimerMs: 0,
    ejectDurationMs: EJECT_DURATION_MS,
    ejectDir: 1,
    ejectCount: 0,
    stampText: t('护驾失败!', 'ROYAL EJECT!'),
    stampSubtext: 'ROYAL EJECT!',
    stampOutcome: 'fail',

    survivalAccumMs: 0,
    cleanStreakSec: 0,
    maxCleanStreakSec: 0,
    coinsGrabbed: 0,
    rescuesTotal: 0,
    recordedPerfectSnap: false,
    warnCooldownMs: 0,

    nextEventMs: 4200,
    eventIndex: 0,
    activeEvent: null,
    bonus: {
      active: false,
      offset: 0.55,
      remainingMs: 0,
      ageMs: 0,
    },

    seats: [makeSeatState(), makeSeatState(), makeSeatState(), makeSeatState()],
    holds: [0, 0, 0, 0],
    lastHumanDir: 0,
    lastHumanAgeMs: 99999,

    pendingInputs: [],
    calloutSeq: 0,
    callouts: [],
  };
}

function setHold(state: Act3State, seatId: number, dir: HoldDir, _nowMs: number): void {
  if (!Number.isInteger(seatId) || seatId < 0 || seatId > 3 || (dir !== 0 && dir !== -1 && dir !== 1)) return;
  state.holds[seatId] = dir;
  state.seats[seatId].nudgeMs = 0;
}

function claimClutch(state: Act3State, seat: BearerSeatState, dir: ActionDir): boolean {
  if (seat.clutchCooldownMs > 0 || state.emperorOffset * dir >= -0.55 || state.emperorVel * dir >= -0.08) {
    return false;
  }
  seat.clutchCooldownMs = CLUTCH_COOLDOWN_MS;
  return true;
}

function applyInput(
  state: Act3State,
  seatId: SeatId,
  dir: ActionDir,
  nowMs: number
): boolean {
  const s = state.seats[seatId];
  if (!s) return false;

  // Ignore inputs during slapstick crash/parachute recovery
  if (state.ejectTimerMs > 0) return false;

  // Per-seat 160ms cooldown (guard against clock reset if nowMs jumps backward)
  const deltaNow = nowMs - s.lastInputNowMs;
  if (deltaNow >= 0 && deltaNow < INPUT_COOLDOWN_MS) {
    return false;
  }

  // Check if this corrective push qualifies as a CLUTCH SAVE before mutating velocity
  const wasClutch = claimClutch(state, s, dir);

  // Apply immediate crisp angular impulse & slight cushion jerk
  // dir = -1 (左扶): tilts left (-angle), pulling Emperor back left or toward left bonus
  // dir = +1 (右扶): tilts right (+angle), pulling Emperor right or toward right bonus
  state.tiltVel = clamp(state.tiltVel + dir * 0.64, -3.4, 3.4);
  state.tiltAngle = clamp(state.tiltAngle + dir * 0.032, -MAX_TILT_ANGLE, MAX_TILT_ANGLE);
  state.emperorVel = clamp(state.emperorVel + dir * 0.14, -3.0, 3.0);

  // Stamp bearer feedback
  s.lastInputNowMs = nowMs;
  s.lastDir = dir;
  s.lastDirAgeMs = 0;
  s.strainMs = 380;
  s.pressCount += 1;

  if (state.pendingInputs.length < 8) {
    state.pendingInputs.push({ seatId, dir, wasClutch });
  }

  return true;
}

function tickHost(state: Act3State, dtMs: number, ctx: ActContext): void {
  const totalMs = clamp(dtMs, 0, 260);
  if (totalMs <= 0) return;
  const substeps = Math.max(1, Math.ceil(totalMs / 40));
  const stepMs = totalMs / substeps;
  for (let s = 0; s < substeps; s++) {
    stepHostSubstep(state, stepMs, ctx);
  }
}

function stepHostSubstep(state: Act3State, clampedDtMs: number, ctx: ActContext): void {
  const dt = clampedDtMs / 1000;

  state.elapsedMs += clampedDtMs;

  // Tick visual & per-seat timers
  if (state.shimmerMs > 0) state.shimmerMs = Math.max(0, state.shimmerMs - clampedDtMs);
  if (state.shakeMs > 0) state.shakeMs = Math.max(0, state.shakeMs - clampedDtMs);
  if (state.flashMs > 0) state.flashMs = Math.max(0, state.flashMs - clampedDtMs);
  if (state.plopBounceMs > 0) state.plopBounceMs = Math.max(0, state.plopBounceMs - clampedDtMs);
  if (state.bannerMs > 0) state.bannerMs = Math.max(0, state.bannerMs - clampedDtMs);
  if (state.warnCooldownMs > 0) state.warnCooldownMs = Math.max(0, state.warnCooldownMs - clampedDtMs);
  state.lastHumanAgeMs = Math.min(99999, state.lastHumanAgeMs + clampedDtMs);

  let steering = 0;
  for (let i = 0; i < 4; i++) {
    const s = state.seats[i];
    s.lastDirAgeMs = Math.min(99999, s.lastDirAgeMs + clampedDtMs);
    if (s.strainMs > 0) s.strainMs = Math.max(0, s.strainMs - clampedDtMs);
    if (s.clutchCooldownMs > 0) s.clutchCooldownMs = Math.max(0, s.clutchCooldownMs - clampedDtMs);
    const dir = state.holds[i];
    if (!dir) continue;
    const bot = ctx.seats[i]?.isBot;
    // Only bot nudges expire. A human hold lasts until its matching release,
    // including a release received while the Emperor is in the air.
    let fraction = 1;
    if (s.nudgeMs > 0) {
      fraction = Math.min(1, s.nudgeMs / clampedDtMs);
      s.nudgeMs = Math.max(0, s.nudgeMs - clampedDtMs);
      if (!bot || !s.nudgeMs || state.ejectTimerMs > 0) setHold(state, i, 0, state.elapsedMs);
      if (!bot) continue;
    }
    if (state.ejectTimerMs > 0) continue;
    steering += dir * fraction;
    s.lastDir = dir;
    s.lastDirAgeMs = 0;
    s.strainMs = Math.max(s.strainMs, 290);
    if (!bot) {
      state.lastHumanDir = dir;
      state.lastHumanAgeMs = 0;
    }
    if (claimClutch(state, s, dir)) {
      state.pendingInputs.push({ seatId: i as SeatId, dir, wasClutch: true });
    }
  }

  // Age floating comic callouts
  for (let i = state.callouts.length - 1; i >= 0; i--) {
    state.callouts[i].ageMs += clampedDtMs;
    if (state.callouts[i].ageMs >= state.callouts[i].durationMs) {
      state.callouts.splice(i, 1);
    }
  }

  // Drain pending inputs (SFX, human copycat tracking, and Clutch Save rewards!)
  if (state.pendingInputs.length > 0) {
    for (const rec of state.pendingInputs) {
      const meta = getSeatSafe(ctx.seats, rec.seatId);
      if (!meta.isBot) {
        state.lastHumanDir = rec.dir;
        state.lastHumanAgeMs = 0;
      }

      // Director already fires 'tilt' on human input; emit a subtle wood rattle for bots only
      if (meta.isBot) {
        ctx.emitSfx({ type: 'tilt', intensity: 0.32 });
      }

      if (rec.wasClutch) {
        const pts = reward(state, 'clutch');
        ctx.addScore(rec.seatId, pts, 'rescueCount');
        state.rescuesTotal += 1;
        state.shimmerMs = Math.max(state.shimmerMs, 360);
        ctx.emitSfx({ type: 'perfect', intensity: 0.75 });
        pushCallout(
          state,
          'clutch',
          `+${pts}`,
          meta.color,
          PIVOT_X + clamp(state.emperorOffset * 80, -140, 140),
          156,
          1.12,
          1150
        );
      }
    }
    state.pendingInputs.length = 0;
  }

  const eventTorque = tickRoadEvents(state, clampedDtMs, ctx);

  // --- HANDLE ROYAL EJECT CRASH & PARACHUTE RECOVERY (1.35s) ---
  if (state.ejectTimerMs > 0) {
    state.ejectTimerMs = Math.max(0, state.ejectTimerMs - clampedDtMs);
    // Bearers skid to a halt during crash, then resume trotting near recovery
    const p = 1 - state.ejectTimerMs / Math.max(1, state.ejectDurationMs);
    if (p > 0.72) {
      state.tiltAngle *= Math.pow(0.06, dt);
      state.tiltVel = 0;
      state.roadScroll += 160 * dt;
      state.runCycle += 10 * dt;
    } else {
      state.roadScroll += (1 - p) * 90 * dt;
    }

    if (state.ejectTimerMs <= 0) {
      // Plop! Emperor lands safely back onto the cushion — run continues immediately!
      state.tiltAngle = 0;
      state.tiltVel = 0;
      state.emperorOffset = 0;
      state.emperorVel = 0;
      state.plopBounceMs = 340;
      state.survivalAccumMs = 0;
      for (let i = 0; i < 4; i++) {
        state.seats[i].guilty = false;
      }
      ctx.emitSfx({ type: 'tilt', intensity: 0.6 });
      setBanner(state, 'back', 'BACK ON CUSHION!', '#34D399', 850);
    }
    return;
  }

  // --- ACTIVE RUNNING & COLLECTIVE OVER-CORRECTION PHYSICS ---
  const speedScale = 1 + Math.abs(state.tiltAngle) * 0.65;
  state.roadScroll += 295 * speedScale * dt;
  state.runCycle += 15.5 * speedScale * dt;

  // Clean 1D Palanquin Angular Dynamics + Emperor Weight Feedback
  const restoringSpring = -state.tiltAngle * 2.12;
  const angularDamping = -state.tiltVel * 2.38;
  const chubbyWeightTorque = state.emperorOffset * 0.58;
  // A sustained press delivers about three tap impulses per second. Opposing
  // hands cancel before the extra braking torque is applied.
  const counter = steering * state.tiltVel < 0;
  const holdTorque = steering * (counter ? 2.62 : 1.96);
  const tiltAcc = restoringSpring + angularDamping + chubbyWeightTorque + eventTorque + holdTorque;

  state.tiltVel = clamp(state.tiltVel + tiltAcc * dt, -3.4, 3.4);
  state.tiltAngle += state.tiltVel * dt;
  if (state.tiltAngle > MAX_TILT_ANGLE) {
    state.tiltAngle = MAX_TILT_ANGLE;
    if (state.tiltVel > 0) state.tiltVel *= -0.25;
  } else if (state.tiltAngle < -MAX_TILT_ANGLE) {
    state.tiltAngle = -MAX_TILT_ANGLE;
    if (state.tiltVel < 0) state.tiltVel *= -0.25;
  }

  // Emperor Cushion Sliding Dynamics: sin(tiltAngle) * gravity + inertia, damped gently at center
  const gravitySlide = Math.sin(state.tiltAngle) * 2.75;
  const cushionFriction = -state.emperorVel * 1.34;
  const centerDish = -state.emperorOffset * 0.30;
  const empAcc = gravitySlide + cushionFriction + centerDish + steering * 0.42;

  state.emperorVel = clamp(state.emperorVel + empAcc * dt, -3.0, 3.0);
  state.emperorOffset += state.emperorVel * dt;

  // Check Danger Warning SFX
  if (
    (Math.abs(state.emperorOffset) > 0.72 || Math.abs(state.tiltAngle) > 0.48) &&
    state.warnCooldownMs <= 0
  ) {
    state.warnCooldownMs = 680;
    ctx.emitSfx({ type: 'warn', intensity: 0.7 });
  }

  // Only a deliberate push toward the gold can collect it. The arc star marks
  // the pickup lane, and a catch consumes this drop for the entire team.
  if (state.bonus.active && Math.abs(state.emperorOffset - state.bonus.offset) < 0.23) {
    const grabSide = Math.sign(state.bonus.offset);
    const creditMs = Math.min(BONUS_CREDIT_WINDOW_MS, TELEGRAPH_MS + state.bonus.ageMs);
    const winners = state.seats.map((_, i) => i as SeatId).filter(id =>
      state.seats[id].lastDir === grabSide && state.seats[id].lastDirAgeMs <= creditMs);
    if (winners.length) {
      const pts = reward(state, 'gold');
      for (const id of winners) ctx.addScore(id, pts, 'bigCount');
      state.bonus.active = false;
      state.activeEvent = null;
      state.coinsGrabbed++;
      state.shimmerMs = 480;
      state.shakeMs = Math.max(state.shakeMs, 190);
      ctx.emitSfx({ type: 'perfect', intensity: 1 });
      pushCallout(state, 'gold', `+${pts}!`, '#FFDD32', PIVOT_X + grabSide * 260, 185, 1.3, 1200);
    }
  }

  // --- CHECK ROYAL EJECT ACCIDENT (|emperorOffset| >= 1.0) ---
  if (Math.abs(state.emperorOffset) >= 1.0) {
    const ejectDir: ActionDir = state.emperorOffset >= 0 ? 1 : -1;
    state.emperorOffset = ejectDir * 1.02;
    state.ejectDir = ejectDir;
    state.ejectTimerMs = EJECT_DURATION_MS;
    state.ejectDurationMs = EJECT_DURATION_MS;
    state.ejectCount += 1;
    state.cleanStreakSec = 0;
    state.survivalAccumMs = 0;
    state.shakeMs = 540;
    state.flashMs = 190;
    state.stampText = t('护驾失败!', 'ROYAL EJECT!');
    state.stampSubtext = 'ROYAL EJECT!';
    state.stampOutcome = 'fail';

    ctx.emitSfx({ type: 'eject', intensity: 1.0 });

    // Guilty vs Innocent judgment: whoever pressed in the SAME direction as eject within last 0.9s!
    const culpritNames: string[] = [];
    for (let i = 0; i < 4; i++) {
      const sid = i as SeatId;
      const s = state.seats[i];
      const isGuilty = s.lastDir === ejectDir && s.lastDirAgeMs <= GUILT_WINDOW_MS;
      s.guilty = isGuilty;
      if (isGuilty) {
        ctx.addScore(sid, -15, 'failCount');
        culpritNames.push(getSeatSafe(ctx.seats, sid).name);
      } else {
        ctx.addScore(sid, 5);
      }
    }

    const caption = ejectCaption(ejectDir, culpritNames);

    setBanner(state, 'eject', caption, '#EF4444', 1350);
    pushCallout(
      state,
      'eject',
      culpritNames.length > 0 ? `${culpritNames[0]} -15` : undefined,
      '#EF4444',
      PIVOT_X,
      142,
      1.25,
      1300
    );

    // Record high-drama peak-ejection snapshot for the 3-Act Broadcast Highlight Reel!
    ctx.recordSnapshot({
      act: 3,
      roundIndex: state.ejectCount,
      outcome: 'fail',
      dramaScore: 92 + Math.min(8, state.ejectCount * 2),
      stampText: t('护驾失败!', 'ROYAL EJECT!'),
      caption,
      stateCopy: cloneStateForSnapshot(state, {
        tiltAngle: ejectDir * Math.max(0.54, Math.abs(state.tiltAngle)),
        ejectTimerMs: Math.round(EJECT_DURATION_MS * 0.58),
        snapshotEjectProgress: 0.42,
        stampText: t('护驾失败!', 'ROYAL EJECT!'),
        stampSubtext: 'ROYAL EJECT!',
        stampOutcome: 'fail',
      }),
      seatsCopy: cloneSeats(ctx.seats),
    });
    return;
  }

  // --- CONTINUOUS SURVIVAL & STYLE TICKS (every 1.0s while Emperor stays aboard) ---
  state.survivalAccumMs += clampedDtMs;
  if (state.survivalAccumMs >= 1000) {
    state.survivalAccumMs -= 1000;

    if (Math.abs(state.emperorOffset) < 0.45) {
      state.cleanStreakSec += 1;
      state.maxCleanStreakSec = Math.max(state.maxCleanStreakSec, state.cleanStreakSec);
      state.shimmerMs = 460;

      const milestone = state.cleanStreakSec === 5 || state.cleanStreakSec === 10;
      const pts = reward(state, 'balance') + (milestone ? reward(state, 'streak') : 0);
      let anyActive = false;
      for (let i = 0; i < 4; i++) {
        if (state.seats[i].lastDirAgeMs <= ACTIVE_PARTICIPANT_WINDOW_MS) {
          anyActive = true;
          break;
        }
      }

      for (let i = 0; i < 4; i++) {
        const isActive =
          state.seats[i].lastDirAgeMs <= ACTIVE_PARTICIPANT_WINDOW_MS ||
          !anyActive ||
          state.elapsedMs < 2500;
        if (isActive) {
          ctx.addScore(i as SeatId, pts, milestone ? 'perfectCount' : undefined);
        }
      }

      pushCallout(
        state,
        'steady',
        `+${pts}`,
        '#34D399',
        PIVOT_X,
        158,
        0.96,
        900
      );

      // Record celebratory snapshot on a clean 5-second streak!
      if (state.cleanStreakSec >= 5 && !state.recordedPerfectSnap) {
        state.recordedPerfectSnap = true;
        ctx.emitSfx({ type: 'fanfare', intensity: 0.7 });
        ctx.recordSnapshot({
          act: 3,
          roundIndex: Math.max(1, state.ejectCount + 1),
          outcome: 'perfect',
          dramaScore: 76 + Math.min(12, state.cleanStreakSec),
          stampText: t('完美护驾!', 'ROYAL GUARD!'),
          caption: streakCaption(state.cleanStreakSec),
          stateCopy: cloneStateForSnapshot(state, {
            ejectTimerMs: 0,
            snapshotEjectProgress: undefined,
            shimmerMs: 460,
            stampText: t('完美护驾!', 'ROYAL GUARD!'),
            stampSubtext: 'ROYAL ESCORT!',
            stampOutcome: 'perfect',
          }),
          seatsCopy: cloneSeats(ctx.seats),
        });
      }
    } else {
      state.cleanStreakSec = 0;
    }
  }
}

function botDecide(
  state: Act3State,
  seat: SeatMeta,
  dtMs: number,
  nowMs: number
): ActionDir | 0 {
  if (state.ejectTimerMs > 0) return 0;

  // Reset timers cleanly on fresh match
  if (state.elapsedMs < botLastStateElapsedMs) {
    botThinkTimersMs[0] = 280;
    botThinkTimersMs[1] = 340;
    botThinkTimersMs[2] = 390;
    botThinkTimersMs[3] = 310;
  }
  botLastStateElapsedMs = state.elapsedMs;

  const sid = seat.seatId;
  botThinkTimersMs[sid] -= clamp(dtMs, 0, 100);
  if (botThinkTimersMs[sid] > 0) return 0;

  const persona =
    seat.botPersona ?? (['honest', 'greedy', 'copycat'] as const)[sid % 3];

  // Realistic ~280-480ms human reaction delay creates natural hilarious collective over-correction!
  const jitter = ((state.elapsedMs * 13 + sid * 97 + Math.round(state.roadScroll)) % 200);
  if (persona === 'honest') {
    botThinkTimersMs[sid] = 280 + jitter; // 280..480ms
  } else if (persona === 'greedy') {
    botThinkTimersMs[sid] = 250 + Math.round(jitter * 0.9); // 250..430ms
  } else {
    botThinkTimersMs[sid] = 260 + jitter; // 260..460ms
  }

  const offset = state.emperorOffset;
  const predictedOffset = offset + state.emperorVel * 0.38 + state.tiltAngle * 0.46 + state.tiltVel * 0.1;
  const nudge = (dir: ActionDir, duration: number): HoldDir => {
    setHold(state, sid, dir, nowMs);
    state.seats[sid].nudgeMs = duration;
    return 0;
  };

  // 1. GREEDY BOT: chases off-center royal gold ingots even when tilt is risky!
  if (persona === 'greedy') {
    if (Math.abs(offset) > 0.78) {
      return offset > 0 ? -1 : 1;
    }
    if (state.bonus.active) {
      const diff = state.bonus.offset - offset;
      if (Math.abs(diff) > 0.12) {
        return nudge(diff > 0 ? 1 : -1, 235);
      }
    }
    if (Math.abs(predictedOffset) > 0.38) {
      return nudge(predictedOffset > 0 ? -1 : 1, 170);
    }
    return 0;
  }

  // 2. COPYCAT BOT: piles onto the last human's tilt direction causing comedy whipsaw!
  if (persona === 'copycat') {
    if (state.lastHumanDir !== 0 && state.lastHumanAgeMs < 760) {
      // ~68% chance to mimic the human's push (deterministic hash so zero flicker)
      const h = (Math.floor(state.elapsedMs / 180) + sid * 31) % 10;
      if (h < 7) {
        return nudge(state.lastHumanDir, 140);
      }
    }
    if (Math.abs(predictedOffset) > 0.42) {
      return nudge(predictedOffset > 0 ? -1 : 1, 175);
    }
    return 0;
  }

  // Brake early, saving the instant kick for a genuine runaway slide.
  if (Math.abs(predictedOffset) > 0.21) {
    const dir = predictedOffset > 0 ? -1 : 1;
    return Math.abs(predictedOffset) > 0.62 ? dir : nudge(dir, 185);
  }

  return 0;
}

function getHudInfo(state: Act3State, _mySeatId?: SeatId): ActHudInfo {
  const absOff = Math.abs(state.emperorOffset);
  const absTilt = Math.abs(state.tiltAngle);
  const isEjecting = state.ejectTimerMs > 0;
  const danger = isEjecting || absOff > 0.56 || absTilt > DANGER_TILT_ANGLE;
  const rescueOnly = !isEjecting && absOff > 0.60;

  // Both the tap impulse and sustained steering add velocity in the input direction.
  let suggestedDir: HoldDir = 0;
  let guideHint: string | undefined;
  if (!isEjecting) {
    if (absOff > 0.22) {
      suggestedDir = state.emperorOffset < 0 ? 1 : -1;
      guideHint = suggestedDir === 1 ? t('按 + 往右扶稳!', 'Press + to Push Right!') : t('按 − 往左扶稳!', 'Press − to Push Left!');
    } else if (state.elapsedMs < 3000) {
      guideHint = t('轻按左右保持平衡', 'Tap − / + to Balance');
    }
  }

  let statusText = t('左扶 / 右扶 · 稳住龙轿!', 'TILT L/R · STEADY!');
  if (isEjecting) {
    statusText = t('护驾失败！皇上御驾升空！', 'ROYAL EJECT!');
  } else if (rescueOnly) {
    statusText = state.emperorOffset > 0 ? t('危险！快按【− 左扶】救驾！', 'DANGER! − LEFT!') : t('危险！快按【+ 右扶】救驾！', 'DANGER! + RIGHT!');
  } else if (state.activeEvent && state.activeEvent.telegraphMs > 0) {
    statusText = `⚠ ${t(state.activeEvent.labelZh, state.activeEvent.labelEn)}`;
  } else if (state.bonus.active) {
    statusText = goldPointer(state.bonus.offset);
  } else if (state.activeEvent?.kind === 'crosswind') {
    statusText = state.activeEvent.dir > 0 ? t('>>> 强横风 >>>', '>>> GALE >>>') : t('<<< 强横风 <<<', '<<< GALE <<<');
  } else if (state.cleanStreakSec >= 3) {
    statusText = t(`完美护驾 ${state.cleanStreakSec}s！皇上龙颜大悦！`, `ROYAL GUARD! ${state.cleanStreakSec}s`);
  }

  const countdownText = isEjecting
    ? t('护驾失败!', 'ROYAL EJECT!')
    : state.cleanStreakSec >= 2
      ? `${t('稳住', 'STEADY')} ${state.cleanStreakSec}s`
      : state.isSingleActMode
        ? t('护驾中', 'ON GUARD')
        : '×2 FINALE';

  return {
    suggestedDir,
    guideHint,
    meterRatio: clamp(isEjecting ? 1 : Math.max(absOff, absTilt / MAX_TILT_ANGLE), 0, 1),
    meterLabel: state.isSingleActMode ? t('平衡危险度', 'TILT RISK') : t('×2 平衡危险度', '×2 TILT RISK'),
    danger,
    rescueOnly,
    countdownText,
    statusText,
  };
}

function renderSceneCore(
  ctx2d: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: Act3State,
  seats: SeatMeta[],
  mySeatId: SeatId,
  dtMs: number,
  elapsedMs: number,
  assets: AssetBundle,
  quality: 'main' | 'mini',
  isSnapshot: boolean
): void {
  if (w <= 0 || h <= 0) return;

  const isMini = quality === 'mini';
  const live = !isMini && !isSnapshot;
  const isStandby = !isSnapshot && state.elapsedMs === 0;
  // The automated preview has a bot in the director's local seat.
  const locator = playerLocator(live && !seats[mySeatId]?.isBot, state.elapsedMs, elapsedMs, w, h);

  // Give standby side-monitor CAM 3 a lively animated sway even before Act 3 begins at 40s!
  let effectiveTilt: number;
  let effectiveOffset: number;
  let effectiveRoadScroll: number;
  let effectiveRunCycle: number;

  if (isStandby) {
    effectiveTilt = Math.sin(elapsedMs * 0.0042) * 0.28;
    effectiveOffset = Math.sin(elapsedMs * 0.0042 - 0.6) * 0.58;
    effectiveRoadScroll = elapsedMs * 0.26;
    effectiveRunCycle = elapsedMs * 0.015;
  } else if (!isSnapshot && !isMini) {
    const dtSec = clamp(dtMs, 0, 50) / 1000;
    const isPeerFrame = peerSmooth.initialized && state.elapsedMs === peerSmooth.lastStateElapsedMs;
    const resetSmooth =
      !peerSmooth.initialized ||
      state.elapsedMs < peerSmooth.lastStateElapsedMs ||
      Math.abs(state.emperorOffset - peerSmooth.emperorOffset) > 0.65;

    if (resetSmooth) {
      peerSmooth.initialized = true;
      peerSmooth.tiltAngle = state.tiltAngle;
      peerSmooth.emperorOffset = state.emperorOffset;
      peerSmooth.roadScroll = state.roadScroll;
      peerSmooth.runCycle = state.runCycle;
    } else if (isPeerFrame) {
      // Smoothly advance between 15Hz host state broadcasts on non-host peer tabs!
      const alpha = 1 - Math.exp(-18 * dtSec);
      peerSmooth.tiltAngle += (state.tiltAngle - peerSmooth.tiltAngle) * alpha;
      peerSmooth.emperorOffset += (state.emperorOffset - peerSmooth.emperorOffset) * alpha;
      if (state.ejectTimerMs <= 0) {
        const sp = 1 + Math.abs(peerSmooth.tiltAngle) * 0.65;
        peerSmooth.roadScroll += 295 * sp * dtSec;
        peerSmooth.runCycle += 15.5 * sp * dtSec;
      }
    } else {
      // Host or fresh synced frame: gently catch up scroll/runCycle while locking crisp tilt/offset
      const alpha = 1 - Math.exp(-28 * dtSec);
      peerSmooth.tiltAngle += (state.tiltAngle - peerSmooth.tiltAngle) * alpha;
      peerSmooth.emperorOffset += (state.emperorOffset - peerSmooth.emperorOffset) * alpha;
      peerSmooth.roadScroll = state.roadScroll;
      peerSmooth.runCycle = state.runCycle;
    }
    peerSmooth.lastStateElapsedMs = state.elapsedMs;

    effectiveTilt = peerSmooth.tiltAngle;
    effectiveOffset = peerSmooth.emperorOffset;
    effectiveRoadScroll = peerSmooth.roadScroll;
    effectiveRunCycle = peerSmooth.runCycle;
  } else {
    effectiveTilt = state.tiltAngle;
    effectiveOffset = state.emperorOffset;
    effectiveRoadScroll = state.roadScroll;
    effectiveRunCycle = state.runCycle;
  }

  if (!isSnapshot) {
    updateLocalParticles(dtMs, state, seats, !isMini);
  }

  // Fit 800x500 logical stage cleanly into ANY aspect ratio (16:9 PC, 1:1/4:3 mobile, mini monitor)
  const scale = Math.min(w / STAGE_W, h / STAGE_H);
  const coverScale = Math.max(w / STAGE_W, h / STAGE_H);
  const offsetX = (w - STAGE_W * scale) * 0.5;
  const offsetY = (h - STAGE_H * scale) * 0.5;

  // Screen shake on road bump or ROYAL EJECT!
  let shakeX = 0;
  let shakeY = 0;
  if (!isSnapshot && state.shakeMs > 0) {
    const mag = (state.shakeMs / 540) * (isMini ? 4 : 11);
    shakeX = Math.sin(elapsedMs * 0.095) * mag;
    shakeY = Math.cos(elapsedMs * 0.13) * mag * 0.7;
  }

  ctx2d.save();

  // Fill entire viewport cleanly with cover-scaled scrolling background (zero ugly letterbox bars!)
  ctx2d.save();
  const bgOffsetX = (w - STAGE_W * coverScale) * 0.5;
  const bgOffsetY = (h - STAGE_H * coverScale) * 0.5;
  ctx2d.translate(bgOffsetX, bgOffsetY);
  ctx2d.scale(coverScale, coverScale);
  drawScrollingBackground(ctx2d, assets, effectiveRoadScroll, isMini);
  ctx2d.restore();
  drawBackdropVeil(ctx2d, w, h, isMini);

  // Main foreground stage transform
  const ev = live ? state.activeEvent : null;
  ctx2d.save();
  ctx2d.translate(offsetX + shakeX, offsetY + shakeY);
  ctx2d.scale(scale, scale);

  // Comic radial action speed lines when tilting hard or ejecting!
  const speedIntensity =
    state.ejectTimerMs > 0 || state.snapshotEjectProgress !== undefined
      ? 1.0
      : clamp((Math.abs(effectiveOffset) - 0.38) * 1.4 + (Math.abs(effectiveTilt) - 0.25) * 1.1, 0, 0.9);
  if (!isMini) drawComicSpeedLines(ctx2d, isSnapshot ? Math.max(0.57, speedIntensity) : speedIntensity,
    elapsedMs, state.ejectTimerMs > 0 || state.snapshotEjectProgress !== undefined);

  // Project the physical tilt onto the picture plane. A soft limit keeps the
  // long poles reachable without changing steering, slide or ejection physics.
  const poseTilt = Math.atan(0.46 * Math.tanh(effectiveTilt / 0.46));
  const stride = effectiveRunCycle + (state.ejectTimerMs > 0
    ? (state.ejectDurationMs - state.ejectTimerMs) * 0.016 : 0);
  // Give the whole rig a sharp sideways recoil, preserving both wrist sockets.
  let recoilX = 0;
  if (ev?.kind === 'sneeze' && !ev.telegraphMs) {
    const t = ev.impactAgeMs / BLAST_MS;
    recoilX = ev.dir * 38 * Math.sin(t * Math.PI * 2) * (1 - t) ** 2;
    ctx2d.translate(recoilX, 0);
  }
  drawCarryingPoles(ctx2d, poseTilt);
  drawSedanAndEmperor(ctx2d, state, poseTilt, effectiveOffset, assets, isMini || isSnapshot);
  if (live) drawLocalParticles(ctx2d);
  // Back row first. All heads sit in front of the carrying shafts.
  let playerHead: ReturnType<typeof drawBearer> | undefined;
  for (const slot of BEARER_SLOTS) {
    const head = drawBearer(ctx2d, slot, getSeatSafe(seats, slot.seatId), state.seats[slot.seatId],
      state, poseTilt, stride, assets, isMini);
    if (slot.seatId === mySeatId) playerHead = head;
  }
  if (ev?.kind === 'banana') drawBanana(ctx2d, ev, elapsedMs, !!locator);
  if (ev?.kind === 'sneeze') drawRoyalSneeze(ctx2d, ev, elapsedMs, poseTilt, effectiveOffset);
  if (ev?.kind === 'gold_ingot') drawRoyalGold(ctx2d, state, ev, elapsedMs);
  drawEjectedEmperorAndCrown(ctx2d, state, assets, isMini);

  // Stamps occupy the road between the two pairs, leaving the faces clear.
  if (live) {
    // Crimson Variety-Show Stamp slam during ROYAL EJECT!
    if (state.ejectTimerMs > 0) {
      const p = 1 - state.ejectTimerMs / Math.max(1, state.ejectDurationMs);
      if (p >= 0.06 && p <= 0.88) {
        drawVarietyStamp(
          ctx2d,
          t('护驾失败!', 'ROYAL EJECT!'),
          state.stampSubtext,
          state.stampOutcome,
          (p - 0.06) / 0.82,
          STAGE_W * 0.5,
          STAGE_H - 83,
          0.82
        );
      }
    }
  }

  // Snapshot Mode: bold crisp stamp in lower-center/corner!
  if (isSnapshot) {
    drawVarietyStamp(
      ctx2d,
      state.stampText || (state.ejectTimerMs > 0 ? t('护驾失败!', 'ROYAL EJECT!') : t('完美护驾!', 'ROYAL GUARD!')),
      state.stampSubtext || (state.ejectTimerMs > 0 ? 'ROYAL EJECT!' : 'ROYAL ESCORT!'),
      state.stampOutcome || (state.ejectTimerMs > 0 ? 'fail' : 'perfect'),
      0.55,
      STAGE_W * 0.5,
      STAGE_H - 80,
      0.9
    );
  }

  ctx2d.restore();

  if (ev?.kind === 'crosswind') drawGale(ctx2d, w, h, ev, elapsedMs);

  if (live) {
    ctx2d.save();
    ctx2d.translate(offsetX, offsetY);
    ctx2d.scale(scale, scale);
    for (const slot of BEARER_SLOTS) {
      drawBearerPill(ctx2d, slot, getSeatSafe(seats, slot.seatId), state, slot.seatId === mySeatId);
    }
    const pickup = state.callouts.find(c => c.kind === 'gold');
    if (pickup) {
      const p = pickup.ageMs / pickup.durationMs;
      ctx2d.globalAlpha = Math.min(1, (1 - p) * 4);
      drawStarShape(ctx2d, pickup.x, pickup.y - 40 * p, 85, 54, 11, '#ffdc28', '#141414', 5);
      drawOutlinedText(ctx2d, pickup.subtext!, pickup.x, pickup.y - 40 * p,
        '1000 47px "Arial Black", sans-serif', '#ec1329', '#fffbe3', 7);
    }
    ctx2d.restore();

    // One safe horizontal band. A large warning takes the left 448 units
    // and the arc (including both arrow tips) fits in the remaining 352.
    ctx2d.save();
    const hudScale = Math.min(w / STAGE_W, h / 430);
    ctx2d.translate((w - STAGE_W * hudScale) / 2, topSafeY + 2);
    ctx2d.scale(hudScale, hudScale);
    if (ev && (ev.telegraphMs > 0 || ev.kind === 'crosswind')) {
      drawRoadWarning(ctx2d, ev, elapsedMs);
      ctx2d.translate(624, 7);
      ctx2d.scale(0.88, 0.88);
      ctx2d.translate(-PIVOT_X, 0);
      drawBalanceArcGauge(ctx2d, state, effectiveOffset, elapsedMs);
    } else if (state.ejectTimerMs <= 0) {
      drawBalanceArcGauge(ctx2d, state, effectiveOffset, elapsedMs);
      drawBroadcastFeedback(ctx2d, state);
    }
    ctx2d.restore();
    if (locator && playerHead) {
      drawPlayerLocator(ctx2d, locator, offsetX + shakeX + (playerHead.x + recoilX) * scale,
        offsetY + shakeY + playerHead.top * scale, topSafeY + 2 + 66 * hudScale);
    }
  }

  // Crash camera flash overlay
  if (!isSnapshot && state.flashMs > 0) {
    ctx2d.fillStyle = `rgba(255, 250, 220, ${clamp(state.flashMs / 190, 0, 1) * 0.65})`;
    ctx2d.fillRect(0, 0, w, h);
  }

  ctx2d.restore();
}

function render(
  ctx2d: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: Act3State,
  seats: SeatMeta[],
  mySeatId: SeatId,
  dtMs: number,
  elapsedMs: number,
  assets: AssetBundle,
  quality: 'main' | 'mini'
): void {
  renderSceneCore(ctx2d, w, h, state, seats, mySeatId, dtMs, elapsedMs, assets, quality, false);
}

function renderSnapshot(
  ctx2d: CanvasRenderingContext2D,
  w: number,
  h: number,
  snap: ActSnapshot,
  assets: AssetBundle
): void {
  const base = createInitialState(303, false);
  const raw = snap.stateCopy as Partial<Act3State> | undefined;

  const snapState: Act3State = {
    ...base,
    ...raw,
    seats: raw?.seats
      ? [
          { ...makeSeatState(), ...raw.seats[0] },
          { ...makeSeatState(), ...raw.seats[1] },
          { ...makeSeatState(), ...raw.seats[2] },
          { ...makeSeatState(), ...raw.seats[3] },
        ]
      : base.seats,
    bonus: raw?.bonus ? { ...base.bonus, ...raw.bonus } : base.bonus,
    activeEvent: null,
    callouts: [],
    stampText: snap.outcome === 'safe' ? snap.stampText : snap.outcome === 'fail' ? t('护驾失败!', 'ROYAL EJECT!') : t('完美护驾!', 'ROYAL GUARD!'),
    stampSubtext:
      raw?.stampSubtext || (snap.outcome === 'fail' ? 'ROYAL EJECT!' : 'ROYAL ESCORT!'),
    stampOutcome: snap.outcome,
  };

  if (raw?.seats && !Object.isFrozen(snap)) {
    if (snap.outcome === 'fail') {
      const names = snapState.seats.flatMap((seat, i) => seat.guilty ? [getSeatSafe(snap.seatsCopy, i as SeatId).name] : []);
      snap.caption = ejectCaption(snapState.ejectDir, names);
    } else if (snap.outcome === 'perfect') {
      snap.caption = streakCaption(snapState.cleanStreakSec);
    }
  }

  renderSceneCore(
    ctx2d,
    w,
    h,
    snapState,
    snap.seatsCopy ?? [],
    0,
    0,
    snapState.elapsedMs || 4200,
    assets,
    'main',
    true
  );
}

export const act3Sedan = {
  id: 3,
  camLabel: 'STUDIO CAM 3',
  get titleZh() { return t('朕要滑下去了！', 'Your Majesty Is Sliding!'); },
  titleEn: 'Your Majesty Is Sliding!',
  get verbCardZh() { return t('左扶 / 右扶 · ×2 终极护驾!', 'TILT LEFT / RIGHT · ×2 FINALE!'); },
  verbCardEn: 'TILT LEFT / RIGHT · ×2 FINALE!',
  get minusLabel() { return t('左扶', 'LEFT'); },
  get plusLabel() { return t('右扶', 'RIGHT'); },
  get quickChats(): ActModule['quickChats'] {
    return [t('救驾！！！', 'Save him!!'), t('谁往那边猛抬轿?!', 'Who tilted?!'), t('别贪金元宝！', 'Skip the gold!'), t('皇上飞上天了哈哈', 'He flew! LOL')];
  },
  createInitialState,
  applyInput,
  setHold,
  tickHost,
  botDecide,
  getHudInfo,
  render,
  renderSnapshot,
} satisfies ActModule<Act3State>;
