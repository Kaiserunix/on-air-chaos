export type BgmTrack = 'lobby' | 'act1' | 'act2' | 'act3' | 'result';

const BPM: Record<BgmTrack, number> = { lobby: 118, act1: 128, act2: 124, act3: 148, result: 126 };
const MASTER_LEVEL = 0.24;
const LOOKAHEAD = 0.12;
const SIXTEENTHS_PER_BAR = 16;
const STINGER_STEPS = 2 * SIXTEENTHS_PER_BAR;

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const unit = (n: number) => Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;

// Gate lengths are in sixteenths. The bass carries the root below each voicing.
type Line = readonly [step: number, midi: number, length: number, accent?: number][];
type Chord = [root: number, ...keys: number[]];

// Fmaj7 – Em7 – Dm7 – G9, resolving to Cmaj7 halfway through the last bar.
const STANDBY: Chord[] = [
  [41, 53, 57, 60, 64], [40, 52, 55, 59, 62], [38, 53, 57, 60, 62],
  [43, 53, 57, 59, 62], [36, 52, 55, 59, 64],
];
const STANDBY_HORNS: Line[] = [
  [[2, 72, 1.4], [5, 69, 0.8], [6, 67, 1.4], [10, 69, 1], [12, 72, 2.8, 1.1]],
  [[0, 71, 3.5], [6, 67, 1], [9, 64, 0.8], [10, 67, 2], [14, 69, 1, 0.7]],
  [[2, 69, 1.4], [5, 65, 0.8], [6, 64, 1.4], [10, 65, 1], [12, 69, 2.8, 1.1]],
  [[0, 71, 2], [3, 74, 1], [6, 77, 1.4], [8, 76, 4.8], [14, 67, 1, 0.7]],
  [[0, 74, 1], [2, 71, 1], [4, 69, 2.8], [8, 67, 1], [10, 64, 3.6]],
];

const MARCH: Chord[] = [
  [36, 64, 67], [43, 59, 65], [41, 60, 69], [43, 62, 65],
  [36, 64, 67], [33, 61, 67], [38, 60, 65], [43, 59, 65],
];
// Zeroes leave space for the brass answers on beats two and four.
const MALLETS = [
  [72, 0, 76, 79, 0, 0, 76, 0, 72, 0, 67, 0, 0, 0, 69, 71],
  [74, 0, 71, 0, 0, 0, 67, 0, 74, 0, 77, 76, 0, 0, 74, 0],
  [72, 0, 77, 81, 0, 0, 77, 0, 72, 0, 69, 0, 0, 0, 72, 0],
  [71, 0, 74, 0, 0, 0, 77, 0, 79, 0, 77, 74, 0, 0, 71, 0],
  [72, 0, 76, 79, 0, 0, 76, 0, 84, 0, 79, 0, 0, 0, 76, 0],
  [73, 0, 76, 0, 0, 0, 79, 0, 81, 0, 79, 76, 0, 0, 73, 0],
  [74, 0, 77, 81, 0, 0, 77, 0, 74, 0, 72, 0, 0, 0, 69, 0],
  [67, 0, 71, 74, 0, 0, 77, 0, 76, 0, 74, 0, 0, 0, 67, 71],
];

// A three-beat birthday dance in F. The high mallet echoes the trumpet's last note.
const BIRTHDAY: Chord[] = [
  [41, 57, 60, 65], [36, 58, 60, 64], [38, 57, 62, 65], [33, 55, 61, 64],
  [34, 58, 62, 65], [41, 57, 60, 65], [43, 58, 62, 65], [36, 58, 60, 64],
];
const PARTY_HORNS: Line[] = [
  [[0, 69, 2.5], [3, 72, 0.8], [4, 77, 3.4]],
  [[0, 76, 2.5], [4, 72, 1.3], [6, 70, 1.4]],
  [[0, 69, 2.5], [3, 72, 0.8], [4, 74, 3.4]],
  [[0, 73, 2.6], [4, 69, 3.2]],
  [[0, 70, 2.5], [3, 74, 0.8], [4, 77, 3.4]],
  [[0, 81, 2.4], [4, 79, 1.3], [6, 77, 1.3]],
  [[0, 74, 2.5], [3, 77, 0.8], [4, 79, 3.2]],
  [[0, 76, 2.6], [4, 72, 3.2]],
];

