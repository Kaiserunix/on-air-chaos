import {
  AmbientLight, BackSide, BufferGeometry, CatmullRomCurve3, ConeGeometry, CylinderGeometry,
  DataTexture, DirectionalLight, Float32BufferAttribute, Group, MathUtils, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, MeshToonMaterial, NearestFilter, PerspectiveCamera, PointLight, Quaternion, RedFormat,
  Scene, SphereGeometry, TorusGeometry, TubeGeometry, Vector3, WebGLRenderer,
  type Material, type Object3D,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type {
  ActContext, ActHudInfo, ActModule, ActionDir, AssetBundle, HoldDir,
  SeatHolds, SeatId, SeatMeta,
} from '../engine/types';
import { getLang, t } from '../engine/i18n';
import { drawBackdropVeil, drawPlayerLocator, playerLocator } from './act1Puffer';

type Four = [number, number, number, number];
type Canvas = CanvasRenderingContext2D;
type Quality = 'main' | 'mini';
export type Act2Phase = 'adjust' | 'rescue' | 'reveal';
export type Act2Outcome = 'none' | 'weak' | 'safe' | 'perfect' | 'wig_gone';

const SEATS = [0, 1, 2, 3] as const;
const SIDES = [-1, 1] as const;
const ROUND_MS = 5000;
const BLOW_MS = ROUND_MS - 800;
const CUT_MS = 550;
const LAUNCH_MS = 280;
const wigWarning = () => t('✋ 假发要飞！按 − 收气！', 'WIG LIFTING! HOLD −!');
const STAMPS = {
  none: '',
  get weak() { return t('气不够啊!', 'TOO WEAK!'); },
  get safe() { return t('吹灭啦! SAFE!', 'CANDLES OUT!'); },
  get perfect() { return t('完美吹灭! NICE!', 'PERFECT BLOW!'); },
  get wig_gone() { return t('假发飞了! WIG GONE!', 'WIG GONE!!'); },
};

function roundBanner(index: number, isSuper: boolean): string {
  if (isSuper) return t('×2 超级生日大蛋糕!', '×2 SUPER CAKE FINALE!');
  if (index % 3 === 1) return t('发胶化了! 假发超松!', 'Melted Gel! Loose Wig!');
  if (index % 3 === 2) return t('蜡烛加倍！一起使劲!', 'More Candles! Blow!');
  return t('吹灭蜡烛！', 'Blow Out Candles!');
}

// Keep local seat references off the wire. The director renames bots in place on a toggle.
const liveSeats = new WeakMap<Act2State, SeatMeta[]>();

function birthdayCaption(s: Act2State, seats = liveSeats.get(s)): string {
  if (s.lastOutcome === 'wig_gone') {
    if (s.culpritSeats.length === 4) return t('全员猛吹！爷爷的假发上天啦！', 'All four blew the wig sky-high!');
    let names = '';
    for (let i = 0; i < s.culpritSeats.length; i++) {
      if (i) names += t('、', ' & ');
      names += seats?.[s.culpritSeats[i]]?.name || s.culpritNames?.[i] || t('嘉宾', 'Guest');
    }
    return (names || t('嘉宾', 'Guest')) + t(' 吹太猛，假发飞了！', ' blew the wig off!');
  }
  if (s.lastOutcome === 'weak') return t('火苗又冒出来了，再加把劲！', 'Still lit! Blow harder!');
  if (s.rescueMask) return t('极限收气！保住了爷爷的假发！', 'Just in time! Wig saved!');
  return s.lastOutcome === 'perfect' ? t('神仙默契！蜡烛全灭，假发还在！', 'Perfect sync! Candles out, wig on!')
    : t('吹灭啦！爷爷笑开了花！', 'Candles out! Grandpa grins!');
}

const INTRO_BAND = [1.35, 2.65] as const;
const MEDLEY = [INTRO_BAND, [1.20, 2.10], [1.65, 2.50], [1.55, 2.35]] as const;
const SINGLE = [
  INTRO_BAND, [1.20, 2.43], [1.55, 2.71], [1.65, 2.75],
  [1.22, 2.25], [1.55, 2.50], [1.70, 2.60], [1.20, 2.04],
  [1.55, 2.33], [1.75, 2.47], [1.48, 2.14], [1.72, 2.32],
] as const;

export interface Act2State {
  seed: number;
  isSingleActMode: boolean;
  roundIndex: number;
  totalRounds: number;
  roundElapsedMs: number;
  roundDurationMs: number;
  elapsedMs: number;
  phase: Act2Phase;
  minWind: number;
  maxWind: number;
  isSuper: boolean;
  bannerZh: string;
  holds: SeatHolds;
  lungPowers: Four;
  lastInputMs: Four;
  botNextMs: Four;
  peakWind: number;
  overBlowAccumMs: number;
  rescueMask: number;
  warned: boolean;
  wigLaunched: boolean;
  wigFlightT: number;
  wigLaunchDir: number;
  lastOutcome: Act2Outcome;
  lastStampText: string;
  lastCaption: string;
  lastScoreDeltas: Four;
  culpritSeats: SeatId[];
  culpritNames?: string[];
  revealElapsedMs: number;
  finished: boolean;
}

const { clamp, lerp, smoothstep, degToRad } = MathUtils;
const { sin, cos, PI } = Math;
const TAU = 2 * PI;
const sat = (n: number) => clamp(n, 0, 1);
const sum = (p: Four) => p[0] + p[1] + p[2] + p[3];
const crossWind = (p: Four) => clamp(p[0] + p[1] - p[2] - p[3], -1, 1);
const zeros = (): Four => [0, 0, 0, 0];
const sideOf = (id: SeatId) => id < 2 ? -1 : 1;

function noise(seed: number): number {
  const x = sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function roundState(seed: number, single: boolean, index: number): Act2State {
  const table = single ? SINGLE : MEDLEY;
  const [minWind, maxWind] = table[index];
  const isSuper = index === table.length - 1;
  const botNextMs = zeros();
  for (const id of SEATS) botNextMs[id] = 250 + (id * 61 + noise(seed + index + id) * 60);
  return {
    seed, isSingleActMode: single, roundIndex: index, totalRounds: table.length,
    roundElapsedMs: 0, roundDurationMs: ROUND_MS, elapsedMs: index * ROUND_MS,
    phase: 'adjust', minWind, maxWind, isSuper,
    bannerZh: roundBanner(index, isSuper),
    holds: [0, 0, 0, 0], lungPowers: zeros(), lastInputMs: [-1000, -1000, -1000, -1000],
    botNextMs, peakWind: 0, overBlowAccumMs: 0, rescueMask: 0, warned: false,
    wigLaunched: false, wigFlightT: 0, wigLaunchDir: 1, lastOutcome: 'none',
    lastStampText: '', lastCaption: '', lastScoreDeltas: zeros(), culpritSeats: [], culpritNames: undefined,
    revealElapsedMs: 0, finished: false,
  };
}

// The director JSON-clones the whole show, including during host migration.
// Install a non-enumerable serializer so quantization never feeds back into host physics.
function serialize(s: Act2State): Act2State {
  const lungPowers = zeros();
  for (const id of SEATS) lungPowers[id] = Math.round(s.lungPowers[id] * 1000) / 1000;
  return {
    ...s, lungPowers, holds: [...s.holds], lastInputMs: [...s.lastInputMs],
    lastScoreDeltas: [...s.lastScoreDeltas], culpritSeats: [...s.culpritSeats],
    botNextMs: [...s.botNextMs],
  };
}

function syncable(s: Act2State): Act2State {
  return Object.defineProperty(s, 'toJSON', { value: () => serialize(s), configurable: true });
}

function deserialize(data: unknown): Act2State {
  const raw: Partial<Act2State> = (typeof data === 'string' ? JSON.parse(data) : data) ?? {};
  const single = !!raw.isSingleActMode;
  const index = clamp(Math.trunc(raw.roundIndex || 0), 0, (single ? SINGLE : MEDLEY).length - 1);
  const base = roundState(raw.seed ?? 42, single, index);
  const s = { ...base, ...raw, roundIndex: index };
  for (const key of ['lungPowers', 'botNextMs', 'lastInputMs', 'lastScoreDeltas'] as const) {
    const values = raw[key];
    s[key] = values?.length === 4 ? [...values] : base[key];
  }
  s.holds = raw.holds?.length === 4 ? [...raw.holds] : base.holds;
  s.culpritSeats = [...(raw.culpritSeats ?? [])];
  return syncable(s);
}

function setHold(s: Act2State, id: number, dir: HoldDir, _nowMs: number): void {
  if (!Number.isInteger(id) || id < 0 || id > 3) return;
  s.holds[id] = s.finished ? 0 : dir;
}

function applyInput(s: Act2State, id: SeatId, dir: ActionDir, nowMs: number): boolean {
  if (!SEATS.includes(id) || s.finished || s.phase === 'reveal') return false;
  const since = nowMs - s.lastInputMs[id];
  if (since >= 0 && since < 90) return false;
  const next = sat(s.lungPowers[id] + dir * 0.22);
  if (next === s.lungPowers[id]) return false;
  s.lastInputMs[id] = nowMs;
  s.lungPowers[id] = next;
  const total = sum(s.lungPowers);
  s.peakWind = Math.max(total, s.peakWind);
  if (total <= s.maxWind) s.overBlowAccumMs = 0;
  if (dir < 0 && s.peakWind > s.maxWind) s.rescueMask |= 1 << id;
  return true;
}

// Both SDK and local bot callbacks turn a nonzero return into a tap. Only
// update the latched hold here. tickHost uses the same round clock and deadline.
function botDecide(s: Act2State, seat: SeatMeta, _dtMs: number, _nowMs: number): HoldDir {
  const id = seat.seatId;
  if (s.finished || s.phase === 'reveal' || s.roundElapsedMs < s.botNextMs[id]) return 0;
  const seed = s.seed + s.roundIndex * 73 + id * 971 + Math.floor(s.botNextMs[id]);
  const delay = 250 + Math.round(250 * noise(seed));
  s.botNextMs[id] = s.roundElapsedMs + delay;
  const persona = seat.botPersona ?? (id === 1 ? 'greedy' : id === 2 ? 'honest' : 'copycat');
  const p = s.lungPowers[id];
  const total = sum(s.lungPowers);
  const ratio = total / s.maxWind;
  const reckless = persona === 'greedy' && noise(seed + 17) < 0.19;
  const mimic = s.lungPowers[(id + 1) % 4];
  const target = persona === 'greedy' ? 0.91 : persona === 'copycat' ? clamp(mimic + 0.06, 0.4, 0.8) : 0.62;
  let dir: HoldDir = 0;
  if (reckless && ratio < 1.02 && p < 0.95) dir = 1;
  else if (ratio >= 0.85) {
    if (p > 0.28 && (ratio > 0.98 || (ratio > 0.91 && p >= total / 4 && persona !== 'greedy'))) dir = -1;
  } else if (total < s.minWind || (p < target && ratio < (persona === 'greedy' ? 0.84 : 0.76))) {
    dir = 1;
  } else if (persona === 'copycat' && p > mimic + 0.38 && total > s.minWind + 0.3) {
    dir = -1;
  }
  setHold(s, id, dir, s.elapsedMs);
  return 0;
}

// The center candle is the last one to go. Its threshold is also the NICE boundary.
const SNUFF_ORDER = [0, 2, 4, 3, 1];
function snuffAt(s: Act2State, i: number): number {
  return lerp(s.minWind * 0.76, lerp(s.minWind, s.maxWind, 0.68), SNUFF_ORDER[i] / 4);
}

function evaluateRound(s: Act2State, ctx: ActContext): void {
  const p = s.lungPowers;
  const total = sum(p);
  const mult = s.isSuper ? 2 : 1;
  const peak = Math.max(...p);
  const gone = total > s.maxWind;
  const weak = total < s.minWind;
  const perfect = !gone && total >= snuffAt(s, 2);
  s.lastOutcome = gone ? 'wig_gone' : weak ? 'weak' : perfect ? 'perfect' : 'safe';
  s.phase = 'reveal';
  s.lastStampText = STAMPS[s.lastOutcome];
  s.wigLaunched = gone;
  s.wigLaunchDir = Math.sign(crossWind(p)) || (s.roundIndex % 2 ? -1 : 1);
  for (const id of SEATS) {
    const culprit = gone && peak - p[id] <= 0.08000001;
    if (culprit) s.culpritSeats.push(id);
    const score = gone ? (!culprit && p[id] <= 0.35 ? 20 * mult : 0)
      : weak ? Math.round(p[id] * 10 * mult)
      : Math.round((12 + p[id] * 38) * mult) + (perfect ? 10 * mult : 0);
    s.lastScoreDeltas[id] = score;
    ctx.addScore(id, score, culprit ? 'failCount' : perfect ? 'perfectCount' : undefined);
    if (p[id] >= 0.9) ctx.addScore(id, 0, 'bigCount');
    if (!weak && !gone && (s.rescueMask & (1 << id))) ctx.addScore(id, 0, 'rescueCount');
  }
  if (gone) {
    liveSeats.set(s, ctx.seats);
    s.culpritNames = s.culpritSeats.map(id => ctx.seats[id]?.name || `P${id + 1}`);
  }
  s.lastCaption = birthdayCaption(s);
  ctx.emitSfx({ type: gone ? 'wig' : weak ? 'deflate' : perfect ? 'perfect' : 'blow', intensity: gone ? 1 : 0.85 });

  // Photograph the airborne silhouette, never the zero-time frame on the scalp.
  const shot = serialize(s);
  shot.revealElapsedMs = gone ? 285 : 360;
  shot.wigFlightT = gone ? shot.revealElapsedMs / 1000 : 0;
  shot.elapsedMs += shot.revealElapsedMs;
  shot.roundElapsedMs += shot.revealElapsedMs;
  ctx.recordSnapshot({
    act: 2, roundIndex: s.roundIndex, outcome: gone || weak ? 'fail' : perfect ? 'perfect' : 'safe',
    stampText: s.lastStampText, caption: s.lastCaption,
    dramaScore: (gone ? 90 + 4 * s.culpritSeats.length : weak ? 32 : perfect ? 70 : 48)
      + (s.isSuper ? 8 : 0) + (!gone && !weak && s.rescueMask ? 9 : 0),
    stateCopy: { ...shot },
    seatsCopy: ctx.seats.map(seat => ({
      ...seat, avatar: { ...seat.avatar }, stats: { ...seat.stats }, actScores: [...seat.actScores],
    })),
  });
}

function integrateWind(s: Act2State, ms: number, ctx: ActContext): void {
  const before = sum(s.lungPowers);
  for (const id of SEATS) {
    const dir = s.holds[id];
    const rate = dir === 1 ? 0.95 : dir === -1 ? -1.50 : -0.22;
    s.lungPowers[id] = sat(s.lungPowers[id] + rate * ms / 1000);
    if (dir < 0 && before > s.maxWind) s.rescueMask |= 1 << id;
  }
  const total = sum(s.lungPowers);
  s.peakWind = Math.max(s.peakWind, before, total);
  if (total <= s.maxWind) s.overBlowAccumMs = 0;
  else if (before <= s.maxWind) s.overBlowAccumMs = ms * (total - s.maxWind) / (total - before);
  else s.overBlowAccumMs += ms;
  if (!s.warned && total >= s.maxWind * 0.85) {
    s.warned = true;
    ctx.emitSfx({ type: 'creak', intensity: 0.72 });
  } else if (total < s.maxWind * 0.75) s.warned = false;
}

function tickHost(s: Act2State, dtMs: number, ctx: ActContext): void {
  if (s.finished || !Number.isFinite(dtMs)) return;
  if (!Object.hasOwn(s, 'toJSON')) syncable(s);
  let left = dtMs;
  while (left > 0 && !s.finished) {
    const blowing = s.phase !== 'reveal';
    const boundary = blowing ? BLOW_MS : ROUND_MS;
    let step = Math.min(left, boundary - s.roundElapsedMs);
    if (blowing) {
      step = Math.min(step, 10, LAUNCH_MS - s.overBlowAccumMs);
      if (ctx.isPreview) {
        // The director pre-rolls the promo to 3.95s. Time its gust to the cut.
        s.holds.fill(s.roundElapsedMs < 3210 ? 0 : 1);
      } else {
        for (const seat of ctx.seats) if (seat.isBot) botDecide(s, seat, step, s.elapsedMs);
      }
      integrateWind(s, step, ctx);
    } else {
      s.revealElapsedMs += step;
      if (s.wigLaunched) s.wigFlightT = s.revealElapsedMs / 1000;
    }
    left -= step;
    s.roundElapsedMs += step;
    s.elapsedMs = s.roundIndex * ROUND_MS + s.roundElapsedMs;
    if (blowing) {
      if (s.overBlowAccumMs >= LAUNCH_MS || s.roundElapsedMs >= BLOW_MS) evaluateRound(s, ctx);
      else if (s.phase === 'adjust' && s.roundElapsedMs >= BLOW_MS - CUT_MS) {
        s.phase = 'rescue';
        if (sum(s.lungPowers) >= s.maxWind * 0.85) ctx.emitSfx({ type: 'warn' });
      }
    } else if (s.roundElapsedMs >= ROUND_MS) {
      if (s.roundIndex + 1 === s.totalRounds) {
        s.finished = true;
        s.holds.fill(0);
      } else {
        // A human still holding a button won't send another down edge between rounds.
        const holds = s.holds;
        for (const seat of ctx.seats) if (seat.isBot) holds[seat.seatId] = 0;
        Object.assign(s, roundState(s.seed, s.isSingleActMode, s.roundIndex + 1), { holds });
      }
    }
  }
}

const meterPosition = (ratio: number) => sat(ratio * 0.77);
function getHud(s: Act2State, _mySeatId?: SeatId): ActHudInfo {
  const total = sum(s.lungPowers);
  const ratio = total / s.maxWind;
  const danger = ratio >= 0.84 || total > s.maxWind || s.overBlowAccumMs > 0;
  const weak = total < s.minWind;
  const label = ratio > 1 ? t('假发危险', 'WIG DANGER') : total >= s.minWind ? t('安全灭烛', 'SAFE ZONE') : t('弱', 'WEAK');
  const revealing = s.phase === 'reveal';
  return {
    suggestedDir: revealing ? 0 : danger ? -1 : weak ? 1 : 0,
    guideHint: revealing ? undefined : danger ? t('假发要飞！按 − 收气', 'Wig Lifting! Tap −!') : weak ? t('长按 + 吹灭蜡烛', 'Hold + to Blow Candles') : t('稳住！马上灭了', 'Hold Steady! Almost!'),
    meterRatio: meterPosition(ratio), meterLabel: label, danger,
    rescueOnly: s.phase === 'rescue' && danger,
    countdownText: revealing ? STAMPS[s.lastOutcome] : ((BLOW_MS - s.roundElapsedMs) / 1000).toFixed(1) + 's',
    statusText: revealing ? birthdayCaption(s) : danger ? wigWarning() : roundBanner(s.roundIndex, s.isSuper),
  };
}

// View state stays off the wire. Regular frames integrate at display cadence.
// Reveals replay fixed steps from a short, deterministic pre-roll, so a late
// join, a thumbnail and the original broadcast can seek to the same pose.
interface Strand {
  pitch: number; yaw: number; roll: number;
  vPitch: number; vYaw: number; vRoll: number;
  stiffness: number; damping: number; phase: number; sensitivity: number;
}

function makeSprings(): Strand[] {
  return Array.from({ length: 12 }, (_, i) => ({
    pitch: 0, yaw: 0, roll: 0, vPitch: 0, vYaw: 0, vRoll: 0,
    stiffness: 245 + noise(i + 1) * 290, damping: 13 + noise(i + 20) * 10,
    phase: i * 2.4, sensitivity: 0.72 + noise(i + 50) * 0.54,
  }));
}

function stepStrands(strands: Strand[], dtSec: number, t: number, ratio: number, lateral: number, flying: boolean) {
  const gust = flying ? 1.2 : smoothstep(ratio, 0.21, 1.05);
  for (const s of strands) {
    const k = s.stiffness, d = s.damping;
    // Crossfade the two frequencies. Multiplying the clock by a changing
    // frequency would give a different response near the end of a long show.
    const slow = t * 6 + s.phase;
    const wave = t * 19 + s.phase;
    const amplitude = (0.06 + gust * 0.64) * s.sensitivity;
    const pitch = amplitude * (lerp(sin(slow), sin(wave), gust) * 0.83 - 0.75 + 0.26 * cos(1.7 * wave));
    const yaw = amplitude * (lerp(cos(slow), cos(wave * 0.71), gust) * 0.78 + lateral * 0.62);
    const roll = amplitude * (lerp(sin(slow * 0.8), sin(1.13 * wave), gust) * 0.6 - lateral * 0.37);
    s.vPitch += ((pitch - s.pitch) * k - s.vPitch * d) * dtSec;
    s.vYaw += ((yaw - s.yaw) * k - s.vYaw * d) * dtSec;
    s.vRoll += ((roll - s.roll) * k - s.vRoll * d) * dtSec;
    s.pitch += s.vPitch * dtSec;
    s.yaw += s.vYaw * dtSec;
    s.roll += s.vRoll * dtSec;
  }
}

function liftDegrees(ratio: number, time: number) {
  const loose = smoothstep(ratio, 0.22, 0.79);
  const danger = smoothstep(ratio, 0.78, 1.04);
  const flutter = sin(time * 26) + 0.4 * sin(time * 43);
  return clamp(36 * loose + 25 * danger + (0.8 + 3 * loose + 3 * danger) * flutter, 0, 65);
}

function visualCache() {
  return {
    round: -1, seed: -1, powers: zeros(), gustPhases: zeros(), strands: [] as Strand[], revealStep: 0, reveal: false,
    ribbon: { width: 0, height: 0, lang: getLang(), canvas: null as HTMLCanvasElement | null },
  };
}
const caches = { main: visualCache(), mini: visualCache(), snapshot: visualCache() };
const topSafeY = 46;
const CAMERA_Z = 16;
const INK = '#141414';
const CANDLE_X = [-0.9, -0.45, 0, 0.45, 0.9];

function framePose(ctx: Canvas, w: number, h: number, s: Act2State, dtMs: number,
  elapsedMs: number, quality: Quality, frozen: boolean, me: SeatId) {
  const mini = quality === 'mini' && !frozen;
  const live = !mini && !frozen;
  const reveal = s.phase === 'reveal';
  const gone = s.wigLaunched;
  const success = s.lastOutcome === 'safe' || s.lastOutcome === 'perfect';
  const idle = mini && !s.elapsedMs;
  const cache = caches[frozen ? 'snapshot' : quality];
  const dt = clamp(dtMs / 1000, 0, 0.15);
  const reset = frozen || cache.round !== s.roundIndex || cache.seed !== s.seed || cache.reveal !== reveal;
  const offset = live && reveal ? clamp(elapsedMs - s.elapsedMs, 0, Math.min(125, ROUND_MS - s.roundElapsedMs)) / 1000 : 0;
  const t = (frozen || reveal ? s.elapsedMs : idle ? performance.now() : elapsedMs) / 1000 + offset;
  const flight = gone ? s.wigFlightT + offset : 0;
  const age = s.revealElapsedMs / 1000 + offset;
  const p = cache.powers;
  const gustPhases = cache.gustPhases;
  for (const id of SEATS) {
    const target = idle ? 0.09 + 0.07 * sin(t * 2.8 + id * 1.8) : s.lungPowers[id];
    p[id] = reveal ? Math.round(target * 1000) / 1000 : reset ? target : lerp(p[id], target, 1 - Math.exp(-26 * dt));
    const speed = 1.52 + p[id] * 1.94;
    gustPhases[id] = reveal || idle || reset ? t * speed + id * 0.36 : gustPhases[id] + speed * dt;
  }
  const wind = sum(p);
  const ratio = wind / s.maxWind;
  const lateral = crossWind(p);
  const relax = reveal && !gone ? 1 - smoothstep(age, 0.04, 0.45) : 1;
  const force = ratio * relax;
  const panic = gone ? 1 : smoothstep(force, 0.73, 1.03);
  const lift = liftDegrees(force, gone ? t - age : t) * relax;
  const step = Math.round((gone ? flight : age) * 120);
  if (reset || cache.revealStep > step) {
    cache.round = s.roundIndex;
    cache.seed = s.seed;
    cache.reveal = reveal;
    if (!mini) cache.strands = makeSprings();
    cache.revealStep = -48;
  }
  // The standby wig bobs as a single sprite. Only 3D poses need the strand solver.
  if (!mini && reveal) {
    const end = Math.min(step, 120);
    while (cache.revealStep < end) {
      const sec = ++cache.revealStep / 120;
      const launch = gone && sec >= 0;
      const strength = gone ? ratio : ratio * (1 - smoothstep(sec, 0.04, 0.45));
      stepStrands(cache.strands, 1 / 120, t - age + sec, strength, lateral, launch);
    }
  } else if (!mini) {
    const count = Math.max(1, Math.ceil(dt * 120));
    for (let i = 0; i < count; i++) stepStrands(cache.strands, dt / count, t - dt + (i + 1) * dt / count, force, lateral, false);
  }

  // The shell sometimes translates the entire canvas below its own HUD.
  const matrix = ctx.getTransform();
  const inset = Math.max(0, matrix.f / (Math.hypot(matrix.c, matrix.d) || 1));
  const bannerTop = Math.max(h * 0.105, live ? topSafeY - inset : 0);
  const ribbonH = Math.min(h * 0.15, w * 0.105);
  const bannerW = Math.max(w, Math.min(h * 1.82, w * 1.38));
  const tableY = h * (live ? 0.86 : 0.966);
  const u = Math.max(0.1, Math.min(w / 8.65, (tableY - bannerTop - ribbonH * 0.76) / 6.04));
  const cy = tableY - 3.82 * u;
  const cx = w / 2;
  const headY = 0.035 * sin(t * 4) - 0.11 * panic + (gone ? 0.36 * smoothstep(age, 0, 0.13) : 0);
  const tilt = 0.027 * sin(t * 3.9) - lateral * force * 0.066 + panic * 0.022 * sin(t * 41);
  const strongest = p.indexOf(Math.max(...p)) as SeatId;
  const gasp = gone ? smoothstep(flight, 0, 0.11) : 0;
  const worry = smoothstep(force, 0.29, 0.8);
  const wigAngle = -degToRad(lift);
  // Free flight around the cap's center of mass. Positive Z is towards the lens.
  const launchX = s.wigLaunchDir * Math.min(9.8, w / u * 0.70) * flight;
  const launchY = 0.69 + 0.43 * cos(wigAngle) - 0.71 * sin(wigAngle) + 5.56 * flight - 11.6 * flight ** 2;
  const launchZ = -0.71 + 0.43 * sin(wigAngle) + 0.71 * cos(wigAngle) + 7.8 * flight;
  const locator = playerLocator(live, s.elapsedMs, elapsedMs, w, h);
  const layout = guestLayout(w, h, u, tableY, cy, live, me, elapsedMs);
  const decay = reveal ? 1 - smoothstep(age, 0.05, 0.34) : 1;
  const slots = SEATS.map(id => blowerSlot(layout, id, p[id] * decay, gustPhases[id], t, cx, cy, u));
  return { w, h, cx, cy, u, t, s, mini, live, frozen, reveal, success, gone, flight, age, panic, lateral, ratio,
    wind, p, force, relax, lift, wigAngle, launchX, launchY, launchZ, tilt, headY, strongest, gasp, worry,
    strands: cache.strands, slots, layout, locator, tableY, bannerTop, bannerW, ribbonH, ribbon: cache.ribbon };
}
type Frame = ReturnType<typeof framePose>;

function flameSize(f: Frame, i: number): number {
  if (f.success || f.gone) return 0;
  if (f.s.lastOutcome === 'weak') return 0.42 + 0.18 * sin(f.age * 14 + i);
  const at = snuffAt(f.s, i);
  return (1 - smoothstep(f.wind, at * 0.73, at)) * (1 - 0.32 * f.ratio);
}

// The two nameplates are fixed baselines. Leave the opening cue a clear
// lane above its row, then ease the portraits back to full size after it fades.
function guestLayout(w: number, h: number, u: number, tableY: number, cy: number, live: boolean, me: SeatId, ms: number) {
  const width = Math.min(w * 0.24, u * 3.56);
  const height = live ? Math.min(u * 0.68, width * 0.32) : 0;
  const floor = tableY - u * (live ? 0.22 : 0.30);
  const ceiling = live ? topSafeY : h * 0.105;
  const room = live ? clamp(h * 0.144, 43, 64) * (1 - smoothstep(ms, 2800, 3200)) : 0;
  const rowH = Math.max(1, (floor - ceiling - room) / 2);
  const bustH = Math.max(1, Math.min(u * 2.18, w * 0.194, (rowH - height - u * 0.14) / 1.09));
  const lowerY = floor - height;
  // On portrait monitors the cake is width-limited. Keep the upper pair
  // near Grandpa's face instead of stretching the rows to fill the curtain.
  const gap = me % 2 ? room : 0;
  const minRow = bustH * 1.09 + height + u * 0.14;
  const upperY = clamp(cy + 0.12 * u, lowerY - rowH - gap, lowerY - minRow - gap);
  return { width, height, upperY, lowerY, bustH, offset: Math.min(w * 0.366, u * 6.7) };
}

// Source-space registration on the 354 × 400 PNG. The last 11 rows are
// transparent. Put the broad shirt hem just behind the lip of the card.
const BUST_W = 354, BUST_H = 400;
const COLLAR_X = 168, COLLAR_Y = 374;
const LIP_X = 273, LIP_Y = 242;

function blowerSlot(layout: ReturnType<typeof guestLayout>, id: SeatId, flow: number,
  phase: number, t: number, cx: number, cy: number, u: number) {
  const side = sideOf(id);
  const bottom = id % 2 === 1;
  const x = cx + side * layout.offset, y = bottom ? layout.lowerY : layout.upperY;
  const effort = smoothstep(flow, 0.1, 0.95);
  const breath = sin(t * 9 + id * 1.7) * effort;
  const unit = layout.bustH / BUST_H;
  const sx = unit * (1 + 0.023 * effort + 0.009 * breath);
  const sy = unit * (1 - 0.012 * effort - 0.014 * breath);
  const lean = effort * 0.054 + breath * 0.012;
  // Shear about the hem so both shoulders stay down even at full pressure.
  const a = -side * sx, c = side * lean * sy;
  const tx = x - a * COLLAR_X - c * COLLAR_Y, ty = y - sy * COLLAR_Y;
  const mouthX = tx + a * LIP_X + c * LIP_Y, mouthY = ty + sy * LIP_Y;

  // Project the lip into the jet's depth plane. Canvas uses the same angle,
  // length and starting radius for the foreground breath and WebGL fallback.
  const z = bottom ? 1.67 : 0.27;
  const q = (1 - z / CAMERA_Z) / u;
  const dx = Math.max(0.25, Math.abs(mouthX - cx) * q - (bottom ? 1.05 : 1.46));
  const dy = (bottom ? -1.24 : 0.08) - (cy - mouthY) * q;
  const angle = Math.atan2(dy, dx) + sin(phase * 4) * 0.038;
  const length = Math.hypot(dx, dy) * (0.37 + 0.63 * Math.sqrt(flow)) / q;
  const thickness = 0.33 + 0.83 * flow;
  const radius = 0.139 * thickness * (1 + sin(phase * 9) * 0.10) / q;
  return { x, y, side, a, c, sy, tx, ty, mouthX, mouthY, flow, phase, z, q, angle, length, thickness, radius };
}
type GuestSlot = ReturnType<typeof blowerSlot>;

// Shared primitives, cel ramp and ink. Geometry creation only happens at first use.
type XYZ = [number, number, number];
type Paint = number | Material;
function group(parent: Object3D, x = 0, y = 0, z = 0) {
  const g = new Group();
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}

function celKit() {
  const gradientMap = new DataTexture(new Uint8Array([40, 133, 255]), 3, 1, RedFormat);
  gradientMap.minFilter = gradientMap.magFilter = NearestFilter;
  gradientMap.generateMipmaps = false;
  gradientMap.needsUpdate = true;
  const ink = new MeshBasicMaterial({ color: 0x141414, side: BackSide });
  const paints = new Map<number, MeshToonMaterial>();
  const flat = new Map<number, MeshBasicMaterial>();
  function toon(color: number) {
    if (!paints.has(color)) paints.set(color, new MeshToonMaterial({ color, gradientMap }));
    return paints.get(color)!;
  }
  function solid(color: number) {
    if (!flat.has(color)) flat.set(color, new MeshBasicMaterial({ color }));
    return flat.get(color)!;
  }
  const ball = new SphereGeometry(1, 16, 10);
  const fine = new SphereGeometry(1, 32, 22);
  const barrel = new CylinderGeometry(1, 1, 1, 40);
  const dark = solid(0x141414);
  const white = solid(0xfffdf3);

  function addCelOutline(mesh: Mesh, thicknessScale = 1.06) {
    const hull = new Mesh(mesh.geometry, ink);
    hull.scale.setScalar(thicknessScale);
    mesh.add(hull);
    return hull;
  }

  function piece(parent: Object3D, geometry: BufferGeometry, paint: Paint, x: number, y: number, z: number,
    sx = 1, sy = 1, sz = 1, outline = 0) {
    const mesh = new Mesh(geometry, typeof paint === 'number' ? toon(paint) : paint);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    if (outline) addCelOutline(mesh, outline);
    parent.add(mesh);
    return mesh;
  }

  function oval(parent: Object3D, paint: Paint, x: number, y: number, z: number,
    rx: number, ry: number, rz: number, outline = 0) {
    return piece(parent, Math.max(rx, ry) > 0.62 ? fine : ball, paint, x, y, z, rx, ry, rz, outline);
  }

  function tier(parent: Object3D, paint: Paint, y: number, r: number, height: number, outline = 1.025) {
    return piece(parent, barrel, paint, 0, y, 0, r, height, r, outline);
  }

  // Taper each ring along the spline. Expand tube hulls along their normals
  // instead of scaling the entire curve away from its (often off-center) root.
  function curl(parent: Object3D, paint: Paint, path: XYZ[], radius: number, tip = 0.04, line = 0.026) {
    const curve = new CatmullRomCurve3(path.map(p => new Vector3(...p)));
    const n = path.length * 3, sides = 8;
    const geo = new TubeGeometry(curve, n, radius, sides, false);
    const pos = geo.getAttribute('position'), normal = geo.getAttribute('normal');
    const v = new Vector3(), axis = new Vector3();
    for (let i = 0; i < pos.count; i++) {
      const u = Math.floor(i / (sides + 1)) / n;
      const width = lerp(1, tip, u ** 1.7) * (0.78 + 0.36 * sin(PI * u));
      v.fromBufferAttribute(pos, i).addScaledVector(axis.fromBufferAttribute(normal, i), radius * (width - 1));
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    const mesh = piece(parent, geo, paint, 0, 0, 0);
    if (line) {
      const hull = addCelOutline(mesh, 1);
      hull.geometry = geo.clone();
      const out = hull.geometry.getAttribute('position');
      for (let i = 0; i < out.count; i++) {
        v.fromBufferAttribute(pos, i).addScaledVector(axis.fromBufferAttribute(normal, i), line);
        out.setXYZ(i, v.x, v.y, v.z);
      }
    }
    return mesh;
  }

  // Collapse rigid decorations (including their hulls) to a handful of
  // vertex-colored draws. Moving eyes, hair, flames and particles stay articulated.
  const celBatch = new MeshToonMaterial({ gradientMap, vertexColors: true });
  const flatBatch = new MeshBasicMaterial({ vertexColors: true });
  function bake(root: Group) {
    root.updateWorldMatrix(true, true);
    const inverse = root.matrixWorld.clone().invert();
    const buckets = new Map<Material, BufferGeometry[]>();
    root.traverse(node => {
      if (!(node instanceof Mesh)) return;
      const mat = node.material;
      const batch = mat === ink ? ink : mat instanceof MeshToonMaterial ? celBatch : flatBatch;
      const geo = node.geometry.clone().applyMatrix4(inverse.clone().multiply(node.matrixWorld));
      if (batch !== ink) {
        const colors = new Float32Array(geo.getAttribute('position').count * 3);
        for (let i = 0; i < colors.length; i += 3) mat.color.toArray(colors, i);
        geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
      }
      if (!buckets.has(batch)) buckets.set(batch, []);
      buckets.get(batch)!.push(geo);
    });
    root.clear();
    for (const [mat, geometries] of buckets) root.add(new Mesh(mergeGeometries(geometries), mat));
  }
  return { piece, oval, curl, tier, bake, solid, white, dark, ball, fine };
}
type Kit = ReturnType<typeof celKit>;

function buildWig(scene: Scene, head: Group, kit: Kit) {
  const { oval, curl, piece, bake } = kit;
  const wigPivot = group(head);
  const wigCapGroup = group(wigPivot);
  const air = group(scene);
  air.scale.x = head.scale.x;
  const angularVelocity = new Vector3();
  const spin = new Quaternion();
  const cap = group(wigCapGroup);
  const dome = new SphereGeometry(1, 32, 18);
  const vertices = dome.getAttribute('position');
  for (let i = 0; i < vertices.count; i++) {
    const y = vertices.getY(i);
    if (y < 0) vertices.setY(i, y * 0.19);
  }
  dome.computeVertexNormals();
  piece(cap, dome, 0x71514a, 0, 0.78, 0, 1.265, 0.88, 1.045, 1.038);
  oval(cap, 0x492e29, 0, 0.69, 0, 1.19, 0.115, 0.99, 1.04);
  oval(cap, 0xc19777, 0, 0.655, 0, 1.05, 0.095, 0.85);
  // Broad comb-over and a silver streak, visible even from the back during the tumble.
  for (const side of SIDES) {
    curl(cap, 0x97847b, [[-0.92, 0.93, side * 0.48], [-0.63, 1.37, side * 0.51],
      [0.12, 1.54, side * 0.45], [0.87, 1.26, side * 0.31]], 0.225);
    curl(cap, 0xe7d7c6, [[-0.81, 1.21, side * 0.62], [-0.48, 1.49, side * 0.615],
      [0.15, 1.62, side * 0.57]], 0.058, 0.01, 0);
  }
  bake(cap);

  const roots: Group[] = [];
  function lock(origin: XYZ, path: XYZ[], r: number, color: number, highlight: number) {
    const root = group(wigCapGroup, ...origin);
    curl(root, color, path, r, 0.075, 0.033);
    // Follow the rounded shoulder of each lock. Stop before its pointed tip.
    const streak = path.slice(0, -1).map(([x, y, z], i): XYZ => {
      const a = i / (path.length - 1);
      const width = r * (1 - 0.925 * a ** 1.7) * (0.78 + 0.36 * sin(PI * a));
      return [x - width * 0.28, y + width * 0.18, z + width * 0.95];
    });
    curl(root, highlight, streak, r * 0.17, 0.06, 0);
    bake(root);
    roots.push(root);
  }

  // Six swept scallops across the brow, two wings at the temples, four crown plumes.
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 0.374;
    const sign = i < 2 ? -1 : 1;
    lock([x - 0.1 * sign, 1.23 - x * x * 0.25, 0.72 - x * x * 0.26],
      [[0, 0, 0], [sign * 0.15, -0.09, 0.155], [sign * 0.24, -0.29, 0.27],
        [sign * (i === 2 ? -0.05 : 0.19), -0.56 + (i % 2) * 0.1, 0.34]],
      0.246, [0x845b4e, 0xb49887, 0xeadaca, 0xbaa89b, 0x987c6e, 0x815747][i], 0xffedd4);
  }
  for (const side of SIDES) {
    lock([side * 0.94, 1.05, 0.22], [[0, 0, 0], [side * 0.23, -0.1, 0.02],
      [side * 0.44, -0.04, -0.02], [side * 0.57, 0.31, -0.25]], 0.243, 0xc2afa4, 0xffedda);
  }
  for (let i = 0; i < 4; i++) {
    lock([-0.66 + i * 0.29, 1.35, 0.56 - i * 0.22],
      [[0, 0, 0], [0.13, 0.21, 0.01], [0.58, 0.32, -0.12], [0.78, 0.53, -0.23],
        [0.57, 0.72 - i * 0.063, -0.26]], 0.215 + i * 0.021,
      [0xcbbcb1, 0x9d8273, 0x785240, 0x604335][i], 0xffedda);
  }

  return (f: Frame) => {
    const { gone, flight: t, wigAngle, lateral, panic } = f;
    wigPivot.visible = !gone || t < 0.96;
    if (gone) {
      // Once detached the head can recoil without dragging the wig with it.
      if (wigPivot.parent !== air) air.add(wigPivot);
      wigPivot.position.set(f.launchX, f.launchY, f.launchZ);
      wigCapGroup.position.set(0, -1.23, 0);
      const dir = f.s.wigLaunchDir;
      angularVelocity.set(-14.32, dir * 4.82, -dir * 8.65);
      const angle = angularVelocity.length() * t;
      spin.setFromAxisAngle(angularVelocity.normalize(), angle);
      wigPivot.rotation.set(wigAngle, lateral * 0.13, lateral * 0.1);
      wigPivot.quaternion.premultiply(spin);
    } else {
      if (wigPivot.parent !== head) head.add(wigPivot);
      wigPivot.position.set(0, 0.8, -0.71);
      wigCapGroup.position.set(0, -0.8, 0.71);
      wigPivot.rotation.set(wigAngle, lateral * 0.13, lateral * 0.1 + panic * sin(f.t * 34) * 0.08);
    }
    roots.forEach((root, i) => {
      const spring = f.strands[i];
      // The hanging fringe and upright crest stream in opposite local directions.
      const pitch = 0.98 * Math.tanh(spring.pitch);
      root.rotation.set(i < 6 ? -pitch : pitch, 0.86 * Math.tanh(spring.yaw), spring.roll * 0.85);
    });
  };
}

function buildVest(parent: Object3D, kit: Kit) {
  const { oval, curl, bake } = kit;
  const vest = group(parent, 0, -2.05, -0.36);
  oval(vest, 0xffaf22, 0, 0, 0, 2.08, 1.04, 0.74, 1.035);
  for (const side of SIDES) {
    const panel = group(vest, side * 1.25, 0.12, 0.25);
    oval(panel, 0x3c3272, 0, 0, 0, 0.72, 0.91, 0.58, 1.06).rotation.z = side * 0.6;
    curl(panel, 0xffcc52, [[side * -0.96, -0.57, 0.5], [side * -0.66, 0.07, 0.57],
      [side * -0.53, 0.67, 0.39], [side * -0.36, 0.81, 0.09]], 0.117, 0.7);
    // Chrysanthemum family crests and gold piping.
    const badge = group(panel, side * 0.23, 0.18, 0.56);
    for (let i = 0; i < 8; i++) {
      const a = i * TAU / 8;
      oval(badge, 0xffcd53, 0.146 * sin(a), 0.146 * cos(a), 0, 0.045, 0.09, 0.035).rotation.z = -a;
    }
    oval(badge, 0xff9450, 0, 0, 0.03, 0.07, 0.07, 0.045);
    for (const y of [-0.37, -0.235]) {
      curl(panel, 0xf5b54e, [[-0.38, y, 0.44], [0, y + 0.12, 0.59], [0.38, y, 0.45]], 0.034, 1, 0);
    }
  }
  bake(vest);
}

function buildGrandpa(scene: Scene, kit: Kit) {
  const { oval, curl, piece, white, dark, solid, bake } = kit;
  buildVest(scene, kit);
  const head = group(scene);
  head.scale.x = 1.075;
  const skull = new MeshStandardMaterial({
    color: 0xffbd8b, roughness: 0.38, emissive: 0x6b3120, emissiveIntensity: 0.31,
  });
  oval(head, skull, 0, 0, 0, 1.39, 1.39, 1.11, 1.034);
  const features = group(head);
  const shine = group(head);
  const sheen = (x: number, y: number): XYZ => [x, y, 1.11 * Math.sqrt(1 - (x*x + y*y) / 1.39**2) + 0.025];
  curl(shine, white, [sheen(-0.81, 0.84), sheen(-0.68, 0.99), sheen(-0.47, 1.13), sheen(-0.19, 1.21)], 0.085, 0.09, 0);
  oval(shine, white, ...sheen(-0.92, 0.695), 0.067, 0.065, 0.04);
  bake(shine);

  const glasses = new TorusGeometry(0.468, 0.042, 8, 40);
  const rim = solid(0x39232a);
  const rose = solid(0xff9286);
  const eyes = SIDES.map(side => {
    const sx = side * 0.54;
    oval(features, 0xffb781, side * 1.365, -0.20, 0, 0.33, 0.405, 0.29, 1.095);
    oval(features, solid(0xf58870), side * 1.465, -0.20, 0.235, 0.133, 0.21, 0.07);
    for (let i = 0; i < 3; i++) {
      curl(features, 0xfff4e5, [[side * 1.16, 0.19 + i * 0.1, 0.05], [side * 1.41, 0.23 + i * 0.11, 0.14],
        [side * (1.51 + 0.08 * i), 0.01 + i * 0.17, 0.05]], 0.135, 0.05);
    }
    // A peach cheek with a flat ink-wash blush stays warm under the moving candlelight.
    oval(features, solid(0xffbe91), side * 0.83, -0.40, 0.61, 0.48, 0.40, 0.345);
    oval(features, rose, side * 1.015, -0.336, 0.955, 0.273, 0.146, 0.055).rotation.z = side * 0.12;
    for (let j = -1; j <= 1; j++) {
      oval(features, solid(0xdf655d), side * 1.015 + j * 0.079, -0.336, 1.014, 0.014, 0.056, 0.01).rotation.z = -0.46;
    }
    // Keep the rims in front of the sclera, including at peak surprise.
    curl(features, rim, [[side * 0.99, 0.08, 1.31], [side * 1.24, 0.12, 0.85],
      [side * 1.4, 0.1, 0.09]], 0.042, 0.85, 0);
    piece(features, glasses, rim, sx, 0.08, 1.31, 1, 1, 1, 1.018);
    curl(features, white, [[sx - 0.417, 0.252, 1.36], [sx - 0.327, 0.405, 1.36],
      [sx - 0.211, 0.487, 1.36]], 0.026, 0.45, 0);

    const lid = group(head, sx, 0.06, 1.245);
    curl(lid, dark, [[-0.24, -0.038, 0], [-0.13, 0.092, 0.017], [0, 0.13, 0.02],
      [0.13, 0.092, 0.017], [0.24, -0.038, 0]], 0.055, 1, 0);
    for (const end of SIDES) oval(lid, dark, end * 0.24, -0.038, 0, 0.043, 0.043, 0.043);
    bake(lid);
    const eye = group(head, sx, 0.08, 1.122);
    oval(eye, white, 0, 0, 0, 0.347, 0.36, 0.165, 1.05);
    const pupil = group(eye);
    oval(pupil, dark, 0, 0, 0, 0.158, 0.192, 0.06);
    oval(pupil, white, -0.047, 0.073, 0.056, 0.049, 0.049, 0.018);
    oval(pupil, white, 0.054, -0.072, 0.056, 0.021, 0.021, 0.012);
    bake(pupil);
    const brow = group(head, sx, 0.59, 1.02);
    curl(brow, 0xfff6e8, [[-side * 0.265, 0, 0], [-side * 0.06, 0.092, -0.015],
      [side * 0.15, 0.076, -0.06], [side * 0.33, -0.025, -0.14]], 0.084, 0.14, 0.024);

    const whisker = group(head, side * 0.055, -0.468, 1.328);
    curl(whisker, solid(0xfff2dc), [[0, 0, 0], [side * 0.24, -0.012, 0.079],
      [side * 0.53, -0.105, 0.071], [side * 0.83, -0.199, 0],
      [side * 1.08, -0.173, -0.09], [side * 1.235, 0.005, -0.156]], 0.197, 0.075, 0.031);
    oval(whisker, white, side * 0.21, -0.026, 0.094, 0.245, 0.159, 0.165);
    curl(whisker, white, [[side * 0.27, 0.022, 0.282], [side * 0.49, -0.048, 0.263],
      [side * 0.77, -0.149, 0.166], [side * 1.045, -0.161, 0.003]], 0.056, 0.04, 0);
    bake(whisker);
    return { eye, lid, pupil, side, brow, whisker };
  });
  curl(features, rim, [[-0.11, 0.05, 1.3], [0, 0.097, 1.33], [0.11, 0.05, 1.3]], 0.044, 1, 0);
  oval(features, 0xff9670, 0, -0.277, 1.49, 0.302, 0.245, 0.245, 1.085);
  oval(features, white, -0.105, -0.168, 1.696, 0.082, 0.043, 0.032).rotation.z = 0.49;
  bake(features);

  // The turned-up corners tuck inside the opening as the jaw drops.
  const smile = group(head, 0, -0.942, 1.134);
  const plum = solid(0x591729);
  curl(smile, plum, [[-0.49, 0.174, -0.036], [-0.305, 0.031, 0], [0, -0.043, 0.016],
    [0.305, 0.031, 0], [0.49, 0.174, -0.036]], 0.062, 1, 0.019);
  const mouth = group(head, 0, -0.954, 1.033);
  oval(mouth, 0xffbc8c, 0, -0.06, -0.24, 1.27, 1.23, 0.32, 1.052);
  oval(mouth, plum, 0, 0, 0, 1, 1, 0.15, 1.083);
  oval(mouth, solid(0xff6572), 0, -0.506, 0.118, 0.67, 0.37, 0.055);
  bake(mouth);
  const teeth = oval(mouth, white, 0, 0.645, 0.121, 0.685, 0.217, 0.05);
  const wig = buildWig(scene, head, kit);
  const sweat = Array.from({ length: 6 }, () => {
    const drop = group(head);
    oval(drop, 0x50ceff, 0, 0, 0, 0.072, 0.136, 0.07, 1.18);
    oval(drop, white, -0.022, 0.024, 0.054, 0.021, 0.046, 0.02);
    return drop;
  });
  return (f: Frame) => {
    const { t, worry, gasp, panic, lateral, force, gone } = f;
    head.position.y = f.headY;
    head.rotation.set(-0.035 * panic, -0.045 * lateral, f.tilt);
    shine.visible = gone || f.lift > 8;
    shine.scale.setScalar(1 + (gone ? 0.008 * (1 + sin(12 * t)) : 0));
    const blink = (1 - panic) * smoothstep(cos(t * 2.6 + 1.4), 0.986, 1);
    const open = (gone ? 1 : smoothstep(worry, 0.025, 0.93)) * (1 - blink);
    const look = (1 - panic) * sideOf(f.strongest);
    for (const { eye, lid, pupil, side, brow, whisker } of eyes) {
      // Uncurl the happy crescent into the upper edge of the opening eye.
      // Keep the entire pupil inside its lens and settle both gazes on center.
      const arc = 1 - smoothstep(open, 0, 0.46);
      lid.visible = arc > 0.01;
      lid.position.y = 0.06 + 0.32 * open;
      lid.scale.set(0.86 + 0.14 * arc, Math.max(0.02, arc), 1);
      eye.visible = open > 0.04;
      eye.scale.set(0.78 + 0.22 * open + 0.085 * panic, Math.max(0.02, open) * (1 + 0.103 * panic), 1);
      pupil.position.set(look * 0.066, (1 - panic) * (f.strongest % 2 ? -0.027 : 0.031), 0.163);
      pupil.scale.setScalar(1 - 0.165 * panic);
      brow.position.y = 0.59 + panic * 0.186 + 0.018 * sin(t * 4.6);
      brow.rotation.z = side * (0.055 - worry * 0.26);
      whisker.rotation.z = side * (0.026 + 0.144 * panic + (0.018 + force * 0.067) * sin(t * 25 + side));
      whisker.rotation.y = lateral * 0.13 + 0.072 * side * sin(t * 16) * force;
    }
    const joy = 1 - smoothstep(worry, 0.06, 0.69);
    smile.visible = joy > 0.02;
    smile.scale.set(0.32 + 0.68 * joy, Math.max(0.02, joy), 1);
    mouth.position.y = -0.964 + 0.092 * worry - 0.179 * gasp;
    mouth.scale.set(0.364 - 0.15 * worry + 0.094 * panic + 0.244 * gasp,
      0.139 + 0.103 * worry + 0.091 * panic + 0.311 * gasp, 1);
    teeth.visible = gasp > 0.03;
    teeth.scale.y = 0.217 * Math.max(0.03, gasp);
    sweat.forEach((drop, i) => {
      drop.visible = panic > 0.2;
      const phase = (t * 2.1 + i * 0.173) % 1;
      const side = i % 2 ? 1 : -1;
      drop.position.set(side * (1.35 + 0.93 * phase), 0.37 - i * 0.14 + 0.36 * sin(phase * PI) - phase * phase, 0.8);
      drop.scale.setScalar(panic * sin(phase * PI) * 1.25);
      drop.rotation.z = side * (1.36 - 1.83 * phase);
    });
    wig(f);
  };
}

const CANDY = [0xff3559, 0xffaa17, 0x42a6ff, 0x50cf77, 0xff5ead];
function buildCake(scene: Scene, kit: Kit) {
  const { oval, piece, tier, curl, solid, white, bake } = kit;
  const cake = group(scene, 0, 0, 2.05);
  const pastry = group(cake);
  const cream = 0xfff3d5;
  tier(pastry, 0xe6cad8, -2.864, 1.64, 0.115);
  tier(pastry, 0xfffcf0, -2.792, 1.677, 0.071);
  tier(pastry, 0xff90a5, -2.577, 1.465, 0.404);
  tier(pastry, cream, -2.415, 1.498, 0.104);
  tier(pastry, 0xffafae, -2.196, 1.224, 0.365);
  tier(pastry, cream, -2.048, 1.256, 0.116);
  const berryGeo = new SphereGeometry(1, 14, 10);
  const points = berryGeo.getAttribute('position');
  for (let i = 0; i < points.count; i++) {
    const y = points.getY(i);
    points.setXYZ(i, points.getX(i) * (1 - y * 0.29), y, points.getZ(i) * (1 - y * 0.29));
  }
  berryGeo.computeVertexNormals();
  function berry(x: number, y: number, z: number, scale: number, angle: number) {
    const fruit = group(pastry, x, y, z);
    fruit.rotation.z = angle;
    fruit.scale.setScalar(scale);
    piece(fruit, berryGeo, 0xf42b40, 0, 0, 0, 0.15, 0.191, 0.151, 1.105);
    oval(fruit, white, -0.059, 0.062, 0.123, 0.039, 0.053, 0.02);
    for (const side of SIDES) {
      oval(fruit, 0x479443, side * 0.08, -0.132, 0.068, 0.102, 0.043, 0.068).rotation.z = side * 0.48;
      oval(fruit, 0xffc560, side * 0.061, -0.046, 0.144, 0.014, 0.026, 0.01);
    }
  }
  for (let j = 0; j < 2; j++) {
    const radius = j ? 1.214 : 1.449;
    const y = j ? -2.071 : -2.443;
    for (let i = -6; i <= 6; i++) {
      const angle = i * PI / 12;
      const x = sin(angle) * radius, z = cos(angle) * radius;
      oval(pastry, cream, x, y, z, 0.221, i % 3 ? 0.094 : 0.172, 0.119, 1.086);
      if (!j) {
        if (!(i % 2)) berry(x, -2.65, z, 0.765, sin(i) * 0.38);
        else oval(pastry, cream, x, -2.715, z, 0.181, 0.094, 0.116, 1.09);
      } else if (i % 2 !== 0) berry(x * 0.85, -1.867, z * 0.85, 1.04, sin(i) * 0.31);
      else {
        const dollop = group(pastry, x * 0.84, -1.965, z * 0.84);
        oval(dollop, cream, 0, 0.027, 0, 0.182, 0.108, 0.159, 1.084);
        curl(dollop, 0xfff9ef, [[-0.064, 0.055, 0], [0.022, 0.105, 0.028], [0.028, 0.184, 0],
          [-0.032, 0.261, -0.027]], 0.126, 0.04, 0.015);
      }
    }
  }
  const wax = new CylinderGeometry(0.078, 0.078, 0.55, 12);
  const band = new CylinderGeometry(0.08, 0.08, 0.079, 12, 1, true);
  const stripe = band.getAttribute('position');
  for (let i = 0; i < stripe.count; i++) stripe.setY(i, stripe.getY(i) + stripe.getX(i) * 0.72);
  const cone = new ConeGeometry(0.111, 0.279, 10);
  const candles = CANDLE_X.map((x, i) => {
    const z = Math.abs(x) * -0.28;
    const y = -1.446 + (i % 2) * 0.042;
    piece(pastry, wax, cream, x, y - 0.28, z, 1, 1, 1, 1.14);
    for (const offset of [-0.445, -0.278, -0.111]) piece(pastry, band, CANDY[i], x, y + offset, z);
    oval(pastry, 0x381a23, x, y + 0.021, z, 0.021, 0.068, 0.021);
    const flame = group(cake, x, y + 0.045, z);
    const orange = solid(0xff6b16);
    oval(flame, orange, 0, 0.112, 0, 0.117, 0.124, 0.11, 1.115);
    piece(flame, cone, orange, 0, 0.282, 0, 1, 1, 1, 1.096);
    oval(flame, solid(0xffee48), 0, 0.13, 0.08, 0.073, 0.131, 0.063);
    oval(flame, white, 0, 0.094, 0.133, 0.033, 0.057, 0.024);
    bake(flame);
    const smoke = Array.from({ length: 3 }, () => oval(cake, 0xfffaf0, x, y, z, 1, 1, 1, 1.127));
    return { x, y, z, flame, smoke };
  });
  bake(pastry);
  const glow = new PointLight(0xff9637, 0, 3.4, 1.35);
  glow.position.set(0, -1.14, 2.48);
  scene.add(glow);
  const chunks = Array.from({ length: 18 }, (_, i) =>
    oval(scene, i % 3 ? 0xfff6dd : 0xff9cb6, 0, 0, 0, 0.132, 0.092, 0.118, 1.14));
  return (f: Frame) => {
    const { t, lateral, flight, gone } = f;
    cake.scale.x = f.s.isSuper ? 1.13 : 1;
    let light = 0;
    candles.forEach(({ x, y, z, flame, smoke }, i) => {
      const size = flameSize(f, i);
      const flicker = sin(29 * t + i * 2.8) * 0.12 + cos(48 * t - i) * 0.09;
      flame.visible = size > 0.03;
      flame.scale.set(Math.sqrt(size), size * (1 + flicker), Math.sqrt(size));
      flame.rotation.set(-f.force * 1.04, 0, -(Math.sign(lateral || -x || 1) * 0.85 + lateral * 0.46) * f.force + flicker);
      light += size * (1 + flicker);
      smoke.forEach((puff, j) => {
        puff.visible = !flame.visible && (!f.reveal || f.age < 0.81) && (!f.mini || !j);
        if (!puff.visible) return;
        const a = (t * 1.51 + i * 0.38 + j / 3) % 1;
        const r = (0.051 + a * 0.078) * sin(PI * a) ** 0.5;
        puff.position.set(x + a * (lateral * 0.46 + x * 0.18) + 0.087 * sin(a * 6 + i), y + a * 0.67, z - a * 0.41);
        puff.scale.set(r * 1.24, r, r);
      });
    });
    glow.intensity = light * 0.073;
    chunks.forEach((chunk, i) => {
      const side = i % 2 ? 1 : -1;
      chunk.visible = gone && flight < 0.93 && (!f.mini || i < 8);
      if (!chunk.visible) return;
      chunk.position.set(side * (noise(i) + (2.8 + 9 * noise(91 + i)) * flight),
        -2.17 + (5.4 + noise(58 + i) * 10.5) * flight - 10.2 * flight ** 2,
        2.76 + (2 + noise(i + 10) * 8) * flight);
      chunk.rotation.set(flight * (i + 4), i * flight, i + flight * 8);
    });
  };
}

function buildGusts(scene: Scene, kit: Kit) {
  const { curl, oval, white, solid, bake } = kit;
  const jets = SEATS.map(() => {
    const jet = group(scene);
    const body = group(jet);
    curl(body, white, [[0, 0, 0], [0.7, 0.063, 0], [1.58, -0.062, 0.08],
      [2.28, 0.08, 0.03], [2.84, 0, 0]], 0.139, 1.56, 0.034);
    curl(body, solid(0xbbdaec), [[0, -0.035, 0.09], [0.84, -0.02, 0.13], [1.57, -0.14, 0.195],
      [2.39, -0.033, 0.16]], 0.045, 0.03, 0);
    oval(body, white, 2.87, 0.01, 0, 0.36, 0.264, 0.23, 1.117);
    oval(body, white, 2.55, -0.113, 0.024, 0.26, 0.23, 0.189, 1.116);
    curl(body, white, [[2.26, 0.027, 0.045], [2.48, 0.293, 0.071], [2.83, 0.32, 0.1],
      [2.94, 0.10, 0.17], [2.81, -0.007, 0.218], [2.67, 0.12, 0.183]], 0.174, 0.24, 0.028);
    bake(body);
    const puffs = Array.from({ length: 3 }, () => oval(jet, white, 0, 0, 0, 1, 1, 1, 1.15));
    return { jet, puffs };
  });
  return (f: Frame) => {
    for (const id of SEATS) {
      const { jet, puffs } = jets[id];
      const { side, mouthX, mouthY, flow, z, q, angle, length, thickness, radius, phase } = f.slots[id];
      jet.visible = flow > 0.012;
      if (!jet.visible) continue;
      jet.position.set((mouthX - f.cx) * q, (f.cy - mouthY) * q, z);
      jet.rotation.z = -side * angle;
      jet.scale.set(-side * length * q / 3.2, radius * q / 0.139, thickness);
      puffs.forEach((puff, j) => {
        const u = (phase + j / 3) % 1;
        const r = sin(PI * u) * (0.076 + j * 0.035);
        puff.position.set(2.84 * u, (j % 2 ? 1 : -1) * (0.1 + 0.105 * sin(u * 8)), 0.075);
        puff.scale.set(r * 2.2, r, r);
      });
    }
  };
}

const SMALL_STAGE = { rw: 640, rh: 360 };
const LARGE_STAGE = { rw: 768, rh: 432 };
function stageResolution() {
  return Math.min(window.innerWidth, window.innerHeight) < 640 ? SMALL_STAGE : LARGE_STAGE;
}

function buildStudio() {
  // Live and stills share one backing store, even during a monitor transition.
  const resolution = stageResolution();
  const canvas = document.createElement('canvas');
  canvas.width = resolution.rw;
  canvas.height = resolution.rh;
  const options = {
    antialias: resolution === LARGE_STAGE && window.devicePixelRatio <= 1.5,
    alpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance',
  } as const;
  const context = canvas.getContext('webgl2', options);
  if (!context || !(context instanceof WebGL2RenderingContext) || context.isContextLost()) return null;
  const renderer = new WebGLRenderer({ canvas, context, ...options });
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  let lost = false;
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    lost = true;
  });
  canvas.addEventListener('webglcontextrestored', () => { lost = false; });
  const scene = new Scene();
  const camera = new PerspectiveCamera(30, 16 / 9, 0.1, 45);
  camera.position.z = CAMERA_Z;
  const key = new DirectionalLight(0xffecd9, 2.35);
  key.position.set(-4, 6, 5);
  const rim = new DirectionalLight(0xffbea0, 1.18);
  rim.position.set(3.6, 2.6, -4);
  scene.add(new AmbientLight(0xffebef, 0.99), key, rim);
  const kit = celKit();
  const poseGrandpa = buildGrandpa(scene, kit);
  const poseCake = buildCake(scene, kit);
  const poseGusts = buildGusts(scene, kit);
  return (ctx: Canvas, f: Frame) => {
    if (lost || context.isContextLost()) return false;
    const { w, h, u, cy } = f;
    const { rw, rh } = stageResolution();
    if (canvas.width !== rw || canvas.height !== rh) renderer.setSize(rw, rh, false);
    // Project for the destination aspect. The blit fits the whole buffer to that same rectangle.
    camera.fov = MathUtils.radToDeg(2 * Math.atan(h / (2 * u * CAMERA_Z)));
    camera.setViewOffset(w, h, 0, h * 0.5 - cy, w, h);
    poseGrandpa(f);
    poseCake(f);
    poseGusts(f);
    renderer.render(scene, camera);
    if (lost || context.isContextLost()) return false;
    // Consume the non-preserved buffer synchronously, including for Polaroids.
    ctx.drawImage(canvas, 0, 0, w, h);
    return true;
  };
}

