import type { SfxEvent, SfxType } from './types';
import { BgmPlayer, type BgmTrack } from './bgm';

// The multiplayer protocol calls these cues "static" and "squish".
type LocalSfx = SfxEvent | { type: 'switch' | 'fail'; intensity?: number };

/**
 * Zero-asset Web Audio procedural synthesizer tailored for 90s late-night Japanese TV variety shows
 * and rubber-hose slapstick animation. Unlocks cleanly on first user gesture and stays silent in
 * `?iuiu_preview=1` mode or when muted.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly bgm = new BgmPlayer();
  private muted: boolean;
  private isPreview: boolean;
  private lastPlayedAt = new Map<SfxType, number>();
  private readonly unlockHandler = () => this.unlock();

  constructor(options?: { muted?: boolean; isPreview?: boolean }) {
    this.isPreview = Boolean(options?.isPreview);
    this.muted = Boolean(options?.muted);
    this.bgm.setMuted(this.isMuted());
    if (!this.isPreview) this.listenForGestures(true);
  }

  private listenForGestures(enabled: boolean): void {
    if (typeof window === 'undefined') return;
    for (const event of ['pointerdown', 'touchend', 'click', 'keydown']) {
      if (enabled) window.addEventListener(event, this.unlockHandler, { passive: true, capture: true });
      else window.removeEventListener(event, this.unlockHandler, true);
    }
  }

  public isMuted(): boolean {
    return this.isPreview || this.muted;
  }

  public setPreviewMode(preview: boolean): void {
    if (this.isPreview === preview) return;
    this.isPreview = preview;
    this.listenForGestures(!preview);
    this.setMuted(this.muted);
    if (preview) {
      this.setBgmTrack(null);
      this.setBgmTension(0);
    }
  }

  public setBgmTrack(track: BgmTrack | null): void {
    this.bgm.setTrack(this.isPreview ? null : track);
  }

  public setBgmTension(tension: number): void {
    this.bgm.setTension(this.isPreview ? 0 : tension);
  }

  public duckBgm(durationMs?: number, floorRatio?: number): void {
    if (!this.isMuted()) this.bgm.duck(durationMs, floorRatio);
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.bgm.setMuted(this.isMuted());
    if (this.masterGain && this.ctx) {
      try {
        const now = this.ctx.currentTime;
        const gain = this.masterGain.gain;
        gain.cancelScheduledValues(now);
        if (this.isMuted()) gain.setValueAtTime(0, now);
        else gain.setTargetAtTime(0.36, now, 0.015);
      } catch {
        // Ignore audio state errors
      }
    }
  }

  public unlock(): void {
    if (this.isPreview) return;
    try {
      const ctx = this.ensureContext();
      if (!ctx || ctx.state === 'closed') return;
      if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
      if (this.noiseBuffer) this.bgm.connect(ctx, this.noiseBuffer);
    } catch {
      // Ignore browser autoplay restrictions
    }
  }

  public destroy(): void {
    this.listenForGestures(false);
    this.bgm.destroy();
    if (this.ctx) {
      try {
        void this.ctx.close().catch(() => undefined);
      } catch {
        // Closing a context can also fail synchronously on teardown.
      }
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuffer = null;
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.isPreview) return null;
    if (this.ctx) return this.ctx;
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      const ctx = new AudioCtor();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.36;
      try {
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -14;
        compressor.knee.value = 18;
        compressor.ratio.value = 8;
        compressor.attack.value = 0.004;
        compressor.release.value = 0.12;
        master.connect(compressor);
        compressor.connect(ctx.destination);
      } catch {
        master.connect(ctx.destination);
      }

      this.ctx = ctx;
      this.masterGain = master;
      this.noiseBuffer = this.buildNoiseBuffer(ctx);
      return ctx;
    } catch {
      return null;
    }
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private minGapMs(type: SfxType): number {
    switch (type) {
      case 'button':
      case 'puff':
      case 'deflate':
      case 'tilt':
        return 45;
      case 'blow':
      case 'creak':
        return 80;
      case 'chat':
        return 70;
      case 'warn':
        return 140;
      default:
        return 90;
    }
  }

  public play(event: LocalSfx): void {
    if (this.isMuted()) return;
    const type = event.type === 'switch' ? 'static' : event.type === 'fail' ? 'squish' : event.type;
    // Keep the network fanfare cue for other clients, but only play one wrap here.
    if (type === 'fanfare' && this.bgm.currentTrack === 'result') return;
    const nowMs = performance.now();
    const prev = this.lastPlayedAt.get(type) ?? -Infinity;
    if (nowMs - prev < this.minGapMs(type)) return;
    this.lastPlayedAt.set(type, nowMs);

    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    try {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      const intensity = Math.max(0.25, Math.min(1.5, event.intensity ?? 1));
      const t = ctx.currentTime + 0.004;
      switch (type) {
        case 'button':
          this.sfxButton(ctx, t, intensity);
          break;
        case 'puff':
          this.sfxPuff(ctx, t, intensity);
          break;
        case 'deflate':
          this.sfxDeflate(ctx, t, intensity);
          break;
        case 'creak':
          this.sfxCreak(ctx, t, intensity);
          break;
        case 'warn':
          this.sfxWarn(ctx, t, intensity);
          break;
        case 'shutter':
          this.sfxShutter(ctx, t, intensity);
          break;
        case 'squish':
          this.duckBgm();
          this.sfxSquish(ctx, t, intensity);
          break;
        case 'perfect':
          this.duckBgm(320, 0.5);
          this.sfxPerfect(ctx, t, intensity);
          break;
        case 'blow':
          this.sfxBlow(ctx, t, intensity);
          break;
        case 'wig':
          this.duckBgm(480, 0.37);
          this.sfxWig(ctx, t, intensity);
          break;
        case 'tilt':
          this.sfxTilt(ctx, t, intensity);
          break;
        case 'eject':
          this.duckBgm();
          this.sfxEject(ctx, t, intensity);
          break;
        case 'go':
          // Short rising studio ident, with a bright attack on the zoom.
          this.playTone(ctx, 'triangle', 587, 587, t, 0.12, 0.22 * intensity);
          this.playTone(ctx, 'triangle', 880, 880, t + 0.075, 0.22, 0.24 * intensity);
          this.playTone(ctx, 'sine', 1760, 1760, t + 0.075, 0.14, 0.08 * intensity);
          break;
        case 'static':
          this.duckBgm(250, 0.4);
          this.sfxStatic(ctx, t, intensity);
          break;
        case 'fanfare':
          this.sfxFanfare(ctx, t, intensity);
          break;
        case 'chat':
          this.sfxChat(ctx, t, intensity);
          break;
      }
    } catch {
      // Never let audio throw into game loop
    }
  }

  private playTone(
    ctx: AudioContext,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    startTime: number,
    duration: number,
    peakGain: number
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), startTime);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(this.masterGain!);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private playNoise(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    peakGain: number,
    filterType: BiquadFilterType,
    startFreq: number,
    endFreq: number,
    q = 1.4
  ): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(60, startFreq), startTime);
    if (endFreq !== startFreq) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(60, endFreq), startTime + duration);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.01, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain!);
    src.start(startTime);
    src.stop(startTime + duration + 0.02);
  }

  private sfxButton(ctx: AudioContext, t: number, intensity: number): void {
    // Chunky arcade microswitch click + housing thock
    this.playNoise(ctx, t, 0.028, 0.28 * intensity, 'bandpass', 2400, 1400, 2.2);
    this.playTone(ctx, 'triangle', 210, 88, t, 0.05, 0.34 * intensity);
  }

  private sfxPuff(ctx: AudioContext, t: number, intensity: number): void {
    // Elastic balloon puff pitch-up
    const base = 170 + intensity * 40;
    this.playTone(ctx, 'sine', base, base * 2.45, t, 0.14, 0.32 * intensity);
    this.playTone(ctx, 'triangle', base * 1.5, base * 3.1, t + 0.015, 0.11, 0.14 * intensity);
    this.playNoise(ctx, t, 0.09, 0.12 * intensity, 'bandpass', 900, 1900, 2.0);
  }

  private sfxDeflate(ctx: AudioContext, t: number, intensity: number): void {
    // Comic hiss & rubber shrink
    this.playTone(ctx, 'sine', 490, 155, t, 0.15, 0.24 * intensity);
    this.playNoise(ctx, t, 0.16, 0.22 * intensity, 'highpass', 1800, 700, 1.2);
  }

  private sfxCreak(ctx: AudioContext, t: number, intensity: number): void {
    // Strained rubber-on-glass squeak
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(240 + intensity * 80, t);
    osc.frequency.linearRampToValueAtTime(340 + intensity * 120, t + 0.16);

    lfo.frequency.value = 34;
    lfoGain.gain.value = 28;
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 820;
    filter.Q.value = 4.5;

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.22 * intensity, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain!);
    osc.start(t);
    lfo.start(t);
    osc.stop(t + 0.2);
    lfo.stop(t + 0.2);
  }

  private sfxWarn(ctx: AudioContext, t: number, intensity: number): void {
    // Japanese TV countdown / rescue alarm pip
    this.playTone(ctx, 'square', 920, 920, t, 0.055, 0.16 * intensity);
    this.playTone(ctx, 'square', 680, 680, t + 0.075, 0.07, 0.15 * intensity);
  }

  private sfxShutter(ctx: AudioContext, t: number, intensity: number): void {
    // Crisp vintage SLR double-curtain shutter snap
    this.playNoise(ctx, t, 0.032, 0.48 * intensity, 'highpass', 2200, 4800, 1.0);
    this.playTone(ctx, 'triangle', 1400, 320, t, 0.028, 0.24 * intensity);
    this.playNoise(ctx, t + 0.055, 0.04, 0.42 * intensity, 'bandpass', 3000, 1600, 1.5);
  }

  private sfxSquish(ctx: AudioContext, t: number, intensity: number): void {
    // Giant wet rubber glass splat + classic sad variety-show trombone drop
    this.playTone(ctx, 'sine', 380, 82, t, 0.18, 0.45 * intensity);
    this.playNoise(ctx, t, 0.16, 0.34 * intensity, 'bandpass', 650, 220, 3.2);
    // Sad brass "bwaa-bwaaa"
    this.playTone(ctx, 'sawtooth', 311, 293, t + 0.12, 0.14, 0.2 * intensity);
    this.playTone(ctx, 'sawtooth', 277, 185, t + 0.27, 0.28, 0.24 * intensity);
  }

  private sfxPerfect(ctx: AudioContext, t: number, intensity: number): void {
    // Bright pentatonic game-show sparkle chime (C5-E5-G5-A5-C6)
    const notes = [523.25, 659.25, 783.99, 880.0, 1046.5];
    notes.forEach((freq, i) => {
      const start = t + i * 0.055;
      this.playTone(ctx, 'triangle', freq, freq * 1.005, start, 0.24, 0.25 * intensity);
      this.playTone(ctx, 'sine', freq * 2, freq * 2, start, 0.18, 0.1 * intensity);
    });
  }

  private sfxBlow(ctx: AudioContext, t: number, intensity: number): void {
    // Wind gust whoosh scaled by lung power
    const peak = Math.min(0.42, 0.16 + intensity * 0.18);
    this.playNoise(ctx, t, 0.22, peak, 'bandpass', 420 + intensity * 220, 1250 + intensity * 350, 1.8);
    this.playTone(ctx, 'sine', 220 + intensity * 70, 140, t, 0.16, 0.08 * intensity);
  }

  private sfxWig(ctx: AudioContext, t: number, intensity: number): void {
    // Iconic rubber-hose slide-whistle toupee launch + pop!
    this.playTone(ctx, 'triangle', 180, 520, t, 0.05, 0.36 * intensity);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, t + 0.03);
    osc.frequency.exponentialRampToValueAtTime(1950, t + 0.24);
    osc.frequency.exponentialRampToValueAtTime(1280, t + 0.34);
    osc.frequency.exponentialRampToValueAtTime(2650, t + 0.52);

    gain.gain.setValueAtTime(0.0001, t + 0.03);
    gain.gain.linearRampToValueAtTime(0.32 * intensity, t + 0.07);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);

    osc.connect(gain);
    gain.connect(this.masterGain!);
    osc.start(t + 0.03);
    osc.stop(t + 0.58);
  }

  private sfxTilt(ctx: AudioContext, t: number, intensity: number): void {
    // Wooden palanquin pole clack & comic rattle
    this.playTone(ctx, 'triangle', 340 + intensity * 90, 190, t, 0.065, 0.26 * intensity);
    this.playNoise(ctx, t, 0.04, 0.16 * intensity, 'bandpass', 1100, 650, 2.5);
  }

  private sfxEject(ctx: AudioContext, t: number, intensity: number): void {
    // Springy cartoon boing + soaring emperor whistle + hollow bonk!
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(175, t);
    osc.frequency.exponentialRampToValueAtTime(760, t + 0.26);

    lfo.frequency.value = 26;
    lfoGain.gain.value = 55;
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.35 * intensity, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);

    osc.connect(gain);
    gain.connect(this.masterGain!);
    osc.start(t);
    lfo.start(t);
    osc.stop(t + 0.32);
    lfo.stop(t + 0.32);

    // Flying whistle + comic hollow bonk
    this.playTone(ctx, 'sine', 780, 1850, t + 0.12, 0.22, 0.2 * intensity);
    this.playTone(ctx, 'sine', 520, 140, t + 0.34, 0.12, 0.38 * intensity);
  }

  private sfxStatic(ctx: AudioContext, t: number, intensity: number): void {
    // Crisp 90s CRT channel-flip white noise burst + TV hum chirp
    this.playNoise(ctx, t, 0.26, 0.34 * intensity, 'bandpass', 2600, 1200, 0.8);
    this.playTone(ctx, 'sawtooth', 120, 62, t, 0.22, 0.14 * intensity);
    this.playTone(ctx, 'square', 1480, 740, t + 0.02, 0.05, 0.1 * intensity);
  }

  private sfxFanfare(ctx: AudioContext, t: number, intensity: number): void {
    // Late-night TV finale brass hit + chime
    const chord = [261.63, 329.63, 392.0, 523.25];
    chord.forEach((f) => {
      this.playTone(ctx, 'sawtooth', f, f, t, 0.14, 0.11 * intensity);
      this.playTone(ctx, 'sawtooth', f * 1.25, f * 1.25, t + 0.17, 0.14, 0.11 * intensity);
      this.playTone(ctx, 'triangle', f * 1.5, f * 1.5, t + 0.34, 0.42, 0.14 * intensity);
    });
    this.playTone(ctx, 'sine', 1046.5, 1046.5, t + 0.36, 0.45, 0.18 * intensity);
  }

  private sfxChat(ctx: AudioContext, t: number, intensity: number): void {
    // Snappy comic pop for danmaku telop
    this.playTone(ctx, 'sine', 600, 980, t, 0.075, 0.2 * intensity);
  }
}