// D Yo pentatonic (D E G A B). Offbeat rests let the rim and horn section cut through.
const FESTIVAL = [
  [62, 69, 74, 69, 71, 0, 69, 67, 62, 69, 74, 76, 74, 0, 69, 67],
  [67, 71, 74, 71, 76, 0, 74, 71, 67, 71, 74, 76, 79, 0, 76, 74],
  [62, 69, 74, 69, 71, 0, 69, 67, 74, 76, 79, 81, 79, 0, 76, 74],
  [69, 76, 81, 76, 79, 0, 76, 74, 71, 74, 69, 71, 67, 69, 64, 67],
];
const FESTIVAL_CHORDS: Chord[] = [[38, 62, 69], [43, 67, 71], [38, 69, 74], [33, 64, 69]];

// Two-bar tutti, then a separate eight-bar credits phrase. The stinger never wraps.
const FANFARE: [step: number, length: number, ...notes: number[]][] = [
  [0, 2, 60, 64, 67], [3, 0.8, 64, 67, 72], [4, 1.6, 65, 69, 74],
  [6, 1.5, 67, 72, 76], [8, 4.6, 72, 76, 79], [14, 1.2, 67, 72, 76],
  [16, 2.6, 69, 72, 77], [19, 0.8, 71, 74, 79], [20, 1.6, 72, 77, 81],
  [22, 1.2, 71, 74, 79], [24, 6.4, 72, 76, 84],
];
const CREDITS: Chord[] = [
  [36, 52, 55, 59, 62], [33, 52, 55, 59, 60], [38, 53, 57, 60, 64], [43, 53, 57, 59, 64],
  [40, 55, 59, 62, 66], [33, 55, 59, 61, 64], [38, 53, 57, 60, 64], [43, 53, 57, 59, 62],
];
const CREDITS_HORNS: Line[] = [
  [[0, 76, 3.5], [6, 74, 1.4], [8, 72, 1.3], [11, 67, 0.8], [12, 69, 3]],
  [[2, 72, 1.5], [4, 71, 1.3], [6, 69, 4.5]],
  [[0, 77, 3.5], [6, 76, 1.4], [8, 74, 1.3], [11, 69, 0.8], [12, 72, 3]],
  [[2, 71, 1.5], [4, 69, 1.3], [6, 67, 4.5], [14, 74, 1.2]],
  [[0, 79, 3.5], [6, 78, 1.4], [8, 76, 1.3], [11, 71, 0.8], [12, 74, 3]],
  [[2, 73, 1.5], [4, 76, 1.3], [6, 81, 4.5]],
  [[0, 77, 2], [3, 76, 0.8], [4, 74, 2], [8, 72, 3.2], [12, 69, 2]],
  [[0, 71, 1.6], [3, 74, 1.6], [6, 79, 4.5], [12, 77, 1.2], [14, 74, 1.2]],
];

type Envelope = [attack: number, decay: number, sustain: number, release: number];
interface Voice {
  input: BiquadFilterNode;
  start: number;
  stop: number;
}

/** All partials of a note share one velocity envelope and resonant filter. */
class Band {
  private readonly ctx: AudioContext;
  private readonly noise: AudioBuffer;
  readonly output: GainNode;

  constructor(ctx: AudioContext, noise: AudioBuffer, bus: AudioNode) {
    this.ctx = ctx;
    this.noise = noise;
    this.output = ctx.createGain();
    this.output.gain.value = 0;
    this.output.gain.setTargetAtTime(1, ctx.currentTime, 0.014);
    this.output.connect(bus);
  }