let studio: ReturnType<typeof buildStudio> | undefined;
function compositeStage(ctx: Canvas, f: Frame, assets: AssetBundle) {
  if (f.mini) return drawFallback(ctx, f, assets);
  try {
    if (studio === undefined) studio = buildStudio();
    if (studio?.(ctx, f)) return;
  } catch {
    // Unsupported WebGL / driver failure. Avoid allocating a new context on every frame.
    studio = null;
  }
  drawFallback(ctx, f, assets);
}

// Canvas broadcast pass. Stage art and cel accents use the same camera layout
// as the meshes so the tabletop, mouths and streams meet at any aspect ratio.
const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';
function ellipse(c: Canvas, x: number, y: number, rx: number, ry: number, color: string, line = 0, angle = 0) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, angle, 0, TAU);
  c.fillStyle = color;
  c.fill();
  if (line) {
    c.lineWidth = line;
    c.strokeStyle = INK;
    c.stroke();
  }
}

function panel(c: Canvas, x: number, y: number, w: number, h: number, r: number,
  color: string, edge = INK, line = 0) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = color;
  c.fill();
  if (line) {
    c.strokeStyle = edge;
    c.lineWidth = line;
    c.stroke();
  }
}

function backdrop(c: Canvas, f: Frame, assets: AssetBundle) {
  const { w, h, cx, bannerTop: top, bannerW: dw, ribbonH: rh, tableY, u } = f;
  const img = assets.get('act2_bg');
  const desk = tableY - 0.52 * u;
  c.save();
  if (img) {
    // Preserve the painted light rig and the exact ribbon registration even
    // on short, extra-wide CRTs. Stretch only the unlettered curtain folds.
    const bands = [[0, 0], [0.105, top], [0.3125, top + rh], [0.83, desk], [1, h]];
    for (let i = 1; i < bands.length; i++) {
      const [src, dst] = bands[i - 1], [end, bottom] = bands[i];
      if (bottom <= dst) continue;
      c.drawImage(img, 0, src * img.naturalHeight, img.naturalWidth, (end - src) * img.naturalHeight,
        cx - dw / 2, dst, dw, bottom - dst + 0.55);
    }
  } else {
    c.fillStyle = '#6e1835';
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 16; i++) {
      const x = w * i / 16;
      const g = c.createLinearGradient(x, 0, x + w / 16, 0);
      g.addColorStop(0, '#591337');
      g.addColorStop(0.6, '#c93756');
      g.addColorStop(1, '#6e1841');
      c.fillStyle = g;
      c.fillRect(x, 0, w / 16 + 1, desk);
    }
    for (const side of SIDES) {
      c.fillStyle = '#ffb04233';
      c.beginPath();
      c.moveTo(cx + side * 0.34 * w, 0);
      c.lineTo(cx - w * 0.23, desk);
      c.lineTo(cx + w * 0.23, desk);
      c.fill();
      ellipse(c, cx + side * w * 0.34, top * 0.48, rh * 0.41, rh * 0.21, '#ffe59a', rh * 0.09);
      c.fillStyle = INK;
      c.fillRect(cx + side * dw * 0.122, 0, rh * 0.04, top + rh * 0.28);
      panel(c, cx + side * dw * 0.18 - dw * 0.052, top + rh * 0.42, dw * 0.104, rh * 0.5,
        rh * 0.05, '#ee9c18', INK, 0.05 * rh);
    }
    c.beginPath();
    c.moveTo(cx - dw * 0.17, top + rh * 0.34);
    c.quadraticCurveTo(cx, top - rh * 0.32, cx + dw * 0.17, top + rh * 0.34);
    c.lineTo(cx + dw * 0.17, top + rh * 0.91);
    c.quadraticCurveTo(cx, top + rh * 0.24, cx - dw * 0.17, top + rh * 0.91);
    c.closePath();
    c.fillStyle = '#ffcf39';
    c.fill();
    c.strokeStyle = INK;
    c.lineWidth = rh * 0.044;
    c.stroke();
    c.fillStyle = '#d37d38';
    c.fillRect(0, desk, w, h - desk);
  }
  drawBackdropVeil(c, w, h, f.mini);
  drawRibbonBanner(c, f);
  c.restore();
  ellipse(c, cx, tableY - u * 0.24, u * 2.27, u * 0.225, 'rgba(71,17,31,0.45)');
}

