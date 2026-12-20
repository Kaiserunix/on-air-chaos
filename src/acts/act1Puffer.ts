import type {
  ActContext,
  ActHudInfo,
  ActModule,
  ActSnapshot,
  ActionDir,
  AssetBundle,
  AvatarStyle,
  SeatId,
  SeatMeta,
} from '../engine/types';
import { getLang, t } from '../engine/i18n';

export type PufferSize = 1 | 2 | 3;
export type ShotPhase = 'adjust' | 'rescue' | 'reveal';
export type MidEventType = 'none' | 'spotlight' | 'ac_sneeze' | 'principal' | 'zoom_crop';
export type ShotOutcome = 'none' | 'safe' | 'perfect' | 'fail';

interface ShotSpec {
  baseCapacity: number;
  durationMs: number;
  isFinal: boolean;
  event: MidEventType;
  eventWarnMs: number;
  eventTriggerMs: number;
}

export interface Act1State {
  isPreview?: boolean;
  seed: number;
  isSingleActMode: boolean;
  shotIndex: number;
  totalShots: number;
  shotElapsedMs: number;
  shotDurationMs: number;
  phase: ShotPhase;

  baseCapacity: number;
  capacity: number;
  isFinalShot: boolean;

  eventType: MidEventType;
  eventWarning: boolean;
  eventTriggered: boolean;
  eventWarnAtMs: number;
  eventTriggerAtMs: number;
  spotlightSeat: SeatId;
  sneezeSeats: SeatId[];

  sizes: [PufferSize, PufferSize, PufferSize, PufferSize];
  lastInputMs: [number, number, number, number];
  lastActorSeat: SeatId | -1;
  lastActorDir: ActionDir | 0;
  lastActorAtMs: number;

  rescuedSeats: [boolean, boolean, boolean, boolean];
  wasOverloadedInRescue: boolean;

  outcome: ShotOutcome;
  shotScores: [number, number, number, number];
  squishedSeats: [boolean, boolean, boolean, boolean];
  stampText: string;
  captionText: string;
  shutterCount: number;

  simNowMs: number;
  rngState: number;
  creakWarned: boolean;
  rescueWarned: boolean;
  pendingSfx: Array<'puff' | 'deflate'>;

  botThinkRemainMs: [number, number, number, number];
  botMemoryActorAtMs: [number, number, number, number];
}

interface Act1SnapshotCopy {
  shotIndex: number;
  totalShots: number;
  capacity: number;
  baseCapacity: number;
  sizes: [PufferSize, PufferSize, PufferSize, PufferSize];
  outcome: ShotOutcome;
  shotScores: [number, number, number, number];
  squishedSeats: [boolean, boolean, boolean, boolean];
  stampText: string;
  captionText: string;
  anyRescued: boolean;
  isFinalShot: boolean;
  eventType: MidEventType;
  eventTriggered: boolean;
  spotlightSeat: SeatId;
  lastActorSeat: SeatId | -1;
}

const INPUT_COOLDOWN_MS = 220;
const RESCUE_WINDOW_MS = 800;
const REVEAL_WINDOW_MS = 800;
const EVENT_WARNING_MS = 900;
const SNEEZE_COUNTDOWN_MS = 1000;
const INK = '#141414';

const SIZE_SCALES: Record<PufferSize, number> = {
  1: 0.72,
  2: 1.0,
  3: 1.38,
};

const EVENT_LABELS: Record<MidEventType, string> = {
  none: '',
  get spotlight() { return t('⭐ 黄金C位聚光灯 ×2!', '⭐ SPOTLIGHT ×2!'); },
  get ac_sneeze() { return t('💨 空调冷风！忍住别打喷嚏!', '💨 AC CHILL! SNEEZE!'); },
  get principal() { return t('🐙 章鱼校长硬挤入镜!', '🐙 PRINCIPAL PHOTOBOMB!'); },
  get zoom_crop() { return t('📷 摄影师突然推大特写!', '📷 SUDDEN ZOOM CROP!'); },
};

function shot(baseCapacity: number, durationMs: number, event: MidEventType, isFinal = false): ShotSpec {
  // Even the 3s quick-fire shots leave time to react before exhale-only rescue.
  const eventWarnMs = durationMs === 5000 ? 950 : durationMs === 4000 ? 550 : 180;
  const lead = event === 'ac_sneeze' ? SNEEZE_COUNTDOWN_MS : EVENT_WARNING_MS;
  return { baseCapacity, durationMs, event, isFinal, eventWarnMs, eventTriggerMs: eventWarnMs + lead };
}

const MEDLEY_SCHEDULE: ShotSpec[] = [
  shot(9, 5000, 'none'), shot(8, 5000, 'spotlight'),
  shot(8, 5000, 'principal'), shot(7, 5000, 'zoom_crop', true),
];

// Six 5s, six 4s, two 3s. Four spotlights give every seat one double.
// Both finales open at seven so the crop lands on the original six.
const SINGLE_SCHEDULE: ShotSpec[] = [
  shot(9, 5000, 'none'), shot(10, 5000, 'spotlight'),
  shot(9, 5000, 'principal'), shot(9, 5000, 'ac_sneeze'),
  shot(8, 5000, 'zoom_crop'), shot(10, 5000, 'spotlight'),
  shot(8, 4000, 'principal'), shot(8, 4000, 'zoom_crop'),
  shot(9, 4000, 'ac_sneeze'), shot(8, 4000, 'spotlight'),
  shot(7, 4000, 'principal'), shot(10, 4000, 'ac_sneeze'),
  shot(7, 3000, 'spotlight'), shot(7, 3000, 'zoom_crop', true),
];

const FALLBACK_COLORS = ['#facc15', '#fb7185', '#38bdf8', '#4ade80'];
const FALLBACK_SYMBOLS = ['★', '♥', '◆', '♣'];
const DEFAULT_PERSONAS: Array<'greedy' | 'honest' | 'copycat'> = ['greedy', 'copycat', 'honest', 'greedy'];

function getSchedule(isSingleActMode: boolean): ShotSpec[] {
  return isSingleActMode ? SINGLE_SCHEDULE : MEDLEY_SCHEDULE;
}

function nextRng(state: Act1State): number {
  let x = (state.rngState | 0) || 1337;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.rngState = x >>> 0;
  return (state.rngState % 100000) / 100000;
}