  private voice(
    t: number, gate: number, peak: number, cutoff: number, q: number,
    [attack, decay, sustain, release]: Envelope, type: BiquadFilterType = 'lowpass'
  ): Voice {
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(cutoff, t);
    const amp = this.ctx.createGain();
    const end = t + gate;
    amp.gain.setValueAtTime(0, t);
    amp.gain.linearRampToValueAtTime(peak, t + attack);
    const decayEnd = Math.min(end, t + attack + decay);
    amp.gain.exponentialRampToValueAtTime(peak * sustain, decayEnd);
    if (decayEnd < end) amp.gain.setValueAtTime(peak * sustain, end);
    amp.gain.exponentialRampToValueAtTime(0.0001, end + release);
    filter.connect(amp);
    amp.connect(this.output);
    return { input: filter, start: t, stop: end + release + 0.005 };
  }

  private partial(
    voice: Voice, wave: OscillatorType, frequency: number, level = 1, cents = 0, ring = 0
  ): OscillatorNode {
    const osc = this.ctx.createOscillator();
    osc.type = wave;
    osc.frequency.setValueAtTime(frequency, voice.start);
    osc.detune.value = cents;
    if (level === 1 && !ring) {
      osc.connect(voice.input);
    } else {
      const mix = this.ctx.createGain();
      mix.gain.setValueAtTime(level, voice.start);
      if (ring) mix.gain.exponentialRampToValueAtTime(0.0001, voice.start + ring);
      osc.connect(mix);
      mix.connect(voice.input);
    }
    osc.start(voice.start);
    osc.stop(voice.stop);
    return osc;
  }

  private hiss(voice: Voice): void {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    source.connect(voice.input);
    source.start(voice.start, voice.start % this.noise.duration);
    source.stop(voice.stop);
  }

  private rhodes(t: number, chord: Chord, gate: number, v: number): void {
    for (let i = 1; i < chord.length; i++) {
      const f = hz(chord[i]);
      const note = this.voice(t + i * 0.003, gate, v * 0.11, 2200, 0.8, [0.009, 0.35, 0.44, 0.25]);
      this.partial(note, 'triangle', f, 0.54, -4);
      this.partial(note, 'sine', f, 0.46, 4);
      this.partial(note, 'sine', f * 3.01, 0.17, 0, 0.23);
    }
  }

  private bass(t: number, midi: number, gate: number, v: number): void {
    const f = hz(midi);
    const note = this.voice(t, gate, 0.31 * v, 1600, 3, [0.003, 0.064, 0.53, 0.055]);
    note.input.frequency.exponentialRampToValueAtTime(240, t + 0.07);
    const body = this.partial(note, 'triangle', f * 1.14, 0.78);
    const edge = this.partial(note, 'sawtooth', f * 1.14, 0.28);
    body.frequency.exponentialRampToValueAtTime(f, t + 0.021);
    edge.frequency.exponentialRampToValueAtTime(f, t + 0.021);
  }

  private brass(t: number, midi: number, gate: number, v: number): void {
    const f = hz(midi);
    const note = this.voice(t, gate, v * 0.21, 320, 3.5, [0.014, 0.075, 0.73, 0.085]);
    note.input.frequency.exponentialRampToValueAtTime(2800, t + 0.032);
    note.input.frequency.exponentialRampToValueAtTime(1400, t + 0.115);
    const left = this.partial(note, 'sawtooth', f, 0.52, -7);
    const right = this.partial(note, 'sawtooth', f, 0.48, 7);
    if (gate < 0.3) return;
    const vibrato = this.ctx.createOscillator();
    const depth = this.ctx.createGain();
    vibrato.frequency.value = 5.6;
    depth.gain.setValueAtTime(0, t + 0.1);
    depth.gain.linearRampToValueAtTime(11, t + 0.26);
    vibrato.connect(depth);
    depth.connect(left.detune);
    depth.connect(right.detune);
    vibrato.start(t + 0.1);
    vibrato.stop(note.stop);
  }