function drawRibbonBanner(c: Canvas, f: Frame) {
  const { bannerW, ribbonH, ribbon } = f;
  const dw = Math.max(1, Math.round(bannerW)), rh = Math.max(1, Math.round(ribbonH));
  const x = f.cx + bannerW * 0.004, y = f.bannerTop + ribbonH * 0.369;
  // Cache just the lettered strip at 2x. Standby, live and stills have separate sizes.
  if (!ribbon.canvas && typeof document !== 'undefined') ribbon.canvas = document.createElement('canvas');
  const tile = ribbon.canvas;
  if (!tile) return paintRibbonLetters(c, x, y, bannerW, ribbonH);
  const lang = getLang();
  if (ribbon.width !== dw || ribbon.height !== rh || ribbon.lang !== lang) {
    const ink = tile.getContext('2d');
    if (!ink) return paintRibbonLetters(c, x, y, bannerW, ribbonH);
    tile.width = Math.ceil(dw * 0.32) * 2;
    tile.height = rh * 2;
    ink.scale(2, 2);
    paintRibbonLetters(ink, tile.width / 4, rh / 2, dw, rh);
    ribbon.width = dw;
    ribbon.height = rh;
    ribbon.lang = lang;
  }
  c.drawImage(tile, x - tile.width / 4, y - rh / 2, tile.width / 2, rh);
}