function sumSizes(sizes: readonly PufferSize[]): number {
  return sizes[0] + sizes[1] + sizes[2] + sizes[3];
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function applyShotSpec(state: Act1State, index: number, carryMs: number): void {
  const schedule = getSchedule(state.isSingleActMode);
  const clampedIdx = clamp(index, 0, schedule.length - 1);
  const spec = schedule[clampedIdx];

  state.shotIndex = clampedIdx;
  state.totalShots = schedule.length;
  state.shotElapsedMs = carryMs;
  state.shotDurationMs = spec.durationMs;
  state.phase = 'adjust';

  state.baseCapacity = spec.baseCapacity;
  state.capacity = spec.baseCapacity;
  state.isFinalShot = spec.isFinal;

  state.eventType = spec.event;
  state.eventWarning = false;
  state.eventTriggered = false;
  state.eventWarnAtMs = spec.eventWarnMs;
  state.eventTriggerAtMs = spec.eventTriggerMs;
  state.sneezeSeats = [];
  // Preserve the seeded bot timing. Rotate seats only after a spotlight shot.
  if (clampedIdx === 0) {
    state.spotlightSeat = Math.floor(nextRng(state) * 4) as SeatId;
  } else if (schedule[clampedIdx - 1].event === 'spotlight') {
    state.spotlightSeat = ((state.spotlightSeat + 1) % 4) as SeatId;
  }

  state.sizes = [2, 2, 2, 2];
  state.lastActorSeat = -1;
  state.lastActorDir = 0;
  state.lastActorAtMs = -10000;

  state.rescuedSeats = [false, false, false, false];
  state.wasOverloadedInRescue = false;

  state.outcome = 'none';
  state.shotScores = [0, 0, 0, 0];
  state.squishedSeats = [false, false, false, false];
  state.stampText = '';
  state.captionText = '';

  state.creakWarned = false;
  state.rescueWarned = false;

  // Stagger bot think timers so bots NEVER act on the same frame
  state.botThinkRemainMs = [
    340 + Math.floor(nextRng(state) * 260),
    560 + Math.floor(nextRng(state) * 280),
    780 + Math.floor(nextRng(state) * 300),
    980 + Math.floor(nextRng(state) * 320),
  ];
  state.botMemoryActorAtMs = [-10000, -10000, -10000, -10000];
}

function tickPhotoEvent(state: Act1State, dt: number, ctx: ActContext): void {
  if (state.isPreview || ctx.isPreview || state.eventType === 'none' || state.eventTriggered ||
      state.shotElapsedMs < state.eventWarnAtMs || state.phase !== 'adjust') return;

  if (!state.eventWarning) {
    state.eventWarning = true;
    ctx.emitSfx({ type: 'warn', intensity: 1 });
    if (state.eventType === 'ac_sneeze') ctx.emitSfx({ type: 'blow', intensity: 0.85 });
  }
  const remaining = state.eventTriggerAtMs - state.shotElapsedMs;
  if (state.eventType === 'zoom_crop') {
    for (const tick of [520, 300, 145]) {
      if (remaining <= tick && remaining + dt > tick) ctx.emitSfx({ type: 'shutter', intensity: 0.48 });
    }
  }
  if (remaining > 0) return;

  state.eventWarning = false;
  state.eventTriggered = true;
  switch (state.eventType) {
    case 'principal':
    case 'zoom_crop':
      state.capacity = state.baseCapacity - 1;
      ctx.emitSfx({ type: state.eventType === 'principal' ? 'wig' : 'shutter', intensity: 1 });
      break;
    case 'ac_sneeze': {
      // Sample on impact so an input during the countdown cannot waste a target.
      const all: SeatId[] = [0, 1, 2, 3];
      const available = all.filter(i => state.sizes[i] < 3);
      const pool = available.length ? available : all;
      const count = Math.min(pool.length, nextRng(state) < 0.5 ? 1 : 2);
      for (let n = 0; n < count; n++) {
        const [id] = pool.splice(Math.floor(nextRng(state) * pool.length), 1);
        state.sneezeSeats.push(id);
        state.sizes[id] = Math.min(3, state.sizes[id] + 1) as PufferSize;
      }
      state.sneezeSeats.sort((a, b) => a - b);
      ctx.emitSfx({ type: 'puff', intensity: 1 });
      break;
    }
    case 'spotlight':
      ctx.emitSfx({ type: 'go', intensity: 1 });
      break;
  }
}

function photoStamp(s: Act1State): string {
  if (s.outcome === 'fail') return sumSizes(s.sizes) === 12 ? t('本届无人毕业!', 'TOTAL WIPEOUT!') : t('失敗! FAIL!', 'BUSTED! FAIL!');
  if (s.outcome === 'perfect') return t('完美毕业照! PERFECT!', 'PERFECT SHOT!');
  if (s.outcome !== 'safe') return '';
  if (sumSizes(s.sizes) === 4) return t('拍了个寂寞!', 'TOO TINY!');
  return s.isFinalShot ? t('稳妥毕业! ×2', 'GRADUATED! ×2') : t('安全过关! OK!', 'ALL CLEAR!');
}

function photoCaption(s: Act1State, seats: SeatMeta[], rescued: boolean): string {
  if (s.outcome === 'fail') {
    if (sumSizes(s.sizes) === 12) return t('四条大河豚把镜头挤碎了！', 'Four puffers broke the lens!');
    const names: string[] = [];
    for (let i = 0; i < 4 && names.length < 2; i++) {
      if (s.squishedSeats[i]) names.push(seats[i]?.name || `P${i + 1}`);
    }
    if (!names.length) return photoStamp(s);
    return names.length > 1
      ? names.join(' & ') + t(' 同时糊在玻璃上！', ' hit the glass together!')
      : names[0] + t(' 太贪心，直接贴脸糊玻璃！', ' got greedy & squished!');
  }
  if (s.outcome === 'perfect') return rescued
    ? t('压哨救场，一条鱼都不少！', 'Last-second save! All four fit!')
    : t('严丝合缝！黄金比例毕业照！', 'Picture-perfect fit!');
  if (sumSizes(s.sizes) === 4) return t('全班缩成米粒，相框空得直回音！', 'Four tiny dots in an empty frame!');
  return rescued ? t('惊险呼气保住整张毕业照！', 'One last puff out saved the shot!')
    : t('全员端庄上镜，和平毕业！', 'All four made the class photo!');
}

function resolveShot(state: Act1State, ctx: ActContext): void {
  state.phase = 'reveal';
  state.shutterCount += 1;

  const total = sumSizes(state.sizes);
  const largest = Math.max(state.sizes[0], state.sizes[1], state.sizes[2], state.sizes[3]) as PufferSize;
  const multiplier = (id: SeatId) => state.isFinalShot ||
    (state.eventTriggered && state.eventType === 'spotlight' && id === state.spotlightSeat) ? 2 : 1;
  const allMax = state.sizes[0] === 3 && state.sizes[1] === 3 && state.sizes[2] === 3 && state.sizes[3] === 3;
  const allMin = state.sizes[0] === 1 && state.sizes[1] === 1 && state.sizes[2] === 1 && state.sizes[3] === 1;
  const anyRescued = state.rescuedSeats[0] || state.rescuedSeats[1] || state.rescuedSeats[2] || state.rescuedSeats[3];

  ctx.emitSfx({ type: 'shutter', intensity: 1 });

  const scores: [number, number, number, number] = [0, 0, 0, 0];
  const squished: [boolean, boolean, boolean, boolean] = [false, false, false, false];

  let dramaScore = 20;

  if (total > state.capacity) {
    state.outcome = 'fail';
    let squishCount = 0;

    for (let i = 0; i < 4; i++) {
      const seatId = i as SeatId;
      const sz = state.sizes[i];
      if (sz === largest) {
        scores[i] = 0;
        squished[i] = true;
        ctx.addScore(seatId, 0, 'failCount');
        squishCount++;
      } else {
        const pts = 10 * multiplier(seatId);
        scores[i] = pts;
        squished[i] = false;
        ctx.addScore(seatId, pts);
      }
      if (sz === 3) {
        ctx.addScore(seatId, 0, 'bigCount');
      }
    }

    const overload = total - state.capacity;

    if (allMax) {
      dramaScore = 110 + overload * 5 + (state.isFinalShot ? 15 : 0);
    } else {
      dramaScore = (squishCount >= 2 ? 84 : 68) + squishCount * 4 + overload * 4 + (state.isFinalShot ? 12 : 0);
    }

    ctx.emitSfx({
      type: 'squish',
      intensity: allMax ? 1 : clamp(0.65 + squishCount * 0.14, 0.65, 1),
    });
  } else if (total === state.capacity) {
    state.outcome = 'perfect';
    for (let i = 0; i < 4; i++) {
      const seatId = i as SeatId;
      const sz = state.sizes[i];
      const pts = (sz * 10 + 10) * multiplier(seatId);
      scores[i] = pts;
      squished[i] = false;
      ctx.addScore(seatId, pts, 'perfectCount');
      if (sz === 3) {
        ctx.addScore(seatId, 0, 'bigCount');
      }
      if (state.rescuedSeats[i]) {
        ctx.addScore(seatId, 0, 'rescueCount');
      }
    }

    dramaScore = (anyRescued ? 64 : 48) + (state.isFinalShot ? 14 : 0);

    ctx.emitSfx({ type: 'perfect', intensity: state.isFinalShot ? 1 : 0.85 });
  } else {
    state.outcome = 'safe';
    for (let i = 0; i < 4; i++) {
      const seatId = i as SeatId;
      const sz = state.sizes[i];
      const pts = sz * 10 * multiplier(seatId);
      scores[i] = pts;
      squished[i] = false;
      ctx.addScore(seatId, pts);
      if (sz === 3) {
        ctx.addScore(seatId, 0, 'bigCount');
      }
      if (state.rescuedSeats[i]) {
        ctx.addScore(seatId, 0, 'rescueCount');
      }
    }

    if (allMin) {
      dramaScore = 62 + (state.isFinalShot ? 10 : 0);
    } else {
      dramaScore = 24 + (state.isFinalShot ? 8 : 0);
    }
  }

  state.shotScores = scores;
  state.squishedSeats = squished;
  state.stampText = photoStamp(state);
  state.captionText = photoCaption(state, ctx.seats, anyRescued);

  const stateCopy: Act1SnapshotCopy = {
    shotIndex: state.shotIndex,
    totalShots: state.totalShots,
    capacity: state.capacity,
    baseCapacity: state.baseCapacity,
    sizes: [state.sizes[0], state.sizes[1], state.sizes[2], state.sizes[3]],
    outcome: state.outcome,
    shotScores: [scores[0], scores[1], scores[2], scores[3]],
    squishedSeats: [squished[0], squished[1], squished[2], squished[3]],
    stampText: state.stampText,
    captionText: state.captionText,
    anyRescued,
    isFinalShot: state.isFinalShot,
    eventType: state.eventType,
    eventTriggered: state.eventTriggered,
    spotlightSeat: state.spotlightSeat,
    lastActorSeat: state.lastActorSeat,
  };

  const seatsCopy: SeatMeta[] = ctx.seats.map((s) => ({
    ...s,
    avatar: { ...s.avatar },
    actScores: [s.actScores[0], s.actScores[1], s.actScores[2]],
    stats: { ...s.stats },
  }));

  const snap: ActSnapshot = {
    act: 1,
    roundIndex: state.shotIndex,
    outcome: state.outcome,
    dramaScore: dramaScore + state.shotIndex * 0.25,
    stampText: state.stampText,
    caption: state.captionText,
    stateCopy: stateCopy as unknown as Record<string, unknown>,
    seatsCopy,
  };

  ctx.recordSnapshot(snap);
}

// ---------------------------------------------------------------------------
// Local 60fps Slapstick Visual Animation Cache (Decoupled from Network State!)
// ---------------------------------------------------------------------------

interface Particle {
  kind: 'sweat' | 'spark' | 'puff' | 'star' | 'petal';
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vrot: number;
  life: number;
  maxLife: number;
  color: string;
}

interface SeatAnim {
  scaleX: number;
  scaleY: number;
  velX: number;
  velY: number;
  slotW: number;
  hopY: number;
  hopVel: number;
  hatBounce: number;
  hatBounceVel: number;
  lunge: number;
  gazeX: number;
}

interface VisualCache {
  lastSeed: number;
  lastShotIndex: number;
  lastShutterCount: number;
  lastShotElapsedMs: number;
  lastPhase: ShotPhase;
  lastSizes: [PufferSize, PufferSize, PufferSize, PufferSize];
  lastEventTriggered: boolean;
  visualCapacity: number;
  zoomAmount: number;
  principalSlide: number;
  flashAlpha: number;
  shakeMag: number;
  stampScale: number;
  stampVel: number;
  revealAgeSec: number;
  seats: [SeatAnim, SeatAnim, SeatAnim, SeatAnim];
  particles: Particle[];
  petals: Array<{ x: number; y: number; r: number; speed: number; phase: number }>;
}

function makeSeatAnim(): SeatAnim {
  return {
    scaleX: 1,
    scaleY: 1,
    velX: 0,
    velY: 0,
    slotW: 2,
    hopY: 0,
    hopVel: 0,
    hatBounce: 0,
    hatBounceVel: 0,
    lunge: 0,
    gazeX: 0,
  };
}

function makeVisualCache(): VisualCache {
  const petals: VisualCache['petals'] = [];
  for (let i = 0; i < 16; i++) {
    petals.push({
      x: ((i * 73) % 100) / 100,
      y: ((i * 41) % 100) / 100,
      r: 3 + (i % 4),
      speed: 0.03 + (i % 5) * 0.008,
      phase: i * 1.1,
    });
  }
  return {
    lastSeed: -1,
    lastShotIndex: -1,
    lastShutterCount: -1,
    lastShotElapsedMs: -1,
    lastPhase: 'adjust',
    lastSizes: [2, 2, 2, 2],
    lastEventTriggered: false,
    visualCapacity: 9,
    zoomAmount: 0,
    principalSlide: 0,
    flashAlpha: 0,
    shakeMag: 0,
    stampScale: 2.3,
    stampVel: 0,
    revealAgeSec: 0,
    seats: [makeSeatAnim(), makeSeatAnim(), makeSeatAnim(), makeSeatAnim()],
    particles: [],
    petals,
  };
}

const visualCaches: Record<'main' | 'mini', VisualCache> = {
  main: makeVisualCache(),
  mini: makeVisualCache(),
};

function spawnBurst(
  cache: VisualCache,
  kind: Particle['kind'],
  x: number,
  y: number,
  count: number,
  color: string,
  spreadSpeed: number
): void {
  if (cache.particles.length > 90) {
    cache.particles.splice(0, count);
  }
  for (let i = 0; i < count; i++) {
    const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.6;
    const sp = spreadSpeed * (0.55 + Math.random() * 0.65);
    cache.particles.push({
      kind,
      x,
      y,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp - (kind === 'sweat' ? 80 : 25),
      size: kind === 'star' ? 9 + Math.random() * 7 : kind === 'puff' ? 10 + Math.random() * 10 : 6 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 8,
      life: 0,
      maxLife: kind === 'star' ? 0.72 : kind === 'puff' ? 0.45 : 0.62,
      color,
    });
  }
}

function updateVisualCache(
  cache: VisualCache,
  state: Act1State,
  dtSec: number,
  w: number,
  h: number,
  isMain: boolean
): void {
  const dt = clamp(dtSec, 0.001, 0.05);

  const resetShot =
    state.seed !== cache.lastSeed ||
    state.shotIndex !== cache.lastShotIndex ||
    state.shutterCount < cache.lastShutterCount ||
    state.shotElapsedMs + 400 < cache.lastShotElapsedMs;
  if (resetShot) {
    cache.lastSeed = state.seed;
    cache.lastShotIndex = state.shotIndex;
    cache.lastShutterCount = state.shutterCount;
    cache.lastSizes = [state.sizes[0], state.sizes[1], state.sizes[2], state.sizes[3]];
    cache.lastPhase = state.phase;
    cache.lastEventTriggered = state.eventTriggered;
    cache.visualCapacity = state.capacity;
    cache.principalSlide = 0;
    cache.zoomAmount = 0;
    cache.particles.length = 0;
    cache.revealAgeSec = 0;
    cache.flashAlpha = 0;
    cache.shakeMag = 0;
    cache.stampScale = 2.3;
    cache.stampVel = 0;
    for (let i = 0; i < 4; i++) {
      const sa = cache.seats[i];
      const sc = SIZE_SCALES[state.sizes[i]];
      sa.scaleX = sc;
      sa.scaleY = sc;
      sa.velX = 0;
      sa.velY = 0;
      sa.slotW = state.sizes[i];
      sa.hopY = 0;
      sa.hopVel = 0;
      sa.lunge = 0;
      sa.hatBounce = -8;
      sa.hatBounceVel = 40;
    }
  }
  cache.lastShotElapsedMs = state.shotElapsedMs;

  // Detect per-seat puff/exhale changes (works identically on host AND synced remote clients!)
  for (let i = 0; i < 4; i++) {
    const cur = state.sizes[i];
    const prev = cache.lastSizes[i];
    if (cur !== prev) {
      const sa = cache.seats[i];
      if (cur > prev) {
        // Exaggerated rubber-hose puff pop!
        sa.velX += 4.4;
        sa.velY -= 2.6;
        sa.hopVel = -190;
        sa.hatBounceVel = -240;
        if (isMain) {
          cache.shakeMag = Math.max(cache.shakeMag, 4.5);
          const approxX = w * (0.22 + i * 0.185);
          spawnBurst(cache, 'spark', approxX, h * 0.52, 5, '#fef08a', 150);
        }
      } else {
        // Deflate squish + cartoon puff cloud!
        sa.velX -= 3.2;
        sa.velY += 2.2;
        sa.hatBounceVel = 140;
        if (isMain) {
          const approxX = w * (0.22 + i * 0.185);
          spawnBurst(cache, 'puff', approxX, h * 0.54, 6, '#f8fafc', 120);
        }
      }
      cache.lastSizes[i] = cur;
    }
  }

  // Event accents are local. The host transmits only the trigger and targets.
  if (state.eventTriggered && !cache.lastEventTriggered) {
    cache.lastEventTriggered = true;
    if (isMain) {
      const spotlight = state.eventType === 'spotlight';
      cache.shakeMag = Math.max(cache.shakeMag, spotlight ? 4 : 12);
      if (state.eventType === 'zoom_crop') cache.flashAlpha = 0.78;
      if (state.eventType === 'principal') {
        spawnBurst(cache, 'puff', w * 0.8, h * 0.64, 15, '#ffefd0', 215);
        spawnBurst(cache, 'star', w * 0.8, h * 0.49, 8, '#facc15', 190);
      }
      if (spotlight) spawnBurst(cache, 'star', w * (0.25 + state.spotlightSeat / 6), h * 0.46, 10, '#ffdf41', 160);
      for (const i of state.sneezeSeats) {
        const x = w * (0.2 + i * 0.2);
        spawnBurst(cache, 'puff', x, h * 0.52, 10, '#efffff', 185);
        spawnBurst(cache, 'sweat', x, h * 0.53, 8, '#4de3ff', 230);
      }
    }
  } else if (!state.eventTriggered) {
    cache.lastEventTriggered = false;
  }

  // Detect new shutter reveal moment!
  const enteredReveal =
    state.phase === 'reveal' &&
    (cache.lastPhase !== 'reveal' || state.shutterCount !== cache.lastShutterCount);
  if (enteredReveal) {
    cache.lastShutterCount = state.shutterCount;
    cache.revealAgeSec = 0;
    cache.flashAlpha = 0.94;
    cache.stampScale = 2.45;
    cache.stampVel = -14;

    if (state.outcome === 'fail') {
      cache.shakeMag = isMain ? 18 : 6;
      for (let i = 0; i < 4; i++) {
        if (state.squishedSeats[i]) {
          const sa = cache.seats[i];
          sa.scaleX = 1.82;
          sa.scaleY = 0.64;
          sa.velX = -1.2;
          sa.velY = 1.4;
          if (isMain) {
            const fx = w * (0.24 + i * 0.175);
            spawnBurst(cache, 'sweat', fx, h * 0.46, 9, '#60a5fa', 210);
            spawnBurst(cache, 'spark', fx, h * 0.44, 7, '#facc15', 240);
          }
        }
      }
    } else if (state.outcome === 'perfect') {
      cache.shakeMag = isMain ? 7 : 2;
      if (isMain) {
        spawnBurst(cache, 'star', w * 0.5, h * 0.48, 18, '#fde047', 260);
      }
      for (let i = 0; i < 4; i++) {
        cache.seats[i].hopVel = -220;
        cache.seats[i].hatBounceVel = -180;
      }
    } else {
      cache.shakeMag = isMain ? 4 : 1;
    }
  }
  cache.lastPhase = state.phase;

  // Smooth capacity, zoom, principal cameo
  cache.visualCapacity = lerp(cache.visualCapacity, state.capacity, 1 - Math.exp(-10 * dt));
  const targetZoom = state.eventType === 'zoom_crop' ? (state.eventTriggered ? 1 : state.eventWarning ? 0.12 : 0) : 0;
  cache.zoomAmount = lerp(cache.zoomAmount, targetZoom, 1 - Math.exp(-19 * dt));
  const targetPrincipal =
    state.eventType === 'principal' ? (state.eventTriggered ? 1 : state.eventWarning ? 0.52 : 0) : 0;
  cache.principalSlide = lerp(cache.principalSlide, targetPrincipal, 1 - Math.exp(-16 * dt));

  cache.flashAlpha = Math.max(0, cache.flashAlpha - dt * 3.1);
  cache.shakeMag *= Math.exp(-11 * dt);

  if (state.phase === 'reveal') {
    cache.revealAgeSec += dt;
    // Stamp spring slam toward 1.0
    const stampForce = (1.0 - cache.stampScale) * 240;
    cache.stampVel = (cache.stampVel + stampForce * dt) * Math.exp(-13 * dt);
    cache.stampScale = clamp(cache.stampScale + cache.stampVel * dt, 0.72, 2.6);
  } else {
    cache.revealAgeSec = 0;
  }

  // Update each seat's rubber-hose spring physics
  const total = sumSizes(state.sizes);
  const overloaded = total > state.capacity;

  for (let i = 0; i < 4; i++) {
    const sa = cache.seats[i];
    const sz = state.sizes[i];
    const isSquished = state.phase === 'reveal' && state.outcome === 'fail' && state.squishedSeats[i];

    const baseScale = SIZE_SCALES[sz];
    const targetScaleX = isSquished ? 1.65 : baseScale;
    const targetScaleY = isSquished ? 0.78 : baseScale;

    const k = isSquished ? 190 : 175;
    const damp = isSquished ? 12 : 11;
    sa.velX = (sa.velX + (targetScaleX - sa.scaleX) * k * dt) * Math.exp(-damp * dt);
    sa.velY = (sa.velY + (targetScaleY - sa.scaleY) * k * dt) * Math.exp(-damp * dt);
    sa.scaleX = clamp(sa.scaleX + sa.velX * dt, 0.5, 2.05);
    sa.scaleY = clamp(sa.scaleY + sa.velY * dt, 0.48, 1.85);

    sa.slotW = lerp(sa.slotW, sz, 1 - Math.exp(-13 * dt));
    sa.lunge = lerp(sa.lunge, isSquished ? 1 : 0, 1 - Math.exp(-18 * dt));

    // Hop spring
    sa.hopVel += 1100 * dt;
    sa.hopY += sa.hopVel * dt;
    if (sa.hopY > 0) {
      sa.hopY = 0;
      sa.hopVel = 0;
    }

    // Hat bounce spring
    sa.hatBounceVel = (sa.hatBounceVel + (0 - sa.hatBounce) * 160 * dt) * Math.exp(-9 * dt);
    sa.hatBounce = clamp(sa.hatBounce + sa.hatBounceVel * dt, -34, 14);

    // Collective stare gaze toward most recent actor
    let targetGaze = 0;
    if (state.lastActorSeat !== -1 && state.lastActorSeat !== i) {
      const sinceAct = state.simNowMs - state.lastActorAtMs;
      if (sinceAct < 1800 || state.phase === 'reveal') {
        targetGaze = state.lastActorSeat < i ? -1 : 1;
      }
    }
    sa.gazeX = lerp(sa.gazeX, targetGaze, 1 - Math.exp(-12 * dt));

    // Ambient frantic sweat drops while overloaded!
    if (isMain && overloaded && state.phase !== 'reveal' && Math.random() < dt * (sz === 3 ? 6.5 : 3.2)) {
      const approxX = w * (0.2 + i * 0.2) + (Math.random() - 0.5) * 40;
      spawnBurst(cache, 'sweat', approxX, h * 0.44, 1, '#60a5fa', 125);
    }
  }

  // Update particles (main monitor only)
  if (isMain) {
    for (let i = cache.particles.length - 1; i >= 0; i--) {
      const p = cache.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        cache.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === 'sweat') {
        p.vy += 420 * dt;
      } else if (p.kind === 'puff') {
        p.vx *= Math.exp(-4 * dt);
        p.vy -= 30 * dt;
      } else if (p.kind === 'star') {
        p.vy += 190 * dt;
      }
      p.rot += p.vrot * dt;
    }

    for (const pt of cache.petals) {
      pt.y += pt.speed * dt;
      pt.x += Math.sin(pt.phase + state.simNowMs * 0.0012) * 0.015 * dt;
      if (pt.y > 1.05) {
        pt.y = -0.05;
        pt.x = (pt.x + 0.37) % 1;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 90s Rubber-Hose Canvas Drawing Primitives (Sprites + Rich Cel Fallbacks)
// ---------------------------------------------------------------------------

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

const topSafeY = 48;
const scrollText = () => t('河豚大学 · 毕业記念写真', 'PUFFER UNIV. · CLASS PHOTO');

// Reuse the current silhouette for both translucent bands, then ink its edge.
function strokeGlow(ctx: CanvasRenderingContext2D, color: string, edge: number, spread: number): void {
  const alpha = ctx.globalAlpha;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha * 0.14;
  ctx.lineWidth = edge + spread * 1.6;
  ctx.stroke();
  ctx.globalAlpha = alpha * 0.28;
  ctx.lineWidth = edge + spread * 0.7;
  ctx.stroke();
  ctx.restore();
}

// Bake both translucent layers once for all three cameras, including prints.
const VEIL_SLATE = 'rgba(22, 26, 36, 0.28)';
const VEIL_WARM = 'rgba(255, 244, 224, 0.08)';
let backdropVeil: HTMLCanvasElement | null | undefined;

function makeBackdropVeil(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const tile = document.createElement('canvas');
  const size = 96, center = size / 2;
  tile.width = tile.height = size;
  const ink = tile.getContext('2d');
  if (!ink) return null;
  ink.fillStyle = VEIL_SLATE;
  ink.fillRect(0, 0, size, size);
  const lift = ink.createRadialGradient(center, center, 0, center, center, center);
  lift.addColorStop(0, VEIL_WARM);
  lift.addColorStop(1, 'rgba(255, 244, 224, 0)');
  ink.fillStyle = lift;
  ink.fillRect(0, 0, size, size);
  return tile;
}

export function drawBackdropVeil(ctx: CanvasRenderingContext2D, w: number, h: number, mini: boolean): void {
  if (backdropVeil === undefined) backdropVeil = makeBackdropVeil();
  const alpha = mini ? ctx.globalAlpha : 1;
  if (mini) ctx.globalAlpha = alpha * 0.7;
  if (backdropVeil) {
    ctx.drawImage(backdropVeil, 0, 0, w, h);
  } else {
    ctx.fillStyle = VEIL_SLATE;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = VEIL_WARM;
    ctx.beginPath();
    ctx.ellipse(w / 2, h / 2, w * 0.36, h * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  if (mini) ctx.globalAlpha = alpha;
}

// Shared by all three cameras. The simulation clock gates standby and the
// director's interpolated act clock keeps the bob smooth between room packets.
export function playerLocator(live: boolean, simMs: number, elapsedMs: number, w: number, h: number) {
  if (!live || !(simMs > 0 && simMs < 2800)) return null;
  const ms = Math.max(simMs, elapsedMs);
  if (ms >= 2800) return null;
  const fade = clamp((2800 - ms) / 450, 0, 1);
  const scale = clamp(Math.min(w / 650, h / 415), 0.68, 1.2);
  return { scale, alpha: fade * fade * (3 - 2 * fade), bob: Math.sin(ms * 0.009) * 5 };
}

export function drawPlayerLocator(
  ctx: CanvasRenderingContext2D, locator: NonNullable<ReturnType<typeof playerLocator>>,
  x: number, headTop: number, safeY: number
): void {
  const scale = Math.min(locator.scale, Math.max(0.6, (headTop - safeY - 16) / 39));
  const y = Math.max(safeY + 8, headTop - 39 * scale - 8) + locator.bob;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.globalAlpha *= locator.alpha;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-24, 0);
  ctx.lineTo(24, 0);
  ctx.arc(24, 14.5, 14.5, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(9, 29);
  ctx.lineTo(0, 39);
  ctx.lineTo(-9, 29);
  ctx.lineTo(-24, 29);
  ctx.arc(-24, 14.5, 14.5, Math.PI / 2, Math.PI * 1.5);
  ctx.closePath();
  strokeGlow(ctx, '#ff9700', 3 / scale, 7);
  ctx.fillStyle = '#ffe45e';
  ctx.fill();
  ctx.strokeStyle = ctx.fillStyle = INK;
  ctx.lineWidth = 3 / scale;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '1000 19px "Arial Black", "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(t('你YOU', 'YOU'), 0, 15, 60);
  ctx.restore();
}

const SCROLL_EM = 96;
const scrollTitles: Partial<Record<ReturnType<typeof getLang>, { canvas: HTMLCanvasElement; advance: number }>> = {};

function drawScrollLetters(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, maxWidth?: number): number {
  ctx.save();
  ctx.translate(x, y);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${size}px "STKaiti", "KaiTi", "Kaiti SC", "Yu Mincho", serif`;
  ctx.fillStyle = ctx.strokeStyle = '#281d29';
  ctx.lineWidth = size * 0.032;
  ctx.lineJoin = 'round';
  const title = scrollText();
  const width = maxWidth ?? ctx.measureText(title).width;
  ctx.strokeText(title, 0, 0, width);
  ctx.fillText(title, 0, 0, width);
  ctx.restore();
  return width;
}

function paintScroll(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number): void {
  const size = Math.min(height, width / 10.8);
  if (size <= 0) return;
  // Rasterize once at print resolution. The zoom gag only scales the finished lettering.
  const lang = getLang();
  let scrollTitle = scrollTitles[lang];
  if (!scrollTitle && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = (scrollText().length + 1) * SCROLL_EM;
    canvas.height = SCROLL_EM * 1.5;
    const ink = canvas.getContext('2d');
    if (ink) {
      const advance = drawScrollLetters(ink, canvas.width / 2, canvas.height / 2, SCROLL_EM);
      scrollTitles[lang] = scrollTitle = { canvas, advance };
    }
  }
  if (!scrollTitle) {
    drawScrollLetters(ctx, x, y, size, width);
    return;
  }
  const { canvas, advance } = scrollTitle;
  const scale = size / SCROLL_EM;
  const dw = canvas.width * Math.min(scale, width / advance), dh = canvas.height * scale;
  ctx.drawImage(canvas, x - dw / 2, y - dh / 2, dw, dh);
}

type PhotoMode = 'live' | 'preview' | 'mini' | 'print';

function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  assets: AssetBundle,
  zoomAmount: number,
  timeSec: number,
  petals: VisualCache['petals'],
  mode: PhotoMode
): void {
  const isMini = mode === 'mini';
  const bg = assets.get('act1_bg');
  const zoom = 1 + zoomAmount * 0.22;
  ctx.save();
  // The broadcast strip is outside the canvas. Paint the entire tube in every mode.

  if (bg && bg.complete && bg.naturalWidth > 0) {
    // The crest ends at 21% of the 1280×720 painting. Project the lettering
    // through the same transform, between the two laurel branches at 26%.
    // In portrait extend the empty wooden floor, keeping the scroll in frame.
    const artW = Math.max(w, Math.min(w * 1.55, h * bg.naturalWidth / bg.naturalHeight)) * zoom;
    const artH = Math.min(h * zoom, artW * bg.naturalHeight / bg.naturalWidth);
    const left = (w - artW) / 2;
    ctx.drawImage(bg, left, 0, artW, artH);
    if (artH < h) {
      ctx.drawImage(bg, 0, bg.naturalHeight * 0.81, bg.naturalWidth, bg.naturalHeight * 0.19,
        left, artH * 0.81, artW, h - artH * 0.81);
    }
    drawBackdropVeil(ctx, w, h, isMini);
    paintScroll(ctx, left + artW * 0.51, artH * 0.263, artW * 0.385, artH * 0.078);
  } else {
    // Full 90s Japanese TV cel gouache fallback matching img26_4_vhs_rubberhose.png!
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(zoom, zoom);
    ctx.translate(-w * 0.5, -h * 0.5);

    // Vintage aquarium-sky gradient
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#5ec2d1');
    sky.addColorStop(0.48, '#a4e1de');
    sky.addColorStop(0.75, '#f2d9b8');
    sky.addColorStop(1, '#c89b6e');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Distant Mount Fuji on left-center!
    ctx.beginPath();
    ctx.moveTo(w * -0.05, h * 0.68);
    ctx.lineTo(w * 0.17, h * 0.25);
    ctx.lineTo(w * 0.23, h * 0.25);
    ctx.lineTo(w * 0.45, h * 0.68);
    ctx.closePath();
    ctx.fillStyle = '#5a87a6';
    ctx.fill();
    ctx.lineWidth = Math.max(2, w * 0.003);
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Fuji snow cap
    ctx.beginPath();
    ctx.moveTo(w * 0.17, h * 0.25);
    ctx.lineTo(w * 0.23, h * 0.25);
    ctx.lineTo(w * 0.285, h * 0.36);
    ctx.lineTo(w * 0.235, h * 0.34);
    ctx.lineTo(w * 0.20, h * 0.38);
    ctx.lineTo(w * 0.165, h * 0.34);
    ctx.lineTo(w * 0.115, h * 0.36);
    ctx.closePath();
    ctx.fillStyle = '#fff5ee';
    ctx.fill();
    ctx.stroke();

    // Sakura cloud clusters behind stage
    const sakuraClusters = [
      { x: 0.14, y: 0.42, r: 0.085 },
      { x: 0.26, y: 0.38, r: 0.07 },
      { x: 0.84, y: 0.36, r: 0.095 },
      { x: 0.74, y: 0.42, r: 0.07 },
    ];
    ctx.fillStyle = '#f9a8c9';
    for (const c of sakuraClusters) {
      ctx.beginPath();
      ctx.arc(w * c.x, h * c.y, Math.min(w, h) * c.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Wooden graduation stage floor
    ctx.fillStyle = '#b47a4c';
    ctx.fillRect(0, h * 0.67, w, h * 0.33);
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(2, h * 0.006);
    ctx.beginPath();
    ctx.moveTo(0, h * 0.67);
    ctx.lineTo(w, h * 0.67);
    ctx.stroke();

    // Stage floor perspective planks
    ctx.strokeStyle = 'rgba(20,20,20,0.22)';
    ctx.lineWidth = 1.5;
    for (let i = -3; i <= 3; i++) {
      ctx.beginPath();
      ctx.moveTo(w * 0.5 + i * w * 0.12, h * 0.67);
      ctx.lineTo(w * 0.5 + i * w * 0.22, h);
      ctx.stroke();
    }

    // Left & right crimson theater curtains
    const cw = w * 0.11;
    ctx.fillStyle = '#a8293a';
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(2, w * 0.0035);
    // Left curtain
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(cw * 1.15, 0);
    ctx.quadraticCurveTo(cw * 0.65, h * 0.42, cw * 0.9, h * 0.86);
    ctx.lineTo(0, h * 0.92);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Right curtain
    ctx.beginPath();
    ctx.moveTo(w, 0);
    ctx.lineTo(w - cw * 1.15, 0);
    ctx.quadraticCurveTo(w - cw * 0.65, h * 0.42, w - cw * 0.9, h * 0.86);
    ctx.lineTo(w, h * 0.92);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Temporary cloth while the painted backdrop streams in.
    const bw = Math.min(w * 0.66, 420);
    const bh = h * 0.112;
    const bx = (w - bw) * 0.5;
    const by = h * 0.20;
    ctx.fillStyle = '#fdf3dc';
    drawRoundedRectPath(ctx, bx, by, bw, bh, 6);
    ctx.fill();
    ctx.lineWidth = Math.max(2, h * 0.006);
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Inner double gold line on banner
    ctx.strokeStyle = '#c88a32';
    ctx.lineWidth = 1.5;
    drawRoundedRectPath(ctx, bx + 5, by + 5, bw - 10, bh - 10, 4);
    ctx.stroke();

    paintScroll(ctx, w * 0.5, by + bh / 2, bw - 24, bh * 0.6);

    // Two stiff sweating tuxedo puffer professors in background center (homage to ref!)
    const profR = Math.min(w, h) * 0.058;
    const profY = h * 0.49;
    drawTuxedoProfessor(ctx, w * 0.435, profY, profR, timeSec);
    drawTuxedoProfessor(ctx, w * 0.565, profY, profR, timeSec + 0.6);

    // Top warm spotlights
    for (let i = 0; i < 4; i++) {
      const lx = w * (0.2 + i * 0.2);
      const cone = ctx.createLinearGradient(lx, 0, lx, h * 0.55);
      cone.addColorStop(0, 'rgba(255, 245, 180, 0.22)');
      cone.addColorStop(1, 'rgba(255, 245, 180, 0)');
      ctx.fillStyle = cone;
      ctx.beginPath();
      ctx.moveTo(lx - 12, 0);
      ctx.lineTo(lx + 12, 0);
      ctx.lineTo(lx + w * 0.09, h * 0.55);
      ctx.lineTo(lx - w * 0.09, h * 0.55);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
    drawBackdropVeil(ctx, w, h, isMini);
  }

  ctx.restore();

  // Gentle drifting sakura petals on main screen
  if (mode === 'live' || mode === 'preview') {
    ctx.save();
    for (const p of petals) {
      ctx.save();
      ctx.translate(p.x * w, p.y * h);
      ctx.rotate(p.phase + timeSec * 1.4);
      ctx.fillStyle = 'rgba(255, 196, 222, 0.78)';
      ctx.beginPath();
      ctx.ellipse(0, 0, p.r * 1.4, p.r * 0.75, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }
}

function drawTuxedoProfessor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  t: number
): void {
  ctx.save();
  ctx.translate(x, y + Math.sin(t * 2.5) * 1.5);
  ctx.lineWidth = Math.max(1.8, r * 0.09);
  ctx.strokeStyle = INK;

  // Tuxedo torso
  ctx.fillStyle = '#334155';
  drawRoundedRectPath(ctx, -r * 0.85, r * 0.45, r * 1.7, r * 1.55, r * 0.35);
  ctx.fill();
  ctx.stroke();

  // White shirt V + crimson bowtie
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.moveTo(-r * 0.35, r * 0.45);
  ctx.lineTo(r * 0.35, r * 0.45);
  ctx.lineTo(0, r * 1.25);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#dc2626';
  ctx.beginPath();
  ctx.moveTo(0, r * 0.65);
  ctx.lineTo(-r * 0.36, r * 0.46);
  ctx.lineTo(-r * 0.36, r * 0.84);
  ctx.closePath();
  ctx.moveTo(0, r * 0.65);
  ctx.lineTo(r * 0.36, r * 0.46);
  ctx.lineTo(r * 0.36, r * 0.84);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Chubby blue-top cream-belly puffer head
  ctx.fillStyle = '#60a5fa';
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 1.02, r * 0.9, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fef3c7';
  ctx.beginPath();
  ctx.ellipse(0, r * 0.28, r * 0.86, r * 0.58, 0, 0, Math.PI * 2);
  ctx.fill();

  // Stiff clenched toothy smile
  ctx.fillStyle = '#ffffff';
  drawRoundedRectPath(ctx, -r * 0.56, -r * 0.16, r * 1.12, r * 0.42, r * 0.18);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-r * 0.52, r * 0.05);
  ctx.lineTo(r * 0.52, r * 0.05);
  ctx.stroke();

  // Small half-lid eyes
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(-r * 0.34, -r * 0.42, r * 0.22, 0, Math.PI * 2);
  ctx.arc(r * 0.34, -r * 0.42, r * 0.22, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(-r * 0.34, -r * 0.38, r * 0.09, 0, Math.PI * 2);
  ctx.arc(r * 0.34, -r * 0.38, r * 0.09, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawBowingPhotoFrame(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  frameW: number,
  frameH: number,
  overloadAmt: number,
  isPerfect: boolean,
  isRescue: boolean,
  isFinal: boolean,
  timeSec: number,
  isMain: boolean
): void {
  const halfW = frameW * 0.5;
  const halfH = frameH * 0.5;
  const load = overloadAmt + Number(isPerfect) * 0.55;
  const scale = Math.min(1.15, frameW / 440, frameH / 130);
  const bulge = load ? scale * Math.min(42, 3 + load * 18 + Math.sin(timeSec * 36) * 5) : 0;
  const jitterX = Math.sin(timeSec * 86) * Math.min(10, load * 5) * scale;
  const jitterY = Math.cos(timeSec * 67) * Math.min(6, load * 3) * scale;

  ctx.save();
  ctx.translate(cx + jitterX, cy + jitterY);

  // Build bowing Polaroid/stage viewfinder path
  const traceBowedBox = (pad: number, b: number) => {
    const hw = halfW + pad;
    const hh = halfH + pad;
    ctx.beginPath();
    ctx.moveTo(-hw, -hh);
    ctx.quadraticCurveTo(0, -hh - b * 0.72, hw, -hh);
    ctx.quadraticCurveTo(hw + b, 0, hw, hh);
    ctx.quadraticCurveTo(0, hh + b * 0.55, -hw, hh);
    ctx.quadraticCurveTo(-hw - b, 0, -hw, -hh);
    ctx.closePath();
  };

  // Tint the glass independently of the lacquered edge.
  ctx.save();
  ctx.fillStyle = overloadAmt > 0 ? 'rgba(185, 28, 28, 0.18)' : isPerfect ? 'rgba(250, 204, 21, 0.14)' : 'rgba(15, 23, 42, 0.14)';
  traceBowedBox(0, bulge);
  ctx.fill();
  ctx.restore();

  // Outer bold Polaroid matte border
  const borderW = isMain ? Math.max(8, frameW * 0.02) : 4;
  ctx.lineJoin = 'round';

  // The pulsing bands, ink and matte all follow the same bowed path.
  traceBowedBox(borderW * 0.55, bulge);
  if (isMain && load) {
    const spread = (isPerfect ? 17 : 28) + 6 * Math.sin(timeSec * 21);
    strokeGlow(ctx, overloadAmt ? '#ff1431' : '#ffad00', borderW + 5, spread);
  }
  ctx.lineWidth = borderW + 5;
  ctx.strokeStyle = INK;
  ctx.stroke();

  // Main Polaroid frame color (turns screaming crimson when overloaded, gold on perfect!)
  ctx.lineWidth = borderW;
  if (overloadAmt > 0) {
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 22);
    ctx.strokeStyle = pulse > 0.5 ? '#e90027' : '#ff7361';
  } else if (isPerfect) {
    ctx.strokeStyle = '#ffcb32';
  } else if (isRescue) {
    ctx.strokeStyle = '#fb923c';
  } else if (isFinal) {
    ctx.strokeStyle = '#fbbf24';
  } else {
    ctx.strokeStyle = '#fef7e6';
  }
  ctx.stroke();

  // Inner camera viewfinder crop ticks (corners)
  const tick = Math.min(20, frameW * 0.06);
  ctx.strokeStyle = overloadAmt > 0 ? '#fecaca' : isPerfect ? '#fef08a' : 'rgba(255,255,255,0.85)';
  ctx.lineWidth = isMain ? 3 : 2;
  const inset = 10;
  const corners: Array<[number, number, number, number]> = [
    [-halfW + inset, -halfH + inset, 1, 1],
    [halfW - inset, -halfH + inset, -1, 1],
    [-halfW + inset, halfH - inset, 1, -1],
    [halfW - inset, halfH - inset, -1, -1],
  ];
  for (const [x, y, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x, y + sy * tick);
    ctx.lineTo(x, y);
    ctx.lineTo(x + sx * tick, y);
    ctx.stroke();
  }

  // Hairline fractures branch inward from the actual bowed edge.
  if (isMain && load) {
    const crack = (x: number, y: number, angle: number, mirror: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      const length = scale * Math.min(1.55, 0.58 + load * 0.31);
      ctx.scale(length, length * mirror);
      ctx.beginPath();
      ctx.moveTo(-6, 3);
      ctx.lineTo(12, -6);
      ctx.lineTo(18, 4);
      ctx.lineTo(28, -1);
      ctx.lineTo(42, 9);
      ctx.moveTo(18, 4);
      ctx.lineTo(15, 12);
      ctx.lineTo(28, 22);
      ctx.moveTo(28, -1);
      ctx.lineTo(34, -12);
      ctx.strokeStyle = '#fff8dc';
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.restore();
    };
    for (const side of [-1, 1]) {
      crack(side * (halfW + bulge * 0.47 + borderW / 2), side * halfH * 0.24, side < 0 ? 0 : Math.PI, 1);
      if (overloadAmt) crack(side * halfW * 0.65, -halfH - bulge * 0.21 - borderW / 2, Math.PI / 2, side);
      if (overloadAmt > 1) crack(side * halfW * 0.45, halfH + bulge * 0.22 + borderW / 2, -Math.PI / 2, side);
    }
  }
  ctx.restore();
}

function drawOctopusPrincipal(
  ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, time: number, impact: number
): void {
  ctx.save();
  ctx.translate(x, y + Math.sin(time * 6) * radius * 0.05);
  ctx.scale(radius / 64, radius / 64);
  ctx.rotate(-0.16 + Math.sin(time * 7) * 0.055);
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.strokeStyle = INK;
  const oval = (x: number, y: number, rx: number, ry: number, color: string, line = 4, angle = 0) => {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    if (line) {
      ctx.lineWidth = line;
      ctx.stroke();
    }
  };
  if (impact > 0) {
    ctx.save();
    ctx.globalAlpha = impact;
    for (let i = -2; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(-58, 16 * i);
      ctx.lineTo(-110 - (i % 2) * 20, 38 * i - 4);
      ctx.lineTo(-90, 35 * i + 7);
      ctx.closePath();
      ctx.fillStyle = '#ffdf3b';
      ctx.lineWidth = 3;
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Eight arms, with suckers sampled along the same curve as the ink.
  for (const side of [-1, 1]) {
    for (let i = 3; i >= 0; i--) {
      const wave = Math.sin(time * 9 + i * 2 + side);
      const x0 = side * (6 + i * 9);
      const x1 = side * (10 + i * 24 + wave * 7);
      const y1 = [84, 76, 55, -5][i] + wave * (i === 3 ? 22 : 10);
      const cx = side * (9 + 26 * i);
      ctx.beginPath();
      ctx.moveTo(x0, 29);
      ctx.quadraticCurveTo(cx, 100 - i * 10, x1, y1);
      ctx.lineWidth = 28;
      ctx.stroke();
      ctx.lineWidth = 19;
      ctx.strokeStyle = i % 2 ? '#d343c4' : '#a62bb9';
      ctx.stroke();
      ctx.strokeStyle = INK;
      for (const t of [0.65, 0.82, 1]) {
        const u = 1 - t;
        oval(u*u*x0 + 2*u*t*cx + t*t*x1, u*u*29 + 2*u*t*(100-i*10) + t*t*y1,
          4.4, 3.4, '#ffbbd6', 1.8);
      }
    }
  }
  oval(0, 0, 62, 62, '#932799', 6);
  oval(-4, -7, 54, 52, '#df52ce', 0);
  oval(-31, -38, 13, 6, '#ffb5eb', 0, -0.5);
  oval(0, 32, 15, 16, '#7d193d');
  oval(0, 41, 10, 5, '#ff747c', 0);
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-10, 0);
  ctx.lineTo(10, 0);
  ctx.stroke();
  for (const side of [-1, 1]) {
    const lens = side * 26;
    oval(lens, 0, 23, 24, '#fffdec', 5);
    oval(lens - 7, 2, 7, 12, INK, 0);
    oval(lens - 9, -4, 3, 4, '#fff', 0);
    oval(lens + 9, -9, 4, 11, '#83e9ff', 0, 0.65);
    ctx.save();
    ctx.scale(side, 1);
    ctx.fillStyle = '#fff5da';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 28);
    ctx.bezierCurveTo(17, 8, 32, 36, 47, 18);
    ctx.bezierCurveTo(43, 44, 14, 46, 0, 28);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  oval(0, 18, 12, 9, '#ff869d', 3);
  ctx.translate(9, -60);
  ctx.rotate(0.16);
  oval(0, 0, 30, 11, '#352542');
  ctx.beginPath();
  ctx.moveTo(-46, -10);
  ctx.lineTo(0, -28);
  ctx.lineTo(46, -10);
  ctx.lineTo(0, 4);
  ctx.closePath();
  ctx.fillStyle = '#332644';
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, -12);
  ctx.lineTo(44, -9);
  ctx.lineTo(51, 12);
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.strokeStyle = '#ffd54a';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = INK;
  oval(52, 17, 5, 10, '#ffd54a', 3);
  ctx.restore();
}

function drawProceduralPufferBody(
  ctx: CanvasRenderingContext2D,
  r: number,
  color: string,
  size: PufferSize,
  timeSec: number
): void {
  const inkW = Math.max(2.6, r * 0.075);
  ctx.lineWidth = inkW;
  ctx.strokeStyle = INK;
  ctx.lineJoin = 'round';

  // Side flapping cartoon fins
  const flap = Math.sin(timeSec * (size === 3 ? 18 : 9)) * 0.24;
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * r * 0.94, r * 0.08);
    ctx.rotate(side * (0.25 + flap));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(side * r * 0.2, 0, r * 0.3, r * 0.18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 12 chunky rubber-hose spikes radiating outward
  const spikeCount = 12;
  const spikeLen = size === 3 ? r * 0.33 : size === 2 ? r * 0.24 : r * 0.16;
  ctx.fillStyle = '#fffbeb';
  for (let i = 0; i < spikeCount; i++) {
    const a = (Math.PI * 2 * i) / spikeCount + 0.18;
    const bx = Math.cos(a) * r * 0.88;
    const by = Math.sin(a) * r * 0.88;
    const tx = Math.cos(a) * (r + spikeLen);
    const ty = Math.sin(a) * (r + spikeLen);
    const px = -Math.sin(a) * r * 0.13;
    const py = Math.cos(a) * r * 0.13;
    ctx.beginPath();
    ctx.moveTo(bx + px, by + py);
    ctx.lineTo(tx, ty);
    ctx.lineTo(bx - px, by - py);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Round plump body
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();

  // Cel-shaded shadow crescent at bottom-right
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.clip();

  ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
  ctx.beginPath();
  ctx.arc(r * 0.22, r * 0.26, r * 1.02, 0, Math.PI * 2);
  ctx.fill();

  // Warm cream belly patch
  ctx.fillStyle = 'rgba(255, 252, 230, 0.72)';
  ctx.beginPath();
  ctx.ellipse(0, r * 0.46, r * 0.72, r * 0.54, 0, 0, Math.PI * 2);
  ctx.fill();

  // Vintage comic puffer spots near top edge
  ctx.fillStyle = 'rgba(20, 20, 20, 0.16)';
  const spots: Array<[number, number, number]> = [
    [-0.55, -0.52, 0.13],
    [-0.25, -0.72, 0.1],
    [0.48, -0.58, 0.14],
    [0.68, -0.25, 0.1],
    [-0.72, -0.18, 0.09],
  ];
  for (const [sx, sy, sr] of spots) {
    ctx.beginPath();
    ctx.arc(sx * r, sy * r, sr * r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Glossy upper-left cel highlight
  ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.beginPath();
  ctx.ellipse(-r * 0.36, -r * 0.44, r * 0.28, r * 0.15, -0.55, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Bold ink outer outline
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();
}

function drawProceduralFace(
  ctx: CanvasRenderingContext2D,
  r: number,
  mode: 'normal' | 'panic' | 'squish',
  size: PufferSize,
  gazeX: number,
  timeSec: number
): void {
  const inkW = Math.max(2.2, r * 0.065);
  ctx.lineWidth = inkW;
  ctx.strokeStyle = INK;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (mode === 'squish') {
    // HERO MONEY SHOT: bloodshot spiral dizzy eyes + huge flattened rubbery O-lips pressed against glass!
    const eyeY = -r * 0.24;
    const eyeSep = r * 0.34;
    const eyeR = r * 0.28;

    for (const side of [-1, 1]) {
      const ex = side * eyeSep;
      const er = side === -1 ? eyeR * 1.08 : eyeR * 0.96;

      // Bloodshot white eyeball
      ctx.fillStyle = '#fff5f5';
      ctx.beginPath();
      ctx.arc(ex, eyeY, er, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Red bloodshot veins
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = Math.max(1.4, r * 0.032);
      for (let v = 0; v < 3; v++) {
        const va = v * 2.1 + side;
        ctx.beginPath();
        ctx.moveTo(ex + Math.cos(va) * er * 0.92, eyeY + Math.sin(va) * er * 0.92);
        ctx.lineTo(ex + Math.cos(va + 0.2) * er * 0.56, eyeY + Math.sin(va + 0.2) * er * 0.56);
        ctx.stroke();
      }

      // Hypnotic spinning cartoon spiral pupil!
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(2, r * 0.05);
      ctx.beginPath();
      const spin = timeSec * 8 * side;
      for (let step = 0; step <= 26; step++) {
        const t = step / 26;
        const rad = t * er * 0.62;
        const ang = spin + t * Math.PI * 4.4;
        const px = ex + Math.cos(ang) * rad;
        const py = eyeY + Math.sin(ang) * rad;
        if (step === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // MASSIVE squished pink rubbery lips flattened on glass (iconic ref homage!)
    ctx.lineWidth = inkW;
    ctx.strokeStyle = INK;
    ctx.fillStyle = '#f472b6';
    ctx.beginPath();
    ctx.ellipse(0, r * 0.26, r * 0.44, r * 0.34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Inner squished dark mouth cavity + sticking-out tongue
    ctx.fillStyle = '#7f1d1d';
    ctx.beginPath();
    ctx.ellipse(0, r * 0.27, r * 0.22, r * 0.19, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fb7185';
    ctx.beginPath();
    ctx.ellipse(r * 0.05, r * 0.36, r * 0.16, r * 0.13, 0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Cheek glass-squish creases
    ctx.beginPath();
    ctx.arc(-r * 0.44, r * 0.26, r * 0.12, Math.PI * 0.6, Math.PI * 1.4);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(r * 0.44, r * 0.26, r * 0.12, -Math.PI * 0.4, Math.PI * 0.4);
    ctx.stroke();
    return;
  }

  const eyeY = -r * 0.16;
  const eyeSep = r * 0.32;
  const eyeR = mode === 'panic' ? r * 0.26 : size === 1 ? r * 0.19 : r * 0.22;
  const pupilShiftX = gazeX * eyeR * 0.45;
  const jitter = mode === 'panic' ? Math.sin(timeSec * 45) * r * 0.03 : 0;

  // Rosy cartoon cheeks
  ctx.fillStyle = 'rgba(244, 63, 94, 0.32)';
  ctx.beginPath();
  ctx.ellipse(-r * 0.52, r * 0.12, r * 0.18, r * 0.11, 0, 0, Math.PI * 2);
  ctx.ellipse(r * 0.52, r * 0.12, r * 0.18, r * 0.11, 0, 0, Math.PI * 2);
  ctx.fill();

  // Eyes
  for (const side of [-1, 1]) {
    const ex = side * eyeSep + jitter;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ex, eyeY, eyeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Pupils (tiny vibrating dots when panicked, chunky 30s pie-cut eyes normally!)
    const pr = mode === 'panic' ? eyeR * 0.26 : eyeR * 0.46;
    const px = ex + pupilShiftX;
    const py = eyeY + (size === 1 ? eyeR * 0.12 : 0);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();

    // Shiny white cartoon specular dot
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(px - pr * 0.3, py - pr * 0.3, Math.max(1.5, pr * 0.34), 0, Math.PI * 2);
    ctx.fill();

    // Expressive eyebrows
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(2.2, r * 0.068);
    ctx.beginPath();
    if (mode === 'panic') {
      ctx.moveTo(ex - eyeR * 0.8, eyeY - eyeR * 1.15 - side * eyeR * 0.25);
      ctx.lineTo(ex + eyeR * 0.8, eyeY - eyeR * 1.15 + side * eyeR * 0.25);
    } else if (size === 3) {
      // Smug proud arched brows
      ctx.moveTo(ex - eyeR * 0.75, eyeY - eyeR * 1.05 + side * eyeR * 0.22);
      ctx.lineTo(ex + eyeR * 0.75, eyeY - eyeR * 1.05 - side * eyeR * 0.22);
    } else if (size === 1) {
      // Sheepish droopy brows
      ctx.moveTo(ex - eyeR * 0.75, eyeY - eyeR * 0.95 - side * eyeR * 0.25);
      ctx.lineTo(ex + eyeR * 0.75, eyeY - eyeR * 0.95 + side * eyeR * 0.25);
    }
    ctx.stroke();
  }

  // Mouth
  ctx.lineWidth = inkW;
  ctx.strokeStyle = INK;
  if (mode === 'panic') {
    // Clenched wavy grimace
    ctx.fillStyle = '#ffffff';
    drawRoundedRectPath(ctx, -r * 0.34, r * 0.18, r * 0.68, r * 0.26, r * 0.1);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-r * 0.32, r * 0.31);
    ctx.lineTo(r * 0.32, r * 0.31);
    for (let t = -2; t <= 2; t++) {
      ctx.moveTo(t * r * 0.12, r * 0.18);
      ctx.lineTo(t * r * 0.12, r * 0.44);
    }
    ctx.stroke();
  } else if (size === 1) {
    // Tiny deflated puckered "3" / whimper mouth
    ctx.beginPath();
    ctx.arc(0, r * 0.26, r * 0.11, Math.PI * 0.15, Math.PI * 0.85, true);
    ctx.stroke();
  } else if (size === 3) {
    // Huge smug puff-cheeked buck-tooth grin!
    ctx.fillStyle = '#be123c';
    ctx.beginPath();
    ctx.arc(0, r * 0.16, r * 0.34, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-r * 0.13, r * 0.16, r * 0.12, r * 0.13);
    ctx.fillRect(r * 0.01, r * 0.16, r * 0.12, r * 0.13);
    ctx.strokeRect(-r * 0.13, r * 0.16, r * 0.12, r * 0.13);
    ctx.strokeRect(r * 0.01, r * 0.16, r * 0.12, r * 0.13);
  } else {
    // Standard cheerful graduation photo grin
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, r * 0.15, r * 0.28, 0.08 * Math.PI, 0.92 * Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

function drawSquishGlassEffects(
  ctx: CanvasRenderingContext2D,
  r: number,
  color: string,
  drawHands: boolean
): void {
  const inkW = Math.max(2.4, r * 0.065);
  ctx.save();

  // Splayed rubber-hose cartoon hands/fins pressed flat against the CRT glass (procedural fallback)!
  if (drawHands) {
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * r * 0.82, r * 0.38);
      ctx.rotate(side * 0.22);
      ctx.fillStyle = color;
      ctx.strokeStyle = INK;
      ctx.lineWidth = inkW;
      // Palm
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // 4 splayed little fingers
      for (let f = -1.5; f <= 1.5; f += 1) {
        const fa = -Math.PI * 0.5 + f * 0.42 + side * 0.2;
        ctx.beginPath();
        ctx.ellipse(
          Math.cos(fa) * r * 0.24,
          Math.sin(fa) * r * 0.24,
          r * 0.14,
          r * 0.075,
          fa,
          0,
          Math.PI * 2
        );
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // Paired, curved specular slashes across the cheeks. Keep the spirals exposed.
  ctx.scale(r, r);
  ctx.lineJoin = 'round';
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 0.66, side > 0 ? 0.18 : 0.32);
    ctx.rotate(-0.83);
    ctx.fillStyle = 'rgba(255,255,249,.58)';
    ctx.beginPath();
    ctx.moveTo(-0.64, 0.06);
    ctx.quadraticCurveTo(-0.05, -0.16, 0.59, -0.035);
    ctx.quadraticCurveTo(0.04, -0.06, -0.64, 0.06);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,252,.89)';
    ctx.lineWidth = 0.019;
    ctx.beginPath();
    ctx.moveTo(-0.51, 0.075);
    ctx.quadraticCurveTo(-0.08, -0.012, 0.31, 0.011);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.scale(side, 1);
    ctx.beginPath();
    ctx.moveTo(0.67, -0.63);
    ctx.lineTo(0.84, -1.21);
    ctx.lineTo(0.89, -0.96);
    ctx.lineTo(1.19, -1.21);
    ctx.lineTo(1.01, -0.82);
    ctx.lineTo(1.2, -0.84);
    ctx.closePath();
    ctx.strokeStyle = '#321221';
    ctx.lineWidth = 0.062;
    ctx.stroke();
    ctx.strokeStyle = '#da2020';
    ctx.lineWidth = 0.039;
    ctx.stroke();
    ctx.fillStyle = '#ffed38';
    ctx.fill();

    // Swept droplets persist even in a frozen highlight with no particle system.
    ctx.translate(0.93, -0.36);
    ctx.rotate(0.96);
    ctx.beginPath();
    ctx.moveTo(0, 0.21);
    ctx.bezierCurveTo(-0.18, -0.15, 0.17, -0.22, 0, 0.21);
    ctx.fillStyle = '#69dcff';
    ctx.fill();
    ctx.lineWidth = 0.017;
    ctx.strokeStyle = '#271530';
    ctx.stroke();
    ctx.fillStyle = 'white';
    ctx.beginPath();
    ctx.arc(-0.015, -0.043, 0.021, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawGlasses(
  ctx: CanvasRenderingContext2D,
  r: number,
  glassesId: AvatarStyle['glassesId']
): void {
  if (glassesId === 'none') return;
  ctx.save();
  // A thin lower rim follows the smiling eye contours. Keep the pupils clear.
  ctx.lineWidth = Math.max(1, r * 0.024);
  ctx.strokeStyle = glassesId === 'spiral' ? '#694078' : '#433135';
  ctx.fillStyle = glassesId === 'shades' ? 'rgba(22,32,58,.32)' : 'rgba(132,217,255,.10)';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(side * r * 0.202, -r * 0.096, r * 0.207, r * 0.25, 0, -0.25, Math.PI + 0.25);
    ctx.fill();
    ctx.stroke();
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.85)';
    ctx.beginPath();
    ctx.arc(side * r * 0.202, -r * 0.08, r * 0.164, 0.36, 1.02);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawGradHat(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  angle: number,
  hatId: AvatarStyle['hatId'],
  accentColor: string,
  assets: AssetBundle
): number {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  const gradImg = assets.get('grad_hat');
  if (hatId === 'grad' && gradImg && gradImg.complete && gradImg.naturalWidth > 0) {
    const hw = r * 1.68;
    const hh = hw * (gradImg.naturalHeight / gradImg.naturalWidth);
    ctx.drawImage(gradImg, -hw * 0.5, -hh * 0.82, hw, hh);
    ctx.restore();
    return y - hh * 0.82;
  }

  const inkW = Math.max(2.2, r * 0.065);
  ctx.lineWidth = inkW;
  ctx.strokeStyle = INK;
  ctx.lineJoin = 'round';

  if (hatId === 'crown') {
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.moveTo(-r * 0.52, 0);
    ctx.lineTo(-r * 0.62, -r * 0.52);
    ctx.lineTo(-r * 0.24, -r * 0.24);
    ctx.lineTo(0, -r * 0.66);
    ctx.lineTo(r * 0.24, -r * 0.24);
    ctx.lineTo(r * 0.62, -r * 0.52);
    ctx.lineTo(r * 0.52, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(0, -r * 0.2, r * 0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return y - r * 0.66;
  }

  if (hatId === 'party') {
    ctx.fillStyle = accentColor || '#f43f5e';
    ctx.beginPath();
    ctx.moveTo(-r * 0.45, 0);
    ctx.lineTo(0, -r * 0.92);
    ctx.lineTo(r * 0.45, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(0, -r * 0.95, r * 0.14, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return y - r * 1.09;
  }

  if (hatId === 'headband') {
    // Hachimaki is a complete hat choice, never a second layer under a cap.
    ctx.fillStyle = '#ffffff';
    drawRoundedRectPath(ctx, -r * 0.72, r * 0.08, r * 1.44, r * 0.24, r * 0.09);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = accentColor || '#ef4444';
    ctx.beginPath();
    ctx.arc(0, r * 0.2, r * 0.1, 0, Math.PI * 2);
    ctx.fill();
    // Fluttering side knot
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(r * 0.65, r * 0.14);
    ctx.lineTo(r * 1.06, -r * 0.12);
    ctx.lineTo(r * 0.98, r * 0.16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.restore();
    return y - r * 0.12;
  }

  // Default chunky graduation mortarboard cap with golden tassel!
  ctx.fillStyle = '#1e293b';
  drawRoundedRectPath(ctx, -r * 0.44, -r * 0.18, r * 0.88, r * 0.32, r * 0.1);
  ctx.fill();
  ctx.stroke();

  // Flat diamond board
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.62);
  ctx.lineTo(r * 0.86, -r * 0.28);
  ctx.lineTo(0, r * 0.02);
  ctx.lineTo(-r * 0.86, -r * 0.28);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Golden tassel cord & fringe
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = Math.max(2.2, r * 0.065);
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.3);
  ctx.quadraticCurveTo(r * 0.56, -r * 0.36, r * 0.76, r * 0.12);
  ctx.stroke();

  ctx.fillStyle = '#facc15';
  ctx.strokeStyle = INK;
  ctx.lineWidth = Math.max(1.8, r * 0.05);
  ctx.beginPath();
  ctx.moveTo(r * 0.76, r * 0.08);
  ctx.lineTo(r * 0.9, r * 0.38);
  ctx.lineTo(r * 0.64, r * 0.38);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.restore();
  return y - r * 0.62;
}

function drawPufferCharacter(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  baseR: number,
  scaleX: number,
  scaleY: number,
  size: PufferSize,
  seat: SeatMeta,
  faceMode: 'normal' | 'panic' | 'squish',
  gazeX: number,
  hatBounce: number,
  timeSec: number,
  assets: AssetBundle,
  isSquished: boolean,
  isMain: boolean
): number {
  const color = seat.color || FALLBACK_COLORS[seat.seatId];

  // Ground contact shadow (hidden when lunging against glass!)
  if (!isSquished) {
    ctx.save();
    ctx.fillStyle = 'rgba(20, 14, 10, 0.26)';
    ctx.beginPath();
    ctx.ellipse(x, y + baseR * scaleY * 0.96, baseR * scaleX * 0.85, baseR * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  ctx.translate(x, y);

  // Subtle nervous vibration when panicked or maxed
  if (faceMode === 'panic' && !isSquished) {
    ctx.translate(Math.sin(timeSec * 50 + seat.seatId * 2) * 2.5, Math.cos(timeSec * 44 + seat.seatId) * 1.8);
  }

  ctx.scale(scaleX, scaleY);

  // 1) Body sprite (tinted puffer) OR procedural cel spiky puffer
  const tinted = assets.getTintedPuffer(color);
  const rawBody = assets.get('puffer_body');
  const bodyImg = tinted || rawBody;
  if (bodyImg) {
    // Calibrated to puffer_body.png (512x409): fins extend laterally so bw = 2.74*r aligns round body to r
    const bw = baseR * 2.74;
    const bh = bw * (bodyImg.height / Math.max(1, bodyImg.width));
    ctx.drawImage(bodyImg, -bw * 0.5, -bh * 0.5, bw, bh);
  } else {
    drawProceduralPufferBody(ctx, baseR, color, size, timeSec + seat.seatId * 0.7);
  }

  // 2) Swappable face sprite OR procedural cel expression
  const faceKey =
    faceMode === 'squish'
      ? 'puffer_face_squish'
      : faceMode === 'panic'
        ? 'puffer_face_panic'
        : 'puffer_face_normal';
  const faceImg = assets.get(faceKey);
  const hasFaceSprite = Boolean(faceImg && faceImg.complete && faceImg.naturalWidth > 0);
  if (hasFaceSprite && faceImg) {
    // Keep face crisp without extreme squash distortion by counter-scaling gently when squished
    ctx.save();
    if (isSquished) {
      ctx.scale(0.84, 1.24);
    }
    const lookOffsetX = isSquished ? 0 : gazeX * baseR * 0.14;
    // Calibrated to actual trimmed PNG bounds: normal (448x422), panic w/ sweat (448x325), squish w/ hands (512x364)
    const fw =
      faceMode === 'squish'
        ? baseR * 2.16
        : faceMode === 'panic'
          ? baseR * 1.48
          : baseR * 1.24;
    const fh = fw * (faceImg.naturalHeight / Math.max(1, faceImg.naturalWidth));
    const faceOffsetY = faceMode === 'squish' ? -fh * 0.48 : -fh * 0.5;
    ctx.drawImage(faceImg, -fw * 0.5 + lookOffsetX, faceOffsetY, fw, fh);
    ctx.restore();
  } else {
    ctx.save();
    if (isSquished) {
      ctx.scale(0.86, 1.16);
    }
    drawProceduralFace(ctx, baseR, faceMode, size, gazeX, timeSec + seat.seatId * 0.5);
    ctx.restore();
  }

  if (faceMode === 'normal' && seat.avatar?.glassesId && seat.avatar.glassesId !== 'none') {
    ctx.save();
    ctx.translate(gazeX * baseR * 0.14, 0);
    drawGlasses(ctx, baseR, seat.avatar.glassesId);
    ctx.restore();
  }

  // 4) Splayed rubber-hose hands (when procedural) + CRT glass smear reflections & comic bolts on squish!
  if (isSquished) {
    drawSquishGlassEffects(ctx, baseR, color, !hasFaceSprite);
  }

  ctx.restore();

  // Thrown accessories have their own sky layer, independent of the head.
  let headTop = y - baseR * scaleY * 1.1;
  if (!isSquished) {
    const hatId = seat.avatar?.hatId || 'grad';
    const hatR = baseR * clamp(scaleX * 0.78, 0.62, 1.04);
    const hatY = y - baseR * scaleY * (hatId === 'headband' ? 1.04 : 0.87) + hatBounce;
    const hatAngle =
      (size === 1 ? (seat.seatId < 2 ? -0.22 : 0.22) : Math.sin(timeSec * 4 + seat.seatId) * 0.08) +
      gazeX * 0.1;
    headTop = Math.min(headTop, drawGradHat(ctx, x, hatY, hatR, hatAngle, hatId, seat.accent || color, assets));
  }

  // Side-eye glance comic indicator when staring at a greedy neighbor
  if (isMain && !isSquished && Math.abs(gazeX) > 0.45) {
    ctx.save();
    const side = gazeX > 0 ? 1 : -1;
    const gx = x + side * baseR * scaleX * 0.82;
    const gy = y - baseR * scaleY * 0.46;
    ctx.strokeStyle = INK;
    ctx.fillStyle = '#fef08a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(gx, gy);
    ctx.lineTo(gx + side * 12, gy - 7);
    ctx.lineTo(gx + side * 9, gy + 1);
    ctx.lineTo(gx + side * 15, gy + 6);
    ctx.lineTo(gx, gy + 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  return headTop;
}

function drawSeatNameplate(
  ctx: CanvasRenderingContext2D, x: number, y: number, seat: SeatMeta,
  isMe: boolean, isSquished: boolean, scale: number, colWidth: number
): void {
  const symbol = seat.symbol || FALLBACK_SYMBOLS[seat.seatId];
  const name = seat.name || `P${seat.seatId + 1}`;
  const score = `· ${seat.score}`;
  const height = Math.max(19, 28 * scale);
  const width = colWidth - Math.max(5, 9 * scale);
  const dark = isSquished || !isMe;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = isSquished ? '#781c32' : isMe ? '#fff090' : '#1c1520';
  ctx.strokeStyle = isMe ? '#fffdf0' : INK;
  ctx.lineWidth = isMe ? 2.8 : 2;
  drawRoundedRectPath(ctx, -width / 2, -height / 2, width, height, height * 0.44);
  ctx.fill();
  ctx.stroke();
  if (isMe) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = INK;
    ctx.stroke();
  }

  // Reserve the suit and the score first. Only the name compresses for long handles.
  const pad = Math.min(width * 0.08, height * 0.35);
  let size = Math.max(11, 17 * scale);
  const font = () => `900 ${size}px "Microsoft YaHei", "Arial Black", sans-serif`;
  ctx.font = font();
  const space = width - pad * 2;
  const ideal = ctx.measureText(`${symbol} ${name} ${score}`).width;
  size *= clamp(space / Math.max(1, ideal), 0.82, 1);
  ctx.font = font();
  const suitW = Math.min(space * 0.2, ctx.measureText(symbol).width + size * 0.22);
  const scoreW = Math.min(space * 0.44, ctx.measureText(score).width + size * 0.22);
  const nameW = Math.min(space - suitW - scoreW, ctx.measureText(name).width);
  const left = -(suitW + nameW + scoreW) / 2;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = dark ? seat.color : INK;
  ctx.fillText(symbol, left, 0.5, suitW * 0.86);
  ctx.fillStyle = dark ? '#fffbef' : INK;
  ctx.fillText(name, left + suitW, 0.5, nameW);
  ctx.textAlign = 'right';
  ctx.fillStyle = dark ? '#ffe27e' : '#9b250d';
  ctx.fillText(score, -left, 0.5, scoreW * 0.94);
  ctx.restore();
}

function drawComicSpeedlines(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  intensity: number,
  timeSec: number,
  color: string
): void {
  if (intensity <= 0.02) return;
  const cx = w * 0.5;
  const cy = h * 0.52;
  const maxR = Math.hypot(w, h) * 0.66;
  const innerR = Math.min(w, h) * lerp(0.46, 0.31, intensity);
  const lines = 34;

  ctx.save();
  ctx.globalAlpha = clamp(intensity * 0.75, 0, 0.85);
  ctx.fillStyle = color;
  for (let i = 0; i < lines; i++) {
    const baseA = (Math.PI * 2 * i) / lines + Math.floor(timeSec * 18) * 0.07;
    const spread = 0.018 + (i % 3) * 0.011;
    const r0 = innerR * (0.9 + (i % 4) * 0.08);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(baseA) * r0, cy + Math.sin(baseA) * r0);
    ctx.lineTo(cx + Math.cos(baseA - spread) * maxR, cy + Math.sin(baseA - spread) * maxR);
    ctx.lineTo(cx + Math.cos(baseA + spread) * maxR, cy + Math.sin(baseA + spread) * maxR);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawStamp(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  text: string,
  outcome: ShotOutcome,
  scale: number,
  w: number
): void {
  if (!text) return;
  const isFail = outcome === 'fail';
  const isPerfect = outcome === 'perfect';

  const ink = isFail ? '#c60d20' : isPerfect ? '#a6360d' : '#076859';
  const paper = isPerfect ? '#fff1b5' : '#fff2de';
  const size = Math.min(42, w * (isFail ? 0.062 : 0.048));
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(isFail ? -0.165 : -0.075);
  ctx.scale(scale, scale);
  ctx.font = `1000 ${size}px "Arial Black", "Microsoft YaHei", sans-serif`;
  const tw = Math.min(w * 0.62, ctx.measureText(text).width);
  const bw = tw + size * 0.85;
  const bh = size * 1.6;
  ctx.fillStyle = '#270e1299';
  ctx.fillRect(-bw / 2 + size * 0.1, -bh / 2 + size * 0.14, bw, bh);
  ctx.fillStyle = paper;
  ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
  ctx.strokeStyle = ctx.fillStyle = ink;
  ctx.lineJoin = 'round';
  ctx.lineWidth = size * 0.125;
  ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
  const inset = size * 0.145;
  ctx.lineWidth = size * 0.04;
  ctx.strokeRect(-bw / 2 + inset, -bh / 2 + inset, bw - 2 * inset, bh - 2 * inset);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeText(text, 0, size * 0.035, tw);
  ctx.fillText(text, 0, size * 0.035, tw);

  // Dry rubber leaves the same flecks on every frame, even while the stamp bounces.
  ctx.fillStyle = paper;
  for (let i = 0; i < 155; i++) {
    const x = ((i * 97) % 157 / 156 - 0.5) * bw;
    const y = i % 3 ? ((i * i * 29) % 163 / 162 - 0.5) * bh : (i % 2 ? -1 : 1) * bh / 2;
    ctx.fillRect(x, y, size * (0.02 + i % 5 * 0.015), size * (0.015 + i % 4 * 0.012));
  }
  ctx.restore();
}

function drawParticles(ctx: CanvasRenderingContext2D, particles: Particle[]): void {
  for (const p of particles) {
    const t = p.life / p.maxLife;
    const alpha = clamp(1 - t * t, 0, 1);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;

    if (p.kind === 'sweat') {
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(0, -p.size * 1.25);
      ctx.quadraticCurveTo(p.size * 0.9, p.size * 0.2, 0, p.size);
      ctx.quadraticCurveTo(-p.size * 0.9, p.size * 0.2, 0, -p.size * 1.25);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (p.kind === 'puff') {
      ctx.fillStyle = p.color;
      const rad = p.size * (0.7 + t * 0.7);
      ctx.beginPath();
      ctx.arc(0, 0, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (p.kind === 'spark') {
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(0, -p.size * 1.4);
      ctx.lineTo(p.size * 0.45, -p.size * 0.25);
      ctx.lineTo(p.size * 1.3, 0);
      ctx.lineTo(p.size * 0.3, p.size * 0.4);
      ctx.lineTo(0, p.size * 1.4);
      ctx.lineTo(-p.size * 0.4, p.size * 0.2);
      ctx.lineTo(-p.size * 1.25, 0);
      ctx.lineTo(-p.size * 0.35, -p.size * 0.35);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (p.kind === 'star') {
      ctx.fillStyle = p.color;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const rr = i % 2 === 0 ? p.size : p.size * 0.45;
        const a = (Math.PI * i) / 5;
        const px = Math.cos(a) * rr;
        const py = Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }
}

function drawInCanvasHud(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: Act1State,
  timeSec: number,
  playerX: number,
  locatorHalfW: number
): number {
  const total = sumSizes(state.sizes);
  const cap = state.capacity;
  const overloaded = total > cap;
  const perfect = total === cap;
  const scaleUnit = clamp(Math.min(w / 760, h / 460), 0.52, 1.15);

  const shutterMs = state.shotDurationMs - REVEAL_WINDOW_MS;
  const remainSec = Math.max(0, (shutterMs - state.shotElapsedMs) / 1000);

  // On a narrow tube the warning temporarily owns this row instead of
  // squeezing a whole sentence between the two timer chips.
  ctx.save();
  const wideWarning = state.eventWarning && w < 540;
  if (wideWarning) ctx.globalAlpha = 0;
  const topY = topSafeY;
  const badgeH = Math.max(21, Math.round(26 * scaleUnit));
  const warningH = Math.max(23, 40 * scaleUnit);
  const badgeFont = Math.max(11, Math.round(13 * scaleUnit));
  ctx.font = `900 ${badgeFont}px "Noto Sans SC", "Arial Black", sans-serif`;

  const shotLabel = `SHOT ${state.shotIndex + 1}/${state.totalShots}${state.isFinalShot ? ' ×2' : ''}`;
  const shotW = Math.min(w * 0.235, ctx.measureText(shotLabel).width + 20 * scaleUnit);

  ctx.fillStyle = state.isFinalShot ? '#f59e0b' : 'rgba(20, 20, 20, 0.84)';
  ctx.strokeStyle = state.isFinalShot ? '#fef08a' : '#f8fafc';
  ctx.lineWidth = 2.2;
  drawRoundedRectPath(ctx, 12, topY, shotW, badgeH, 7);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = state.isFinalShot ? INK : '#fef08a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(shotLabel, 12 + 8 * scaleUnit, topY + badgeH * 0.5, shotW - 16 * scaleUnit);

  // Top-right shutter countdown / RESCUE alert pill
  const cdLabel =
    state.phase === 'reveal'
      ? t('📸 咔嚓!', '📸 SNAP!')
      : state.phase === 'rescue'
        ? `${t('呼气!', 'SHRINK!')} ${remainSec.toFixed(1)}s`
        : `${t('快门', 'SNAP')} ${remainSec.toFixed(1)}s`;
  const cdW = Math.min(w * 0.235, ctx.measureText(cdLabel).width + 22 * scaleUnit);
  const cdX = w - 12 - cdW;
  const left = playerX - locatorHalfW, right = playerX + locatorHalfW;
  let clearY = topY;
  if (!wideWarning && (left < 12 + shotW || right > cdX)) clearY += badgeH + 3;
  const rescuePulse = state.phase === 'rescue' && Math.sin(timeSec * 24) > 0;

  ctx.fillStyle =
    state.phase === 'rescue'
      ? rescuePulse
        ? '#ea580c'
        : '#f59e0b'
      : overloaded
        ? '#dc2626'
        : 'rgba(20, 20, 20, 0.84)';
  ctx.strokeStyle = state.phase === 'rescue' ? '#fef08a' : '#ffffff';
  ctx.lineWidth = 2.2;
  drawRoundedRectPath(ctx, cdX, topY, cdW, badgeH, 7);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(cdLabel, cdX + cdW * 0.5, topY + badgeH * 0.5, cdW - 12 * scaleUnit);

  ctx.globalAlpha = 1;
  // A single unbroken pressure ribbon. The three colors match the glass.
  const barH = Math.max(17, 24 * scaleUnit);
  const barW = Math.min(w * 0.62, 366 * scaleUnit);
  const x = (w - barW) / 2;
  const y = h - barH - Math.max(5, 9 * scaleUnit);
  const color = overloaded ? (Math.sin(timeSec * 20) > 0 ? '#ff2447' : '#ff7871')
    : perfect ? '#ffda32' : '#32eba4';
  const labelW = getLang() === 'en' ? Math.min(barW * 0.48, barH * 5.5) : Math.min(barW * 0.39, barH * 3.7);
  const trackW = barW - labelW - barH * 0.6;
  const trackH = barH * 0.43;
  ctx.fillStyle = '#211520';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  drawRoundedRectPath(ctx, x, y, barW, barH, barH / 2);
  ctx.fill();
  ctx.stroke();
  ctx.save();
  ctx.translate(x + barH * 0.5, y + barH / 2);
  drawRoundedRectPath(ctx, 0, -trackH / 2, trackW, trackH, trackH / 2);
  ctx.clip();
  ctx.fillStyle = '#513b41';
  ctx.fillRect(0, -trackH / 2, trackW, trackH);
  const fillW = trackW * Math.min(1, total / cap);
  ctx.fillStyle = color;
  ctx.fillRect(0, -trackH / 2, fillW, trackH);
  ctx.fillStyle = '#fff9';
  ctx.fillRect(0, -trackH * 0.38, fillW, trackH * 0.16);
  ctx.fillStyle = '#fffceb';
  ctx.fillRect(fillW - 3, -trackH / 2, 3, trackH);
  ctx.restore();
  ctx.font = `900 ${barH * 0.68}px "Microsoft YaHei", sans-serif`;
  ctx.fillStyle = overloaded ? '#ff9389' : color;
  ctx.textAlign = 'center';
  ctx.fillText(pressureLabel(total, cap), x + barW - labelW / 2, y + barH * 0.53, labelW - 6);

  if (state.eventWarning) {
    const remain = state.eventTriggerAtMs - state.shotElapsedMs;
    const countdown = state.eventType === 'ac_sneeze' ? ` ${(Math.ceil(remain / 100) / 10).toFixed(1)}s` : '';
    const finale = wideWarning && state.isFinalShot ? ' ×2' : '';
    const label = EVENT_LABELS[state.eventType] + countdown + finale;
    const width = wideWarning ? w * 0.88 : Math.min(w - 2 * (Math.max(cdW, shotW) + 19), 510 * scaleUnit);
    const height = warningH;
    if (Math.abs(playerX - w / 2) < width / 2 + locatorHalfW + 4) clearY = topY + height * 1.05 + 5;
    const hot = remain <= EVENT_WARNING_MS && Math.floor(remain / 150) % 2 === 0;
    ctx.translate(w / 2, topY + height / 2 + 2);
    ctx.scale(width / 440, height / 40);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-220, -19);
    ctx.lineTo(220, -19);
    ctx.lineTo(206, -2);
    ctx.lineTo(218, 19);
    ctx.lineTo(-218, 19);
    ctx.lineTo(-206, 2);
    ctx.closePath();
    ctx.fillStyle = hot ? '#ea1231' : '#ffe13c';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.fill();
    ctx.strokeStyle = hot ? '#ffeb43' : '#ec2430';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = '1000 27px "Microsoft YaHei", sans-serif';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.fillStyle = hot ? '#ffe947' : '#fffdf0';
    ctx.strokeText(label, 0, 1, 398);
    ctx.fillText(label, 0, 1, 398);
  }
  ctx.restore();
  return clearY;
}

function pressureLabel(total: number, capacity: number): string {
  return total > capacity ? t('要爆了!', 'ABOUT TO POP!') : total === capacity ? t('刚刚好!', 'PERFECT FIT!') : t('还能鼓!', 'ROOM LEFT!');
}

function makeDefaultSeats(): SeatMeta[] {
  const names = [t('小黄', 'Sunny'), t('小粉', 'Pinky'), t('小蓝', 'Blue'), t('小绿', 'Mint')];
  return [0, 1, 2, 3].map((idx) => ({
    seatId: idx as SeatId,
    playerId: `seat-${idx}`,
    name: names[idx],
    isBot: idx !== 0,
    botPersona: DEFAULT_PERSONAS[idx],
    color: FALLBACK_COLORS[idx],
    accent: FALLBACK_COLORS[idx],
    symbol: FALLBACK_SYMBOLS[idx],
    avatar: {
      colorIndex: idx,
      hatId: 'grad',
      glassesId: 'none',
      badgeId: (['star', 'heart', 'diamond', 'club'] as const)[idx],
    },
    score: 0,
    actScores: [0, 0, 0],
    stats: { bigCount: 0, rescueCount: 0, failCount: 0, perfectCount: 0 },
  }));
}

// ---------------------------------------------------------------------------
// Exported Act 1 Module
// ---------------------------------------------------------------------------

// Draw the airborne accessories behind the cast. Their arcs are anchored to
// the glass, so even a second-row fish throws its hat above the first row.
function drawFlyingHats(
  ctx: CanvasRenderingContext2D, w: number, h: number, top: number,
  indices: number[], seats: SeatMeta[], age: number, assets: AssetBundle
): void {
  const t = clamp(age / (REVEAL_WINDOW_MS / 1000), 0, 1);
  const arc = 4 * t * (1 - t);
  const radius = Math.min(w * 0.064, h * 0.092, (h * 0.38 - top) * 0.33);
  if (radius < 2) return;
  indices.forEach((i, k) => {
    const seat = seats[i];
    const side = (indices.length === 1 ? i < 2 : k < indices.length / 2) ? -1 : 1;
    const inner = indices.length > 2 && k > 0 && k < indices.length - 1;
    const x = w * (0.5 + side * ((inner ? 0.246 : 0.377) + (t - 0.5) * 0.04));
    const y = lerp(h * 0.36 - radius * 0.5, top + radius * (inner ? 1.42 : 0.95), arc);
    const angle = side * (0.28 + t * (5.2 + i * 0.8));
    const hat = seat.avatar?.hatId || 'grad';
    // Rotate about the accessory's centre, not the brim.
    const center = radius * (hat === 'headband' ? -0.15 : 0.34);
    drawGradHat(ctx, x - Math.sin(angle) * center, y + Math.cos(angle) * center,
      radius, angle, hat, seat.accent || seat.color, assets);
  });
}

function drawColdFront(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, opacity: number): void {
  ctx.save();
  ctx.globalAlpha = opacity;
  const mist = ctx.createLinearGradient(0, 0, w, 0);
  mist.addColorStop(0, '#cdfcffed');
  mist.addColorStop(0.24, '#49deff33');
  mist.addColorStop(0.73, '#65ffff20');
  mist.addColorStop(1, '#b5efffd9');
  ctx.fillStyle = mist;
  ctx.fillRect(0, 0, w, h);
  ctx.lineCap = 'round';
  for (let i = 0; i < 28; i++) {
    const phase = t * (0.8 + (i % 5) * 0.19) + i * 0.382;
    const x = w * (1.35 - (phase % 1) * 1.6);
    const y = h * (0.09 + ((i * 17) % 28) / 32 + Math.sin(phase * 9) * 0.05);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(w / 740, Math.min(w / 740, h / 400));
    ctx.beginPath();
    if (i % 3 === 0) {
      ctx.moveTo(185, -11);
      ctx.bezierCurveTo(90, -12, -36, 33, -5, -6);
      ctx.quadraticCurveTo(9, -21, 11, -4);
      ctx.moveTo(53, 8);
      ctx.lineTo(150, 1);
    } else {
      ctx.rotate(phase * 6);
      for (let j = 0; j < 6; j++) {
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -13);
        ctx.moveTo(-4, -10);
        ctx.lineTo(0, -6);
        ctx.lineTo(4, -10);
        ctx.rotate(Math.PI / 3);
      }
    }
    ctx.lineWidth = i % 3 ? 5 : 9;
    ctx.strokeStyle = '#087db4';
    ctx.stroke();
    ctx.lineWidth = i % 3 ? 3 : 5;
    ctx.strokeStyle = '#f4ffff';
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawSpotlight(ctx: CanvasRenderingContext2D, w: number, bottom: number, x: number, sweep: number): void {
  const source = w * (x < w / 2 ? 0.63 : 0.37);
  const target = lerp(w - x, x, 1 - (1 - sweep) ** 3);
  const radius = w * 0.157;
  ctx.save();
  ctx.fillStyle = 'rgba(32, 11, 40, 0.27)';
  ctx.fillRect(0, 0, w, bottom);
  const truss = bottom * 0.07;
  const beam = ctx.createLinearGradient(source, truss, target, bottom);
  beam.addColorStop(0, '#fffdd8ef');
  beam.addColorStop(0.55, '#ffbf1966');
  beam.addColorStop(1, '#ffef8166');
  ctx.globalCompositeOperation = 'lighter';
  for (const width of [1, 0.72, 0.35]) {
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(source - w * 0.021, truss);
    ctx.lineTo(target - radius * width, bottom);
    ctx.lineTo(target + radius * width, bottom);
    ctx.lineTo(source + w * 0.021, truss);
    ctx.fill();
    ctx.globalAlpha = 0.38;
  }
  ctx.fillStyle = '#ffe36a';
  ctx.beginPath();
  ctx.ellipse(target, bottom, radius, radius * 0.16, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawFishCallout(
  ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, time: number, star: boolean, local = false
): void {
  ctx.save();
  ctx.translate(x, y + Math.sin(time * 11) * 5 * scale);
  ctx.rotate(-0.095 + 0.08 * Math.sin(time * 14));
  ctx.scale(scale, scale);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  const points = star ? 22 : 32;
  for (let i = 0; i < points; i++) {
    const angle = i * 2 * Math.PI / points;
    const r = i % 2 ? 0.75 : 1;
    ctx.lineTo(Math.cos(angle) * r * 97, Math.sin(angle) * r * 42);
  }
  ctx.closePath();
  ctx.fillStyle = star ? '#ffd223' : '#efffff';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.fill();
  ctx.font = '1000 35px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = '#fff7dc';
  ctx.fillStyle = star ? '#8e230c' : '#dc1535';
  const label = star ? (local ? t('★ 你 ×2!', '★ YOU ×2!') : t('★ C位 ×2!', '★ ×2 SPOT!')) : t('阿嚏!!', 'ACHOO!!');
  ctx.strokeText(label, 0, 2, 138);
  ctx.fillText(label, 0, 2, 138);
  if (star) {
    const starX = Math.sin(time * 5) * 72;
    ctx.fillStyle = '#fffa8133';
    ctx.beginPath();
    ctx.arc(starX, -23, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fffa8177';
    ctx.beginPath();
    ctx.arc(starX, -23, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffed';
    ctx.font = '900 36px serif';
    ctx.fillText('✦', starX, -23);
  }
  ctx.restore();
}

function drawZoomFinder(
  ctx: CanvasRenderingContext2D, cx: number, cy: number, width: number, height: number, age: number, scale: number
): void {
  ctx.save();
  ctx.translate(cx, cy);
  // Snap to the cropped frame over the last 160ms of the warning.
  const slam = clamp(-age / 160, 0, 1);
  const halfW = width * 0.5 + scale * (12 + 90 * slam);
  const halfH = height * 0.5 + scale * (10 + 32 * slam);
  const length = Math.min(55 * scale, halfH * 0.68);
  ctx.beginPath();
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    ctx.moveTo(sx * (halfW - length), sy * halfH);
    ctx.lineTo(sx * halfW, sy * halfH);
    ctx.lineTo(sx * halfW, sy * (halfH - length));
  }
  strokeGlow(ctx, '#ff0014', 10 * scale, 14 * scale);
  ctx.lineWidth = 15 * scale;
  ctx.strokeStyle = '#fff9df';
  ctx.stroke();
  ctx.strokeStyle = '#ed002d';
  ctx.lineWidth = 10 * scale;
  ctx.stroke();
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.arc(0, 0, 24, 0, 2 * Math.PI);
  for (let i = 0; i < 4; i++) {
    ctx.moveTo(7, 0);
    ctx.lineTo(38, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#fff8de';
  ctx.stroke();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#e3002d';
  ctx.stroke();
  ctx.translate(0, -height / (2 * scale) - 6);
  ctx.fillStyle = Math.sin(age * 0.025) > 0 ? '#e70029' : '#91001c';
  drawRoundedRectPath(ctx, -111, -17, 222, 34, 5);
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fffee3';
  ctx.font = '900 21px "Arial Black", sans-serif';
  ctx.fillText('[ REC ZOOM 1.5x ]', 0, 1, 204);
  ctx.restore();
}

function drawPhoto(
  ctx: CanvasRenderingContext2D, w: number, h: number, state: Act1State,
  seats: SeatMeta[], mySeatId: SeatId, assets: AssetBundle, cache: VisualCache,
  timeSec: number, mode: PhotoMode
): void {
  const live = mode === 'live';
  const main = live || mode === 'preview';
  const cast = seats?.length >= 4 ? seats : makeDefaultSeats();
  const reveal = state.phase === 'reveal';
  const failed = reveal && state.outcome === 'fail';
  const total = sumSizes(state.sizes);
  const excess = Math.max(0, total - state.capacity);
  const squished = [0, 1, 2, 3].filter(i => failed && state.squishedSeats[i]);
  const scale = clamp(Math.min(w / 760, h / 460), 0.56, 1.12);
  const plateY = h - Math.max(39, 56 * scale);
  const bottom = live ? plateY - Math.max(24, scale * 32) : h * 0.98;
  const top = h * (main ? 0.405 : 0.355);
  const frameH = Math.max(1, bottom - top);
  const stageY = top + frameH / 2;
  const unit = w * 0.88 / 10.6;
  const age = state.shotElapsedMs - state.eventTriggerAtMs;
  const active = live && !reveal && (state.eventWarning || state.eventTriggered);
  const spotlight = active && state.eventType === 'spotlight';
  const cold = active && state.eventType === 'ac_sneeze';
  const crop = active && state.eventType === 'zoom_crop';
  const slide = failed ? 0 : cache.principalSlide;
  // Principal pushes just the right edge. Zoom closes both sides.
  const capacityWidth = (capacity: number) => w * (0.46 + 0.08 * (capacity - 5));
  const frameW = capacityWidth(cache.visualCapacity) - w * 0.046 * slide;
  const frameX = slide ? (w - capacityWidth(state.baseCapacity) + frameW) / 2 : w / 2;
  const colWidth = Math.min(w * 0.236, 178 * scale);
  const column = (i: number) => w / 2 + (i - 1.5) * colWidth;
  const widths = cache.seats.map(sa => sa.slotW * unit * 0.96);
  const totalWidth = widths.reduce((a, b) => a + b, 0);
  const fit = Math.min(1, w * (0.94 - slide * 0.24) / totalWidth);
  let cursor = frameX - totalWidth * fit / 2;
  const centers = widths.map(width => {
    cursor += width * fit;
    return cursor - width * fit / 2;
  });

  ctx.save();
  drawBackdrop(ctx, w, h, assets, cache.zoomAmount, timeSec, cache.petals, mode);
  if (excess || (reveal && state.outcome === 'perfect')) {
    drawComicSpeedlines(ctx, w, h, failed ? 0.72 : reveal ? 0.54 : Math.min(0.55, 0.18 + excess * 0.1),
      timeSec, failed ? '#211226' : excess ? '#d21a23' : '#ffe780');
  }

  // Only the stage shakes. The scroll, SHOT badge, shutter and nameplates stay registered.
  ctx.save();
  const shake = main && cache.shakeMag > 0.25 ? cache.shakeMag : 0;
  const shakeX = Math.sin(timeSec * 93) * shake, shakeY = Math.cos(timeSec * 83) * shake * 0.6;
  ctx.translate(shakeX, shakeY);
  const locator = playerLocator(live, state.simNowMs, timeSec * 1000, w, h);
  let playerX = 0, playerTop = 0;
  if (spotlight) {
    const sweep = clamp(1 + age / EVENT_WARNING_MS, 0, 1);
    drawSpotlight(ctx, w, bottom, centers[state.spotlightSeat], sweep);
  }
  if (live || (!failed && mode !== 'print')) {
    drawBowingPhotoFrame(ctx, frameX, stageY, frameW, frameH, excess, total === state.capacity,
      state.phase === 'rescue', state.isFinalShot, timeSec, main);
  }
  const baseR = Math.min(unit * 1.07, h * (live ? 0.145 : 0.18));
  cache.seats.forEach((sa, i) => {
    if (squished.includes(i)) return;
    const sz = state.sizes[i];
    const chills = cold && state.sneezeSeats.includes(i as SeatId) ? clamp(1 - age / 550, 0, 1) : 0;
    const panic = chills > 0 || excess > 0 || (state.phase === 'rescue' && sz === 3);
    const x = centers[i] + chills * 10 * scale * Math.sin(age * 0.12);
    const headTop = drawPufferCharacter(ctx, x,
      stageY + frameH * 0.045 + sa.hopY + chills * 6 * Math.cos(age * 0.09), baseR,
      sa.scaleX, sa.scaleY, sz, cast[i], panic ? 'panic' : 'normal',
      sa.gazeX, sa.hatBounce, timeSec, assets, false, main);
    if (cast[i].seatId === mySeatId) {
      playerX = x + shakeX;
      playerTop = headTop + shakeY;
    }
  });
  if (slide > 0.02) {
    const pr = Math.min(w * 0.105, h * 0.161, frameH * 0.47);
    const px = lerp(w + pr * 1.45, Math.min(w - pr * 1.15, frameX + frameW / 2 + pr * 1.32), slide);
    const impact = mode === 'print' ? 0 : clamp(1 - Math.abs(age) / 410, 0, 1);
    drawOctopusPrincipal(ctx, px, stageY - frameH * 0.16, pr, timeSec, impact);
  }
  if (squished.length) {
    const sky = live ? topSafeY + Math.max(24, 30 * scale) : main ? 38 : h * 0.06;
    drawFlyingHats(ctx, w, h, sky, squished, cast, cache.revealAgeSec, assets);
    const count = squished.length;
    const twoRows = count === 4;
    const columns = twoRows ? 2 : count;
    const glassTop = top - h * 0.035;
    const depth = bottom - glassTop;
    const rx = Math.min(w * (columns === 1 ? 0.37 : 0.472 / columns), h * 0.46);
    const ry = Math.min(rx * 1.05, depth * (twoRows ? 0.278 : 0.53));
    squished.forEach((i, k) => {
      const sa = cache.seats[i];
      const x = w * ((k % columns + 0.5) / columns);
      const row = twoRows ? (k < 2 ? 0.255 : 0.755)
        : count === 3 ? (k === 1 ? 0.39 : 0.59) : 0.53;
      const y = glassTop + depth * row;
      const pop = lerp(0.62, 1, sa.lunge);
      const squash = 1 + 0.1 * Math.sin(cache.revealAgeSec * 28) * (1 - sa.lunge);
      drawPufferCharacter(ctx, x, y, baseR * pop, rx * squash / baseR, ry / (baseR * squash),
        state.sizes[i], cast[i], 'squish', 0, 0, timeSec, assets, true, main);
    });
  }
  ctx.restore();

  if (main) drawParticles(ctx, cache.particles);
  if (cold && age < 900) {
    drawColdFront(ctx, w, h, timeSec, clamp(1 - age / 900, 0, 1) * 0.82);
  }
  if (crop && age > -480 && age < 920) {
    drawZoomFinder(ctx, frameX, stageY, frameW, frameH, age, scale);
  }
  if (state.eventTriggered && (spotlight || (cold && age < 830))) {
    const targets = spotlight ? [state.spotlightSeat] : state.sneezeSeats;
    const s = Math.min(scale, w / 790);
    const half = 105 * s;
    const y = Math.max(topSafeY + 50 * s, top - 5 * s);
    let previousX = -half;
    targets.forEach((seat, n) => {
      const x = clamp(centers[seat], previousX + 2 * half, w - half - (targets.length - 1 - n) * 2 * half);
      previousX = x;
      // The opening spotlight can land on the local fish. Tuck its burst
      // beside the locator until the two can share the same column again.
      if (locator && spotlight && Math.abs(x - playerX) < half + 42 * locator.scale) {
        const local = seat === mySeatId;
        const side = local ? (playerX < w / 2 ? 1 : -1) : Math.sign(seat - mySeatId);
        const edge = playerX + side * (42 * locator.scale + 3);
        const radius = Math.max(1, Math.min(half * 0.72, (side < 0 ? edge : w - edge) / 2));
        const burstX = local ? edge + side * radius
          : side < 0 ? clamp(x, radius, edge - radius) : clamp(x, edge + radius, w - radius);
        drawFishCallout(ctx, burstX, y, radius / 105, timeSec, true, local);
      } else {
        drawFishCallout(ctx, x, y, s, timeSec, spotlight);
      }
    });
  }
  if (reveal && state.stampText) {
    const stampW = Math.min(w, h * 1.6) * (live ? 0.81 : 0.94);
    const stamp = mode === 'print' ? state.stampText : photoStamp(state);
    drawStamp(ctx, w / 2, bottom - stampW * (failed ? 0.055 : 0.061), stamp, state.outcome,
      clamp(cache.stampScale, 0.8, 1.13), stampW);
  }

  if (live) {
    for (let i = 0; i < 4; i++) {
      const seat = cast[i];
      drawSeatNameplate(ctx, column(i), plateY, seat, seat.seatId === mySeatId,
        failed && state.squishedSeats[i], scale, colWidth);
    }
    if (reveal) {
      const size = Math.max(14, 21 * scale);
      ctx.font = `900 ${size}px "Arial Black", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(3, size * 0.22);
      ctx.strokeStyle = INK;
      const y = top + size * (0.9 - 0.65 * clamp(cache.revealAgeSec / 0.45, 0, 1));
      state.shotScores.forEach((pts, i) => {
        const label = pts === 0 ? '0' : `+${pts}`;
        ctx.fillStyle = pts === 0 ? '#ff6157' : '#ffe972';
        ctx.strokeText(label, column(i), y);
        ctx.fillText(label, column(i), y);
      });
    }
    const hudBottom = drawInCanvasHud(ctx, w, h, state, timeSec, playerX, locator ? 40 * locator.scale + 4 : 0);
    if (locator) drawPlayerLocator(ctx, locator, playerX, playerTop, hudBottom);
  }
  if (cache.flashAlpha > 0.01) {
    ctx.fillStyle = `rgba(255,255,255,${cache.flashAlpha})`;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

// The director can request the HUD before rendering, without passing a seat.
let localSeatId: SeatId = 0;

export const act1Puffer = {
  id: 1,
  camLabel: 'STUDIO CAM 1',
  get titleZh() { return t('拍照了，都瘦一点！', 'PUFF! Class Photo Chaos'); },
  titleEn: 'PUFF! Class Photo Chaos',
  get verbCardZh() { return t('鼓大脸多拿分，挤爆相框最胖的糊玻璃！', 'Puff big to score — bust the frame & biggest fish squish!'); },
  verbCardEn: 'Puff big to score — bust the frame & biggest fish squish!',
  get minusLabel() { return t('缩小', 'SHRINK'); },
  get plusLabel() { return t('变大', 'PUFF!'); },
  get quickChats(): ActModule['quickChats'] {
    return [t('别吸了!', 'Stop puffing!'), t('我来缩!', 'I’ll shrink!'), t('再大点!', 'Go bigger!'), t('谁又吸!', 'Who puffed?!')];
  },

  createInitialState(seed: number, isSingleActMode: boolean): Act1State {
    const state: Act1State = {
      seed,
      isSingleActMode,
      shotIndex: 0,
      totalShots: getSchedule(isSingleActMode).length,
      shotElapsedMs: 0,
      shotDurationMs: 5000,
      phase: 'adjust',

      baseCapacity: 9,
      capacity: 9,
      isFinalShot: false,

      eventType: 'none',
      eventWarning: false,
      eventTriggered: false,
      eventWarnAtMs: 0,
      eventTriggerAtMs: 0,
      spotlightSeat: 0,
      sneezeSeats: [],

      sizes: [2, 2, 2, 2],
      lastInputMs: [-10000, -10000, -10000, -10000],
      lastActorSeat: -1,
      lastActorDir: 0,
      lastActorAtMs: -10000,

      rescuedSeats: [false, false, false, false],
      wasOverloadedInRescue: false,

      outcome: 'none',
      shotScores: [0, 0, 0, 0],
      squishedSeats: [false, false, false, false],
      stampText: '',
      captionText: '',
      shutterCount: 0,

      simNowMs: 0,
      rngState: (seed ^ 0x5f3759df) >>> 0 || 123456,
      creakWarned: false,
      rescueWarned: false,
      pendingSfx: [],

      botThinkRemainMs: [420, 680, 920, 1140],
      botMemoryActorAtMs: [-10000, -10000, -10000, -10000],
    };

    applyShotSpec(state, 0, 0);
    return state;
  },

  applyInput(state: Act1State, seatId: SeatId, dir: ActionDir, nowMs: number): boolean {
    if (seatId < 0 || seatId > 3) return false;
    if (state.phase === 'reveal') return false;

    // CRITICAL RESCUE WINDOW: Only dir === -1 (exhale!) allowed during last 0.8s before shutter lock!
    if (state.phase === 'rescue' && dir === 1) {
      return false;
    }

    const lastMs = state.lastInputMs[seatId];
    if (nowMs >= lastMs && nowMs - lastMs < INPUT_COOLDOWN_MS) {
      return false;
    }

    const cur = state.sizes[seatId];
    const next = clamp(cur + dir, 1, 3) as PufferSize;
    if (next === cur) {
      return false;
    }

    const prevTotal = sumSizes(state.sizes);
    state.sizes[seatId] = next;
    state.lastInputMs[seatId] = nowMs;
    state.lastActorSeat = seatId;
    state.lastActorDir = dir;
    state.lastActorAtMs = state.simNowMs;

    // Track clutch rescue exhale during rescue window while overloaded
    if (state.phase === 'rescue' && dir === -1 && prevTotal > state.capacity) {
      state.wasOverloadedInRescue = true;
      state.rescuedSeats[seatId] = true;
    }

    if (state.pendingSfx.length < 8) {
      state.pendingSfx.push(dir === 1 ? 'puff' : 'deflate');
    }

    return true;
  },

  tickHost(state: Act1State, dtMs: number, ctx: ActContext): void {
    const dt = clamp(dtMs, 0, 250);
    state.simNowMs += dt;
    state.shotElapsedMs += dt;
    tickPhotoEvent(state, dt, ctx);

    // Drain SFX emitted by valid player/bot inputs
    const total = sumSizes(state.sizes);
    while (state.pendingSfx.length > 0) {
      const sfx = state.pendingSfx.shift();
      if (sfx) {
        const pressure = clamp(total / Math.max(1, state.capacity), 0.35, 1.15);
        ctx.emitSfx({ type: sfx, intensity: pressure });
      }
    }

    // Overload frame creak feedback
    if (state.phase !== 'reveal') {
      if (total > state.capacity) {
        if (!state.creakWarned) {
          state.creakWarned = true;
          ctx.emitSfx({
            type: 'creak',
            intensity: clamp(0.45 + (total - state.capacity) * 0.22, 0.45, 1),
          });
        }
      } else {
        state.creakWarned = false;
      }
    }

    const rescueStartMs = state.shotDurationMs - RESCUE_WINDOW_MS - REVEAL_WINDOW_MS;
    const shutterMs = state.shotDurationMs - REVEAL_WINDOW_MS;

    // Enter critical 0.8s RESCUE ONLY window
    if (state.phase === 'adjust' && state.shotElapsedMs >= rescueStartMs) {
      state.phase = 'rescue';
      if (!state.rescueWarned) {
        state.rescueWarned = true;
        ctx.emitSfx({ type: 'warn', intensity: 0.65 });
      }
      if (total > state.capacity) {
        state.wasOverloadedInRescue = true;
      }
    }

    // Shutter lock & dramatic reveal!
    if (state.phase !== 'reveal' && state.shotElapsedMs >= shutterMs) {
      resolveShot(state, ctx);
    }

    // Advance to next shot after 0.8s reveal freeze-frame
    if (state.phase === 'reveal' && state.shotElapsedMs >= state.shotDurationMs) {
      if (state.shotIndex + 1 < state.totalShots) {
        const carry = clamp(state.shotElapsedMs - state.shotDurationMs, 0, 150);
        applyShotSpec(state, state.shotIndex + 1, carry);
      } else {
        // Hold crisp final reveal freeze-frame until Director transitions
        state.shotElapsedMs = state.shotDurationMs;
      }
    }
  },

  botDecide(state: Act1State, seat: SeatMeta, dtMs: number, nowMs: number): ActionDir | 0 {
    const id = seat.seatId;
    if (state.phase === 'reveal') return 0;

    // Cooldown guard
    const lastMs = state.lastInputMs[id];
    if (nowMs >= lastMs && nowMs - lastMs < INPUT_COOLDOWN_MS) {
      return 0;
    }

    // Per-bot desynchronized human reaction timer
    state.botThinkRemainMs[id] -= clamp(dtMs, 0, 250);
    if (state.botThinkRemainMs[id] > 0) {
      return 0;
    }

    const persona = seat.botPersona ?? DEFAULT_PERSONAS[id];
    const r1 = nextRng(state);
    const r2 = nextRng(state);

    // Schedule next independent reaction delay (staggered so bots never sync!)
    if (persona === 'greedy') {
      state.botThinkRemainMs[id] = 320 + Math.floor(r1 * 230);
    } else if (persona === 'honest') {
      state.botThinkRemainMs[id] = 360 + Math.floor(r1 * 250);
    } else {
      // copycat: ~350-650ms human reaction delay
      state.botThinkRemainMs[id] = 350 + Math.floor(r1 * 300);
    }

    const sz = state.sizes[id];
    const total = sumSizes(state.sizes);
    const largest = Math.max(state.sizes[0], state.sizes[1], state.sizes[2], state.sizes[3]);
    const cap = state.capacity;
    const isRescue = state.phase === 'rescue';
    const shutterMs = state.shotDurationMs - REVEAL_WINDOW_MS;
    const timeToShutter = shutterMs - state.shotElapsedMs;

    if (persona === 'greedy') {
      if (isRescue) {
        // Stubbornly holds size 3 unless hugely overloaded, creating hilarious multi-squish moments!
        if (total > cap && sz > 1) {
          if (total >= cap + 2 && r2 < 0.52) return -1;
          if (sz === largest && r2 < 0.22) return -1;
        }
        return 0;
      }
      // Adjust phase: aggressively chases size 3 and tempts fate!
      if (sz < 3 && total + 1 <= cap && r2 < 0.88) return 1;
      if (sz < 3 && total === cap && timeToShutter > 900 && r2 < 0.56) return 1;
      if (total >= cap + 2 && sz === largest && sz > 1 && r2 < 0.45) return -1;
      return 0;
    }

    if (persona === 'honest') {
      if (isRescue) {
        if (total > cap && sz > 1 && r2 < 0.72) return -1;
        return 0;
      }
      // Adjust phase: tries to rescue frames without auto-solving every shot for the human
      if (total > cap && sz > 1 && r2 < 0.68) return -1;
      if (state.eventWarning && state.eventType !== 'spotlight' && total >= cap && sz > 1 && r2 < 0.55) return -1;
      if (total <= cap - 2 && sz < 3 && r2 < 0.62) return 1;
      if (total === cap - 1 && sz === 1 && r2 < 0.52) return 1;
      if (total === cap - 1 && sz === 2 && timeToShutter > 1600 && r2 < 0.28) return 1;
      return 0;
    }

    // 'copycat': mimics the most recently changed neighbor with 350-650ms human delay!
    const hasNewNeighborAction =
      state.lastActorSeat !== -1 &&
      state.lastActorSeat !== id &&
      state.lastActorAtMs !== state.botMemoryActorAtMs[id];

    if (hasNewNeighborAction) {
      state.botMemoryActorAtMs[id] = state.lastActorAtMs;
      const mimicDir = state.lastActorDir;
      if (mimicDir === -1 && sz > 1) {
        // Mimics exhale — creates hilarious collective over-deflate ("拍了个寂寞!")
        if (r2 < (isRescue ? 0.74 : 0.76)) return -1;
      } else if (mimicDir === 1 && !isRescue && sz < 3) {
        // Gleefully piles onto a neighbor's puff — classic "你别学我啊!" comedy!
        if (total <= cap && r2 < 0.78) return 1;
        if (total === cap + 1 && r2 < 0.48) return 1;
      }
    }

    if (isRescue) {
      if (total > cap && sz === largest && sz > 1 && r2 < 0.45) return -1;
      return 0;
    }

    if (total > cap + 1 && sz > 1 && r2 < 0.5) return -1;
    if (total < cap - 1 && sz < 3 && r2 < 0.45) return 1;
    return 0;
  },

  getHudInfo(state: Act1State, mySeatId: SeatId = localSeatId): ActHudInfo {
    const total = sumSizes(state.sizes);
    const cap = Math.max(1, state.capacity);
    const overloaded = total > cap;
    const perfect = total === cap;
    const shutterMs = state.shotDurationMs - REVEAL_WINDOW_MS;
    const remainSec = Math.max(0, (shutterMs - state.shotElapsedMs) / 1000);

    let suggestedDir: ActionDir | 0 = 0;
    let guideHint: string | undefined;
    if (state.phase !== 'reveal') {
      if (overloaded || state.phase === 'rescue') {
        suggestedDir = -1;
        guideHint = t('快按 − 缩小救场!', 'Tap − to Shrink Fast!');
      } else if (state.shotIndex === 0) {
        if (perfect) {
          guideHint = t('刚刚好！别再鼓啦', 'Perfect! Hold Steady!');
        } else if (state.sizes[mySeatId] < 3) {
          suggestedDir = 1;
          guideHint = t('点 + 鼓大抢分', 'Tap + to Puff Big');
        }
      }
    }

    let statusText = t('还能鼓!', 'ROOM LEFT!');
    if (state.phase === 'reveal') {
      statusText = photoStamp(state) || t('📸 咔嚓!', '📸 SNAP!');
    } else if (state.phase === 'rescue') {
      statusText = t('最后一口！只能瘦！', 'SHRINK ONLY!');
    } else if (state.eventWarning) {
      statusText = EVENT_LABELS[state.eventType];
    } else if (overloaded) {
      statusText = t('要爆了！快呼气！', 'TOO BIG! SHRINK!');
    } else if (perfect) {
      statusText = t('刚刚好！完美毕业照！', 'PERFECT FIT! HOLD!');
    } else if (state.isFinalShot) {
      statusText = t('★ 最终毕业照 ×2 ★', '★ FINAL SHOT ×2 ★');
    }

    return {
      suggestedDir,
      guideHint,
      meterRatio: clamp(total / cap, 0, 1),
      meterLabel: pressureLabel(total, cap),
      danger: overloaded || (state.phase === 'reveal' && state.outcome === 'fail'),
      rescueOnly: state.phase === 'rescue',
      countdownText: state.phase === 'reveal' ? t('📸 咔嚓!', '📸 SNAP!') : `📸 ${remainSec.toFixed(1)}s`,
      statusText,
    };
  },

  render(
    ctx2d: CanvasRenderingContext2D,
    w: number,
    h: number,
    state: Act1State,
    seats: SeatMeta[],
    mySeatId: SeatId,
    dtMs: number,
    elapsedMs: number,
    assets: AssetBundle,
    quality: 'main' | 'mini'
  ): void {
    if (w <= 0 || h <= 0) return;

    const isMain = quality === 'main';
    if (isMain) localSeatId = mySeatId;
    const cache = visualCaches[quality];
    updateVisualCache(cache, state, dtMs > 0 ? dtMs / 1000 : 1 / 60, w, h, isMain);
    drawPhoto(ctx2d, w, h, state, seats, mySeatId, assets, cache, elapsedMs / 1000,
      isMain ? (state.isPreview ? 'preview' : 'live') : 'mini');
  },

  renderSnapshot(
    ctx2d: CanvasRenderingContext2D,
    w: number,
    h: number,
    snap: ActSnapshot,
    assets: AssetBundle
  ): void {
    if (w <= 0 || h <= 0) return;

    // Freeze a separate copy so rendering a print never advances the live springs.
    const copy = snap.stateCopy as Partial<Act1SnapshotCopy>;
    const state = Object.assign(act1Puffer.createInitialState(1, false), copy);
    state.phase = 'reveal';
    state.outcome = snap.outcome;
    state.stampText = snap.stampText === 'ON AIR!' ? snap.stampText : photoStamp(state);
    // ResultModal reads the caption after drawing, including on replay by a different locale.
    if (copy?.sizes && copy.anyRescued !== undefined && !Object.isFrozen(snap)) {
      snap.caption = photoCaption(state, snap.seatsCopy, copy.anyRescued);
    }
    if (snap.outcome === 'fail' && !copy?.squishedSeats) {
      state.squishedSeats = [true, true, false, false];
    }
    const cache = makeVisualCache();
    cache.revealAgeSec = 0.38;
    cache.stampScale = 1;
    cache.visualCapacity = state.capacity;
    cache.zoomAmount = Number(state.eventTriggered && state.eventType === 'zoom_crop');
    cache.principalSlide = Number(state.eventTriggered && state.eventType === 'principal');
    cache.seats.forEach((sa, i) => {
      sa.slotW = state.sizes[i];
      sa.scaleX = sa.scaleY = SIZE_SCALES[state.sizes[i]];
      sa.lunge = 1;
    });
    drawPhoto(ctx2d, w, h, state, snap.seatsCopy, 0, assets, cache, 1.4, 'print');
  },
} satisfies ActModule<Act1State>;