  private mallet(t: number, midi: number, v: number): void {
    const f = hz(midi);
    const note = this.voice(t, 0.114, v * 0.22, 4600, 1.1, [0.002, 0.112, 0.14, 0.11]);
    this.partial(note, 'sine', f);
    this.partial(note, 'sine', f * 4, 0.44, 0, 0.064);
  }

  private shamisen(t: number, midi: number, v: number): void {
    const f = hz(midi);
    const note = this.voice(t, 0.092, v * 0.62, 2400, 2.6, [0.002, 0.09, 0.18, 0.084], 'bandpass');
    note.input.frequency.exponentialRampToValueAtTime(1200, t + 0.083);
    this.partial(note, 'sawtooth', f, 0.76);
    this.partial(note, 'triangle', f, 0.48, -5);
    this.hiss(this.voice(t, 0.019, v * 0.14, 1900, 2, [0.001, 0.018, 0.07, 0.016], 'bandpass'));
  }

  private don(t: number, v: number, taiko = false): void {
    const gate = taiko ? 0.225 : 0.125;
    const drum = this.voice(t, gate, 0.48 * v, 820, 1, [0.002, gate, 0.1, 0.13]);
    this.partial(drum, 'sine', 145).frequency.exponentialRampToValueAtTime(48, t + 0.085);
    this.partial(drum, 'sine', 226, taiko ? 0.6 : 0.29, 0, 0.15)
      .frequency.exponentialRampToValueAtTime(118, t + 0.052);
  }

  private rim(t: number, v: number): void {
    const wood = this.voice(t, 0.042, v * 0.27, 1650, 2, [0.001, 0.041, 0.08, 0.034], 'bandpass');
    this.partial(wood, 'sine', 930);
    this.partial(wood, 'triangle', 1630, 0.58);
    this.hiss(this.voice(t, 0.021, v * 0.2, 2800, 2.2, [0.001, 0.02, 0.1, 0.018], 'bandpass'));
  }

  private hat(t: number, v: number, open = false): void {
    const gate = open ? 0.143 : 0.053;
    this.hiss(this.voice(t, gate, v * 0.21, 6900, 1.45, [0.002, gate, 0.12, 0.05], 'bandpass'));
  }

  private snare(t: number, v: number): void {
    this.hiss(this.voice(t, 0.105, 0.28 * v, 3350, 0.85, [0.002, 0.103, 0.15, 0.082], 'bandpass'));
    const drum = this.voice(t, 0.08, 0.18 * v, 950, 1, [0.002, 0.078, 0.09, 0.048]);
    this.partial(drum, 'sine', 228).frequency.exponentialRampToValueAtTime(164, t + 0.056);
  }

  private melody(t: number, s: number, step: number, line: Line, level: number): void {
    for (const [at, midi, length, v = 1] of line) {
      if (step === at) this.brass(t, midi, length * s, v * level);
    }
  }

  private stab(t: number, chord: Chord, gate: number, v: number): void {
    for (let i = 1; i < chord.length; i++) this.brass(t, chord[i], gate, v);
  }

  private jazz(t: number, s: number, bar: number, i: number, credits: boolean): void {
    const b = bar % (credits ? 8 : 4);
    const chord = credits ? CREDITS[b] : STANDBY[b === 3 && i >= 8 ? 4 : b];
    const root = chord[0];
    const lead = credits ? CREDITS_HORNS[b] : STANDBY_HORNS[bar % 8 === 7 ? 4 : b];
    this.melody(t, s, i, lead, credits ? 0.82 : 0.78);

    if (i === 0 || i === 6 || i === 11 || (b === 3 && i === 8)) {
      this.rhodes(t, chord, s * (i === 0 ? 4.3 : i === 11 ? 2.8 : 1.3), i === 0 ? 1 : 0.78);
    }
    if (i === 0 || i === 8) this.bass(t, root, s * 2.1, 1);
    if (i === 3 || i === 10) this.bass(t, root + 12, s * 0.77, 0.7);
    if (i === 6 || i === 12) this.bass(t, root + 7, s * 1.35, 0.84);
    if (i === 14) {
      const next = credits ? CREDITS[(b + 1) % 8] : STANDBY[(b + 1) % 4];
      this.bass(t, next[0] + (b % 2 ? -1 : 1), s * 1.3, 0.72);
    }
    if (i === 0 || i === 6 || i === 10) this.don(t, i === 0 ? 0.81 : 0.58);
    if (i % 2 === 0) this.hat(t, i % 4 === 0 ? 0.46 : 0.73, i === 14 && b % 2 === 1);
    if (i === 4 || i === 12) {
      this.rim(t, credits ? 0.46 : 0.95);
      this.snare(t, credits ? 0.72 : 0.36);
    }
    if (credits && b % 2 && i >= 12 && i % 2 === 0) this.mallet(t, chord[i === 12 ? 2 : 4] + 12, 0.57);
    if (i === 15 && b % 4 === 3) this.snare(t, 0.43);
  }