function paintRibbonLetters(c: Canvas, cx: number, cy: number, dw: number, rh: number) {
  const title = t('爷爷80大寿SP!!', "GRANDPA'S 80TH SP!!");
  const english = getLang() === 'en';
  const size = Math.min(dw * 0.037, rh * 0.448);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = c.lineCap = 'round';
  c.font = '1000 ' + size + 'px ' + FONT;
  const advances = Array.from(title, ch => c.measureText(ch).width + size * 0.025);
  const width = advances.reduce((a, b) => a + b, 0);
  c.translate(cx, cy);
  c.scale(Math.min(1, dw * 0.26 / width), 1);
  let pen = -width / 2;
  for (let i = 0; i < title.length; i++) {
    const x = pen + advances[i] * 0.5;
    const k = 2 * x / width;
    c.save();
    c.translate(x, k * k * 0.135 * rh);
    c.rotate(k * 0.194);
    c.strokeStyle = '#fff2ac';
    c.lineWidth = size * 0.15;
    c.strokeText(title[i], 0, size * 0.044);
    const dark = english ? i < 9 || i >= 15 : i < 2 || i === 4 || i === 5;
    c.strokeStyle = c.fillStyle = dark ? '#201626' : '#bb0e29';
    c.lineWidth = size * 0.037;
    c.strokeText(title[i], 0, 0);
    c.fillText(title[i], 0, 0);
    c.restore();
    pen += advances[i];
  }
}