  private march(t: number, s: number, bar: number, i: number, energy: number): void {
    const b = bar % MARCH.length;
    const chord = MARCH[b];
    const midi = MALLETS[b][i];
    if (midi) this.mallet(t, midi, i % 4 === 0 ? 1 : i % 2 ? 0.64 : 0.85);
    if (i % 4 === 0) {
      this.bass(t, chord[0] + (i % 8 ? 7 : 0), s * (2 - energy * 0.85), 0.92 + 0.16 * energy);
      if (i % 8 === 0) this.don(t, 0.71);
      else {
        this.stab(t, chord, s * (i === 4 ? 1.22 : 0.85), i === 4 ? 0.55 : 0.65);
        this.snare(t, 0.62);
      }
    }
    if (i % 8 === 6) this.bass(t, chord[0] + 12, s * 0.72, 0.52 + 0.3 * energy);
    if (i % 2 === 0) this.hat(t, i % 4 ? 0.8 : 0.5);
    else if (energy > 0.02) {
      this.hat(t, energy * 0.85);
      if (i % 4 === 3) this.rim(t, energy * 0.74);
    }
  }

  private birthday(t: number, s: number, bar: number, i: number, energy: number): void {
    const b = bar % BIRTHDAY.length;
    const chord = BIRTHDAY[b];
    const line = PARTY_HORNS[b];
    this.melody(t, s, i, line, 0.74);
    if (i === 0 || i === 10) {
      const root = chord[0] + (i ? 7 : 0);
      this.bass(t, root, (i ? 1.25 : 2.8) * s, i ? 0.67 : 1);
      this.brass(t, root + 12, (i ? 0.78 : 1.85) * s, i ? 0.35 : 0.52);
    }
    if (i === 0) this.don(t, 0.73);
    if (i === 4 || i === 8) {
      this.rhodes(t, chord, 1.65 * s, i === 4 ? 0.92 : 0.68);
      this.rim(t, i === 4 ? 0.64 : 0.42);
    }
    if (i === 8) this.mallet(t, line[line.length - 1][1] + 12, 0.76);
    if (i === 10 || (i === 11 && b % 2)) this.mallet(t, chord[i === 10 ? 3 : 2] + 12, 0.68);
    if (i % 2 === 0) this.hat(t, i % 4 ? 0.64 : 0.36);
    if (energy > 0.02) {
      this.snare(t, energy * (i % 4 === 0 ? 0.73 : 0.32 + i * 0.02));
      if (i % 2) this.snare(t + s / 2, energy * 0.29);
    }
  }

  private festival(t: number, s: number, bar: number, i: number): void {
    const b = bar % FESTIVAL.length;
    const chord = FESTIVAL_CHORDS[b];
    const midi = FESTIVAL[b][i];
    if (midi) this.shamisen(t, midi, i % 4 === 0 ? 1.15 : i % 2 ? 0.73 : 0.97);
    const beat = i % 4;
    if (beat !== 1) {
      this.bass(t, chord[0] + (beat === 2 ? 7 : beat === 3 ? 12 : 0), s * (beat ? 0.68 : 1.45), beat ? 0.67 : 1);
    }
    // DON DON KA KA, then break the cadence with a short pickup into the next downbeat.
    const drum = i % 8;
    if (drum === 0 || drum === 2) this.don(t, drum ? 0.77 : 1.15, true);
    if (drum === 4 || drum === 6 || (i === 15 && b % 2)) this.rim(t, drum === 4 ? 1.3 : 1.06);
    if (beat === 2) this.hat(t, 0.68, i === 14);
    if (i === 5 || i === 13 || (b % 2 && i === 8)) this.stab(t, chord, s * (i === 8 ? 2.3 : 0.89), 0.78);
    if (b === 3 && i >= 12) this.snare(t, 0.42 + (i - 12) * 0.13);
  }

  private stinger(t: number, s: number, step: number): void {
    for (const [at, length, ...notes] of FANFARE) {
      if (step !== at) continue;
      for (const midi of notes) this.brass(t, midi, length * s, 0.78);
      this.bass(t, notes[0] - (step < 8 ? 24 : 36), Math.min(length, 3) * s, 1);
      this.don(t, step % 8 ? 0.56 : 1, true);
    }
    if (step === 16) {
      const swell = this.voice(t, 8 * s + 0.12, 0.38, 2700, 0.75, [8 * s, 0.12, 0.62, 0.86], 'bandpass');
      swell.input.frequency.exponentialRampToValueAtTime(7400, t + 8 * s);
      this.hiss(swell);
    }
    if (step >= 24) this.snare(t, 0.29 + (step - 24) * 0.075);
    if (step === 12 || step === 4) this.snare(t, 0.82);
  }

  // t is the absolute downbeat time of this step, s is the length of a straight sixteenth.
  play(track: BgmTrack, step: number, t: number, s: number, energy: number): void {
    const bar = Math.floor(step / SIXTEENTHS_PER_BAR);
    const i = step % SIXTEENTHS_PER_BAR;
    switch (track) {
      case 'lobby': return this.jazz(t, s, bar, i, false);
      case 'act1': return this.march(t, s, bar, i, energy);
      case 'act2': return this.birthday(t, s, Math.floor(step / 12), step % 12, energy);
      case 'act3': return this.festival(t, s, bar, i);
      case 'result':
        if (step < STINGER_STEPS) return this.stinger(t, s, step);
        return this.jazz(t, s, bar - 2, i, true);
    }
  }
}

interface MusicBus {
  ctx: AudioContext;
  noise: AudioBuffer;
  input: BiquadFilterNode;
  bgmMasterGain: GainNode;
}

/** The desired score can be set before the first gesture creates the shared context. */
export class BgmPlayer {
  private bus: MusicBus | null = null;
  private band: Band | null = null;
  private timer: number | null = null;
  private track: BgmTrack | null = null;
  private muted = false;
  private tension = 0;
  private energy = 0;
  private step = 0;
  private nextNoteTime = 0;

  get currentTrack(): BgmTrack | null {
    return this.track;
  }