function speedLines(c: Canvas, f: Frame) {
  const strength = f.gone ? 1 - 0.75 * smoothstep(f.age, 0.39, 1.2) : f.panic;
  if (strength < 0.12) return;
  c.save();
  c.translate(f.cx, f.cy);
  c.scale(f.w * 0.5, f.h * 0.53);
  for (let i = 0; i < 52; i++) {
    const a = i * 2.4;
    const r = 0.55 + 0.34 * noise(i) + 0.036 * sin(f.t * 18 + i * 2);
    c.fillStyle = i % 3 ? '#ffeda0' : '#fff';
    c.globalAlpha = strength * (0.25 + noise(53 + i) * 0.62);
    c.beginPath();
    c.moveTo(cos(a) * r, sin(a) * r);
    c.lineTo(cos(a - 0.009) * 1.4, sin(a - 0.009) * 1.4);
    c.lineTo(cos(a + 0.015) * 1.4, sin(a + 0.015) * 1.4);
    c.fill();
  }
  c.restore();
}

function drawFallback(c: Canvas, f: Frame, assets: AssetBundle) {
  const { t, u, cx, cy, gone, panic, flight, wigAngle } = f;
  for (const { side, mouthX, mouthY, flow, angle, length, radius } of f.slots) {
    if (flow <= 0.012) continue;
    c.save();
    c.translate(mouthX, mouthY);
    c.scale(-side, 1);
    c.rotate(-angle);
    for (let layer = 0; layer < 2; layer++) {
      c.beginPath();
      for (let i = 0; i <= 12; i++) {
        const a = i / 12;
        const r = radius * (0.74 + a * 1.15 + 0.13 * sin(t * 21 - i)) + (layer ? 0 : u * 0.04);
        const x = length * a, y = 0.08 * u * a * sin(i - t * 9), rx = r * 1.28 + length / 22;
        c.moveTo(x + rx, y);
        c.ellipse(x, y, rx, r, 0, 0, TAU);
      }
      c.fillStyle = layer ? '#fffefa' : INK;
      c.fill();
    }
    c.restore();
  }
  c.save();
  c.translate(cx, cy);
  c.scale(u, u);
  c.save();
  c.translate(0, -f.headY);
  c.rotate(-f.tilt);
  const grandpa = assets.get(panic > 0.68 ? 'grandpa_shock' : 'grandpa_calm');
  if (grandpa) c.drawImage(grandpa, -2.13, -1.51, 4.26, 4.26);
  else {
    ellipse(c, 0, 1.91, 1.98, 0.83, '#493079', 0.07);
    for (const side of SIDES) ellipse(c, side * 1.38, 0.22, 0.36, 0.42, '#ffae7c', 0.06);
    ellipse(c, 0, 0, 1.46, 1.42, '#ffbc84', 0.065);
    ellipse(c, -0.58, -1.035, 0.28, 0.08, '#fff', 0, -0.47);
    ellipse(c, 0, 0.97, 0.39 - f.worry * 0.17 + f.gasp * 0.34, 0.23 + f.gasp * 0.43, '#521027', 0.052);
    for (const side of SIDES) {
      ellipse(c, side * 0.56, -0.05, 0.49, 0.49 + panic * 0.12, '#fff6dd', 0.104);
      ellipse(c, side * 0.56 + sideOf(f.strongest) * 0.1, -0.05, 0.15 - panic * 0.08, 0.19 - panic * 0.1, INK);
      ellipse(c, side * 0.99, 0.48, 0.27, 0.16, '#ff7764');
      ellipse(c, side * 0.51, 0.63, 0.615, 0.21, '#fff5ec', 0.043, side * 0.27);
    }
    ellipse(c, 0, 0.28, 0.36, 0.257, '#ff895a', 0.041);
  }
  if (flight < 0.93) {
    c.save();
    const scale = gone ? CAMERA_Z / (CAMERA_Z - f.launchZ) : 1;
    c.translate(gone ? f.launchX * scale : 0, gone ? -f.launchY * scale : -1.33 + 0.64 * sin(wigAngle));
    c.rotate(gone ? flight * f.s.wigLaunchDir * 14 : 0.049 * sin(t * 7) + wigAngle * 0.36);
    c.scale(scale, scale * (gone ? 1 : 1 + 0.042 * sin(t * 20)));
    const wig = assets.get('grandpa_wig');
    if (wig) c.drawImage(wig, -1.39, -0.99, 2.78, 1.92);
    else {
      ellipse(c, 0, 0, 1.245, 0.57, '#644137', 0.069);
      for (let i = 0; i < 6; i++) ellipse(c, (i - 2.5) * 0.39, -0.05, 0.27, 0.61,
        i % 2 ? '#91827c' : '#deccc1', 0.046, 0.45 + (f.mini ? 0.05 * sin(t * 6 + i) : f.strands[i].roll));
    }
    c.restore();
  }
  c.restore();
  const cake = assets.get('birthday_cake');
  c.scale(f.s.isSuper ? 1.13 : 1, 1);
  if (cake) c.drawImage(cake, -1.88, 1.15, 3.76, 2.65);
  else {
    for (let i = 0; i < 2; i++) {
      panel(c, -1.44 - i * 0.21, 2.1 + 0.78 * i, 2.88 + 0.42 * i, 0.83, 0.17, '#ff91aa', INK, 0.06);
      panel(c, -1.48 - i * 0.21, 2.02 + 0.78 * i, 2.96 + 0.42 * i, 0.38, 0.16, '#fff5df', INK, 0.05);
      for (let j = -2; j <= 2; j++) ellipse(c, j * 0.55, 2.08 + i * 0.77, 0.152, 0.195, '#ec2442', 0.04);
    }
  }
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 0.404;
    if (!cake) panel(c, x - 0.099, 1.42, 0.198, 0.62, 0.04,
      '#' + CANDY[i].toString(16).padStart(6, '0'), INK, 0.042);
    const size = flameSize(f, i);
    if (size > 0.03) {
      c.save();
      c.translate(x, 1.399);
      c.rotate(f.force * Math.sign(f.lateral || -x || 1) * 0.9 + 0.095 * sin(t * 29 + i));
      c.scale(Math.sqrt(size), size);
      ellipse(c, 0, -0.184, 0.124, 0.229, '#ff7920', 0.032);
      ellipse(c, 0, -0.145, 0.071, 0.149, '#fff761');
      c.restore();
    } else {
      const a = (t * 1.6 + i * 0.34) % 1;
      ellipse(c, x + sin(a * 7) * 0.083, 1.42 - a * 0.57, 0.102, 0.08, '#fff9ee', 0.021);
    }
  }
  c.restore();
}