  connect(ctx: AudioContext, noise: AudioBuffer): void {
    if (this.bus) return;
    try {
      const input = ctx.createBiquadFilter();
      input.type = 'lowpass';
      input.frequency.value = 7500;
      input.Q.value = -1;
      const bgmMasterGain = ctx.createGain();
      bgmMasterGain.gain.value = 0;
      try {
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -10;
        compressor.knee.value = 10;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.004;
        compressor.release.value = 0.15;
        input.connect(compressor);
        compressor.connect(bgmMasterGain);
      } catch {
        input.connect(bgmMasterGain);
      }
      bgmMasterGain.connect(ctx.destination);
      this.bus = { ctx, noise, input, bgmMasterGain };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.refresh);
      ctx.addEventListener?.('statechange', this.refresh);
      this.refresh();
    } catch {
      // Missing or restricted Web Audio must never interrupt the show.
    }
  }

  setTrack(track: BgmTrack | null): void {
    if (this.track === track) return;
    this.stop(true);
    this.track = track;
    this.step = 0;
    this.energy = 0;
    if (track) this.refresh();
  }

  setTension(tension: number): void {
    this.tension = unit(tension);
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    this.refresh();
  }

  duck(durationMs = 450, floorRatio = 0.28): void {
    if (!this.bus || !this.band || this.muted || !Number.isFinite(durationMs) || durationMs <= 0) return;
    try {
      const now = this.bus.ctx.currentTime;
      const gain = this.bus.bgmMasterGain.gain;
      // Keep both ramps on the audio clock. A newer hit replaces the pending recovery.
      gain.cancelScheduledValues(now);
      gain.setTargetAtTime(MASTER_LEVEL * unit(floorRatio), now, 0.012);
      gain.setTargetAtTime(MASTER_LEVEL, now + durationMs / 1000, 0.085);
    } catch {
      // The context may have closed during a cut.
    }
  }

  private readonly refresh = (): void => {
    if (!this.bus || typeof window === 'undefined') return;
    const { ctx, input, noise, bgmMasterGain } = this.bus;
    try {
      const hidden = typeof document !== 'undefined' && document.hidden;
      if (this.muted || hidden || ctx.state !== 'running') {
        this.stop(false);
        bgmMasterGain.gain.cancelScheduledValues(ctx.currentTime);
        bgmMasterGain.gain.setValueAtTime(0, ctx.currentTime);
        return;
      }
      if (!this.track || this.timer !== null) return;
      this.band = new Band(ctx, noise, input);
      bgmMasterGain.gain.cancelScheduledValues(ctx.currentTime);
      bgmMasterGain.gain.setTargetAtTime(MASTER_LEVEL, ctx.currentTime, 0.012);
      // Keep the score position through a pause, discarding the old wall-clock deadline.
      this.nextNoteTime = ctx.currentTime + 0.02;
      this.timer = window.setInterval(this.schedule, 25);
      this.schedule();
    } catch {
      this.stop(false);
    }
  };

  private readonly schedule = (): void => {
    if (!this.bus || !this.band || !this.track) return;
    try {
      const now = this.bus.ctx.currentTime;
      // A long render/GC stall must never queue a backlog of overdue notes.
      if (this.nextNoteTime < now) this.nextNoteTime = now + 0.012;
      while (this.nextNoteTime < now + LOOKAHEAD) {
        // Ease over several sixteenths. Danger adds 6.75–9% to the march tempo.
        const target = this.tension > 0.55 ? 0.75 + (this.tension - 0.55) * (0.25 / 0.45) : 0;
        this.energy += (target - this.energy) * 0.55;
        const tempo = BPM[this.track] * (this.track === 'act1' ? 1 + this.energy * 0.09 : 1);
        const s = 15 / tempo;
        const credits = this.track === 'result' && this.step >= STINGER_STEPS;
        const swing = this.track === 'lobby' ? 0.13 : credits ? 0.09 : 0;
        this.band.play(this.track, this.step, this.nextNoteTime, s, this.energy);
        this.nextNoteTime += s * (this.step % 4 < 2 ? 1 + swing : 1 - swing);
        this.step++;
      }
    } catch {
      this.stop(false);
    }
  };

  private stop(fade: boolean): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    const band = this.band;
    this.band = null;
    if (!band || !this.bus) return;
    try {
      // Sources all have finite stop times. Fade their shared output, including lookahead notes.
      if (fade) band.output.gain.setTargetAtTime(0, this.bus.ctx.currentTime, 0.018);
      else band.output.disconnect();
    } catch {
      // Already disconnected.
    }
  }

  destroy(): void {
    this.stop(false);
    this.track = null;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.refresh);
    try {
      this.bus?.ctx.removeEventListener?.('statechange', this.refresh);
      this.bus?.bgmMasterGain.disconnect();
    } catch {
      // Context teardown can race the page unload.
    }
    this.bus = null;
  }
}