function drawGuestFallback(c: Canvas) {
  // A collared bust with the same knot, lips and shoulder baseline as the PNG.
  c.save();
  c.beginPath();
  c.rect(0, 0, BUST_W, 388);
  c.clip();
  ellipse(c, 168, 387, 115, 84, '#fff2d9', 7);
  panel(c, 103, 308, 130, 96, 16, '#2b2435', INK, 6);
  panel(c, 136, 254, 63, 73, 12, '#ffbe98', INK, 6);
  c.beginPath();
  c.moveTo(120, 302); c.lineTo(139, 289); c.lineTo(176, 322); c.lineTo(202, 295);
  c.lineTo(222, 307); c.lineTo(208, 352); c.lineTo(176, 329); c.lineTo(146, 353);
  c.closePath();
  c.fillStyle = '#fff2d9';
  c.fill(); c.stroke();
  c.restore();
  ellipse(c, 177, 162, 133, 148, '#251d29', 7);
  ellipse(c, 194, 188, 111, 105, '#ffbe98', 6);
  ellipse(c, 111, 226, 35, 38, '#ffbe98', 5);
  for (const x of [211, 268]) {
    ellipse(c, x, 177, 20, 32, '#fffdfa', 5);
    ellipse(c, x + 8, 179, 10, 22, INK);
    ellipse(c, x + 5, 168, 4, 6, '#fff');
  }
  ellipse(c, 190, 229, 23, 13, '#ff9085', 0, -0.2);
  ellipse(c, LIP_X, LIP_Y, 8, 13, '#b64155', 5);
  c.save();
  c.translate(53, 173);
  c.rotate(-0.39);
  panel(c, 0, -19, 258, 39, 14, '#fffafa', INK, 6);
  c.restore();
}

// Draw in the original sprite coordinates so the accessories mirror and
// breathe with the portrait. The pin joins the two painted white tails.
function drawGuestAccessories(c: Canvas, seat: SeatMeta | undefined, color: string): number {
  c.strokeStyle = INK;
  c.lineWidth = 6;
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(55, 184);
  c.quadraticCurveTo(39, 157, 12, 173);
  c.lineTo(12, 204);
  c.quadraticCurveTo(35, 190, 55, 188);
  c.moveTo(54, 190);
  c.quadraticCurveTo(29, 202, 17, 237);
  c.lineTo(48, 255);
  c.lineTo(60, 194);
  c.fill();
  c.stroke();
  ellipse(c, 55, 185, 16, 16, color, 6);
  ellipse(c, 50, 180, 5, 4, '#fff6c4');

  const hat = seat?.avatar?.hatId;
  if (!hat || hat === 'headband') return 12;
  c.fillStyle = color;
  c.lineWidth = 7;
  c.beginPath();
  if (hat === 'grad') {
    panel(c, 101, 22, 117, 43, 14, '#282139', INK, 7);
    c.beginPath();
    c.moveTo(50, 20); c.lineTo(156, -23); c.lineTo(264, 11); c.lineTo(157, 49);
    c.closePath(); c.fillStyle = color; c.fill(); c.stroke();
    c.beginPath();
    c.moveTo(155, 14); c.quadraticCurveTo(69, 10, 70, 67);
    c.strokeStyle = INK; c.lineWidth = 14; c.stroke();
    c.strokeStyle = '#ffd34a'; c.lineWidth = 6; c.stroke();
    ellipse(c, 69, 72, 12, 20, '#ffce3f', 5, 0.26);
    ellipse(c, 155, 14, 11, 8, '#ffdf6a', 5);
    return -27;
  }
  if (hat === 'party') {
    c.moveTo(93, 59); c.lineTo(134, -38); c.lineTo(210, 43);
    c.quadraticCurveTo(165, 66, 93, 59);
    c.fill(); c.stroke();
    c.beginPath();
    c.moveTo(105, 31); c.lineTo(165, -4); c.lineTo(180, 12); c.lineTo(97, 51);
    c.fillStyle = '#fff6cf'; c.fill();
    ellipse(c, 134, -38, 16, 16, '#fff2a6', 6);
    return -57;
  }
  c.moveTo(94, 57); c.lineTo(68, -14); c.lineTo(123, 11); c.lineTo(150, -36);
  c.lineTo(188, 5); c.lineTo(233, -26); c.lineTo(222, 44);
  c.quadraticCurveTo(160, 65, 94, 57);
  c.fill(); c.stroke();
  ellipse(c, 154, 24, 12, 15, '#ffedac', 5);
  return -40;
}

// The WebGL jet is composited behind the guests. Paint only its narrow
// leading section over the foreground cheek, tapering right into the 'o'.
function drawLipGust(c: Canvas, slot: GuestSlot) {
  const { flow, mouthX, mouthY, side, angle, sy, radius, length } = slot;
  if (flow <= 0.012) return;
  const d = Math.min(sy * 84, length * 0.54);
  const r = radius * 0.88;
  c.save();
  c.translate(mouthX, mouthY);
  c.scale(-side, 1);
  c.rotate(-angle);
  c.beginPath();
  c.moveTo(0, -sy * 4);
  c.quadraticCurveTo(d * 0.48, -r * 0.94, d, -r);
  c.lineTo(d, r * 0.65);
  c.quadraticCurveTo(d * 0.52, r * 0.76, 0, sy * 4);
  c.fillStyle = '#fffdf3';
  c.fill();
  c.beginPath();
  c.moveTo(0, sy * 4);
  c.quadraticCurveTo(d * 0.52, r * 0.76, d, r * 0.65);
  c.strokeStyle = '#bbdaec';
  c.lineWidth = Math.max(0.7, sy * 7);
  c.stroke();
  c.restore();
}

function drawFlanks(c: Canvas, f: Frame, seats: SeatMeta[], me: SeatId, assets: AssetBundle) {
  const sprite = assets.get('blower_head');
  const { width, height } = f.layout;
  let headTop = 0;
  for (const id of SEATS) {
    const seat = seats[id];
    const color = seat?.color ?? ['#ffdb39', '#ff6784', '#46d6ff', '#56eb99'][id];
    const slot = f.slots[id];
    const { x, y, a, c: shear, sy, tx, ty } = slot;
    const power = f.p[id];
    const mine = me === id && f.live;
    const guilty = f.gone && f.s.culpritSeats.includes(id);
    // Standby and the full-bleed photo have no score cards.
    if (!f.live) ellipse(c, x, y + 10 * sy, 133 * sy, 13 * sy, '#41172288');
    c.save();
    c.transform(a, 0, shear, sy, tx, ty);
    if (sprite) c.drawImage(sprite, 0, 0, BUST_W, BUST_H);
    else drawGuestFallback(c);
    const hatTop = drawGuestAccessories(c, seat, color);
    if (mine) headTop = ty + sy * hatTop;
    c.restore();
    drawLipGust(c, slot);
    if (!f.live) continue;

    c.save();
    c.translate(x, y);
    const edge = Math.max(1, height * 0.072);
    panel(c, -width / 2, 0, width, height, height * 0.21, mine ? '#fff2bc' : '#211c2a',
      guilty ? '#ff3b36' : color, edge);
    const score = '· ' + Math.round(seat?.score ?? 0);
    const symbol = seat?.symbol ?? ['★', '♥', '◆', '♣'][id];
    const fontSize = height * 0.494;
    c.font = '900 ' + fontSize + 'px ' + FONT;
    c.textAlign = 'left';
    c.fillStyle = mine ? '#20172c' : '#fff8ea';
    const scoreW = Math.min(width * 0.37, c.measureText(score).width);
    const pad = height * 0.21;
    c.fillText(symbol + ' ' + (seat?.name || t('嘉宾', 'Guest')), -width / 2 + pad, height * 0.365,
      width - scoreW - pad * 2.5);
    c.fillStyle = mine ? '#a52218' : color;
    c.textAlign = 'right';
    c.fillText(score, width / 2 - pad, height * 0.365, scoreW);
    const bar = width - 2 * pad;
    panel(c, -bar / 2, height * 0.687, bar, height * 0.183, edge, '#09091b');
    if (power > 0) panel(c, -bar / 2, height * 0.687, bar * power, height * 0.183, edge, guilty ? '#ff3d39' : color);
    c.restore();
  }
  return headTop;
}

function drawApron(c: Canvas, f: Frame) {
  const { w, h, cx, tableY, s, ratio } = f;
  const apron = h - tableY;
  const width = Math.min(w * 0.89, h * 1.49);
  const line = Math.max(1, apron * 0.034);
  c.save();
  c.translate(cx, tableY);
  const wood = c.createLinearGradient(0, 0, 0, apron);
  wood.addColorStop(0, '#ffc071');
  wood.addColorStop(0.10, '#b35d2d');
  wood.addColorStop(0.68, '#7c321c');
  wood.addColorStop(1, '#461f1a');
  c.fillStyle = wood;
  c.fillRect(-cx, 0, w, apron);
  for (let i = 0; i < 11; i++) {
    c.fillStyle = i % 3 ? '#2d100f30' : '#ffc06850';
    c.fillRect(-cx, apron * noise(i), w, apron * 0.022);
  }
  c.fillStyle = INK;
  c.fillRect(-cx, 0, w, line);
  const left = -width / 2;
  panel(c, left, apron * 0.057, width, apron * 0.89, apron * 0.143, '#201b2b', '#fbd28c', line);
  const pillW = width * 0.27;
  const size = Math.min(apron * 0.286, width * 0.034);
  const remaining = Math.max(0, (f.reveal ? ROUND_MS : BLOW_MS) - s.roundElapsedMs) / 1000;
  const clock = 'R' + (s.roundIndex + 1) + '/' + s.totalRounds + '  ' + remaining.toFixed(1) + 's';
  panel(c, left + line * 1.7, apron * 0.123, pillW, apron * 0.321, apron * 0.13, '#443440');
  c.font = '900 ' + size + 'px ' + FONT;
  c.fillStyle = '#fff4c6';
  c.fillText(clock, left + line * 1.7 + pillW / 2, apron * 0.285, pillW * 0.94);
  const warning = !f.reveal && sum(s.lungPowers) >= s.maxWind * 0.85;
  const callout = f.reveal ? '' : warning ? wigWarning() : roundBanner(s.roundIndex, s.isSuper);
  if (callout) {
    const x = width * 0.139;
    if (warning && sin(f.t * 14) > 0) {
      panel(c, x - width * 0.274, apron * 0.104, width * 0.548, apron * 0.35, line, '#b61825');
    }
    c.fillStyle = warning ? '#fff5d0' : '#ffdc64';
    c.fillText(callout, x, apron * 0.287, width * 0.53);
  }
  const l = left + 2 * line, span = width - line * 4;
  const marks = [0, meterPosition(s.minWind / s.maxWind), meterPosition(1), 1];
  const labels = [t('🕯️ 弱', '🕯️ WEAK'), t('✓ 安全灭烛', '✓ SAFE ZONE'), t('💨 假发危险', '💨 WIG DANGER')];
  const fills = ['#41587f', '#018857', '#b71b36'];
  const glints = ['#aaceff', '#7dffc5', '#ff927c'];
  const pos = meterPosition(ratio);
  for (let i = 0; i < 3; i++) {
    const x = l + marks[i] * span, zone = (marks[i + 1] - marks[i]) * span - line * 0.6;
    panel(c, x, apron * 0.507, zone, apron * 0.361, line, fills[i]);
    c.fillStyle = glints[i];
    c.fillRect(x + line, apron * 0.506, zone - line * 2, line * 0.65);
    c.fillStyle = '#fffdf0';
    c.fillText(labels[i], x + zone / 2, apron * 0.711, zone * 0.93);
  }
  // Position is continuous, but the bounce is purely vertical so it cannot
  // point to the wrong zone at the two thresholds.
  const px = l + pos * span;
  const y = apron * (0.535 - 0.018 * sin(f.t * 14));
  c.fillStyle = '#ffe44f';
  c.beginPath();
  c.moveTo(px, y + line * 2.1);
  c.lineTo(px - line * 3.22, y - line * 1.84);
  c.lineTo(px + line * 3.22, y - line * 1.84);
  c.closePath();
  c.fill();
  c.strokeStyle = INK;
  c.lineWidth = line * 0.96;
  c.stroke();
  c.restore();
}

function splats(c: Canvas, f: Frame) {
  if (!f.gone || f.mini) return;
  for (let i = 0; i < 7; i++) {
    const k = smoothstep(f.flight, 0.085 + 0.019 * i, 0.18 + i * 0.021);
    if (!k) continue;
    const x = f.cx + (i % 2 ? 1 : -1) * f.w * (0.295 + 0.197 * noise(i + 3));
    const y = f.h * (0.09 + 0.61 * noise(i + 12)) + Math.min(f.age, 2) * f.u * 0.26;
    const r = f.u * k * (0.111 + noise(i + 6) * 0.188);
    c.save();
    c.translate(x, y);
    c.rotate(i);
    c.beginPath();
    for (let n = 0; n < 60; n++) {
      const a = n * TAU / 60;
      const d = r * (1 + 0.21 * sin(a * 6) + 0.12 * cos(a * 3));
      c.lineTo(d * cos(a), d * sin(a));
    }
    c.closePath();
    c.strokeStyle = INK;
    c.fillStyle = i % 2 ? '#fff2d5' : '#ffbace';
    c.lineWidth = r * 0.123;
    c.fill(); c.stroke();
    ellipse(c, -r * 0.32, -r * 0.42, r * 0.27, r * 0.126, '#fff');
    ellipse(c, r * 1.56, -r, r * 0.21, r * 0.26, '#fffae9', r * 0.087);
    c.restore();
  }
}

function stamp(c: Canvas, f: Frame) {
  const { s, u, age, frozen } = f;
  if (!s.lastStampText || (!frozen && age < 0.105)) return;
  const color = f.success ? '#97500d' : '#c1111f';
  const gold = f.success ? '#ffda56' : '#fff1d4';
  const text = STAMPS[s.lastOutcome].split(' ');
  const multi = text.length > 1;
  const dt = age - 0.105;
  const slam = frozen ? 1 : 1 + Math.exp(-17 * dt) * (0.9 * cos(dt * 33));
  const side = f.gone ? -s.wigLaunchDir : 1;
  const size = Math.min(u * (frozen ? 4.26 : 3.91), f.w * 0.383);
  const x = Math.min(f.w * 0.5 - size * 0.568, u * (frozen ? 3.31 : 2.92));
  c.save();
  c.translate(f.cx + side * x, f.cy + u * (frozen ? 2.48 : 2.04));
  c.rotate(-0.182);
  c.scale(size * slam / 100, size * slam / 100);
  const h = multi ? 42 : 30;
  panel(c, -50, -h / 2 + 1.6, 100, h, 3, '#41172299', '#2c1420', 1.3);
  panel(c, -50, -h / 2, 100, h, 3, gold, color, 2.4);
  panel(c, -47, -h / 2 + 3, 94, h - 6, 1.6, gold, color, 0.9);
  c.font = '1000 21px ' + FONT;
  c.fillStyle = c.strokeStyle = color;
  c.lineWidth = 0.86;
  c.strokeText(text[0], 0, multi ? -5 : 0, 85);
  c.fillText(text[0], 0, multi ? -5 : 0, 85);
  if (multi) {
    panel(c, -42, 5.1, 84, 11.92, 0.76, color);
    c.fillStyle = gold;
    c.font = 'italic 1000 11.6px Arial, sans-serif';
    c.fillText(text.slice(1).join(' '), 0, 11.37, 81);
  }
  c.globalAlpha = 0.54;
  for (let i = 0; i < 74; i++) {
    c.fillStyle = i % 5 ? gold : color;
    c.fillRect(noise(i) * 99 - 49.5, noise(200 + i) * h - h / 2, 0.34 + noise(i + 27) * 1.63, 0.51);
  }
  c.restore();
}

function renderScene(c: Canvas, w: number, h: number, s: Act2State, seats: SeatMeta[], mySeat: SeatId,
  dtMs: number, elapsedMs: number, assets: AssetBundle, quality: Quality, frozen: boolean) {
  if (w <= 0 || h <= 0) return;
  const f = framePose(c, w, h, s, dtMs, elapsedMs, quality, frozen, mySeat);
  c.save();
  c.beginPath();
  c.rect(0, 0, w, h);
  c.clip();
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = c.lineCap = 'round';
  backdrop(c, f, assets);
  c.save();
  const impact = f.gone && f.live ? 1 - smoothstep(f.age, 0, 0.25) : 0;
  const shakeX = sin(f.t * 86) * f.u * 0.18 * impact;
  const shakeY = cos(f.t * 99) * f.u * 0.125 * impact;
  if (impact) c.translate(shakeX, shakeY);
  speedLines(c, f);
  compositeStage(c, f, assets);
  splats(c, f);
  const playerTop = drawFlanks(c, f, seats, mySeat, assets);
  c.restore();
  if (impact) {
    c.fillStyle = 'rgba(255,240,195,' + 0.62 * impact ** 3 + ')';
    c.fillRect(0, 0, w, h);
  }
  if (f.live) drawApron(c, f);
  if (f.reveal) stamp(c, f);
  if (f.locator) {
    const slot = f.slots[mySeat];
    const x = slot.tx + slot.a * (BUST_W / 2) + slot.c * 50;
    const clearY = mySeat % 2 ? f.layout.upperY + f.layout.height + shakeY + 3 : topSafeY;
    drawPlayerLocator(c, f.locator, x + shakeX, playerTop + shakeY, Math.max(topSafeY, clearY));
  }
  c.restore();
}

export const act2Birthday: ActModule<Act2State> & {
  serialize: typeof serialize;
  deserialize: typeof deserialize;
  getHud: typeof getHud;
  getHudInfo: typeof getHud;
} = {
  id: 2,
  camLabel: 'STUDIO CAM 2',
  get titleZh() { return t('吹蜡烛，别吹爷爷！', 'Candles Out, Wig On!'); },
  titleEn: 'Candles Out, Wig On!',
  get verbCardZh() { return t('按住猛吹，假发一抖就收气！', 'Hold to blow. Ease off when the wig lifts!'); },
  verbCardEn: 'Hold to blow. Ease off when the wig lifts!',
  get minusLabel() { return t('收气 −', 'EASE OFF −'); },
  get plusLabel() { return t('猛吹 +', 'BLOW +'); },
  get quickChats(): ActModule['quickChats'] {
    return [t('爷爷的假发！！', 'His wig!!'), t('快收气啊！！', 'Ease off!!'), t('谁在猛吹？！', 'Who blew?!'), t('吹不动了加油！', 'Blow harder!')];
  },
  createInitialState: (seed, isSingleActMode) => syncable(roundState(seed, isSingleActMode, 0)),
  setHold, applyInput, tickHost, botDecide, getHud, getHudInfo: getHud, serialize, deserialize,
  render(c, w, h, state, seats, mySeatId, dtMs, elapsedMs, assets, quality) {
    if (quality === 'main' && state.wigLaunched && liveSeats.get(state) !== seats) liveSeats.set(state, seats);
    renderScene(c, w, h, state, seats, mySeatId, dtMs, elapsedMs, assets, quality, false);
  },
  renderSnapshot(c, w, h, snap, assets) {
    const s = deserialize(snap.stateCopy);
    s.phase = 'reveal';
    if (s.lastOutcome === 'none') s.lastOutcome = snap.outcome === 'fail' ? 'wig_gone' : snap.outcome;
    s.wigLaunched = s.lastOutcome === 'wig_gone';
    s.lastStampText = STAMPS[s.lastOutcome];
    if (s.lastCaption && snap.stampText !== 'ON AIR!' && !Object.isFrozen(snap)) {
      snap.caption = birthdayCaption(s, snap.seatsCopy);
    }
    renderScene(c, w, h, s, snap.seatsCopy, 0, 0, s.elapsedMs, assets, 'main', true);
  },
};
