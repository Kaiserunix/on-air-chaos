import type { ActId, ChatDanmaku } from '../engine/types';

export interface CrtGlassOptions {
  isMini?: boolean;
  danger?: boolean;
  rescueOnly?: boolean;
  timeSec: number;
}

interface DanmakuTrack {
  id: string;
  createdAt: number;
  lane: number;
  startMs: number;
  durationMs: number;
  seedOffset: number;
}

const FONT_STACK =
  '"Hiragino Kaku Gothic ProN", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, -apple-system, sans-serif';

export class CrtOverlayRenderer {
  private scanlineCanvas: HTMLCanvasElement | null = null;
  private grainCanvas: HTMLCanvasElement | null = null;
  private snowCanvas: HTMLCanvasElement | null = null;
  private readonly glassCache = new Map<string, HTMLCanvasElement>();
  private danmakuTracks = new Map<string, DanmakuTrack>();
  private nextLane = 0;

  constructor() {
    this.initTextures();
  }

  private initTextures(): void {
    if (typeof document === 'undefined') return;

    // 1. Subtle 4px repeating scanline tile (clean, never muddy)
    const scan = document.createElement('canvas');
    scan.width = 4;
    scan.height = 4;
    const sctx = scan.getContext('2d');
    if (sctx) {
      sctx.clearRect(0, 0, 4, 4);
      sctx.fillStyle = 'rgba(12, 8, 6, 0.24)';
      sctx.fillRect(0, 0, 4, 1);
      sctx.fillStyle = 'rgba(255, 246, 232, 0.045)';
      sctx.fillRect(0, 2, 4, 1);
    }
    this.scanlineCanvas = scan;

    // 2. Tiny subtle phosphor print grain tile (64x64)
    const grain = document.createElement('canvas');
    grain.width = 64;
    grain.height = 64;
    const gctx = grain.getContext('2d');
    if (gctx) {
      let seed = 94127;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let y = 0; y < 64; y += 2) {
        for (let x = 0; x < 64; x += 2) {
          const v = rand();
          if (v > 0.68) {
            gctx.fillStyle = 'rgba(255, 244, 218, 0.08)';
            gctx.fillRect(x, y, 2, 2);
          } else if (v < 0.28) {
            gctx.fillStyle = 'rgba(16, 10, 8, 0.1)';
            gctx.fillRect(x, y, 2, 2);
          }
        }
      }
    }
    this.grainCanvas = grain;

    // 3. Channel-switch TV static snow tile (128x64 monochrome + warm VHS streaks)
    const snow = document.createElement('canvas');
    snow.width = 128;
    snow.height = 64;
    const nctx = snow.getContext('2d');
    if (nctx) {
      let seed = 19940812;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let y = 0; y < 64; y += 2) {
        for (let x = 0; x < 128; x += 4) {
          const luma = Math.floor(40 + rand() * 210);
          nctx.fillStyle = `rgb(${luma}, ${luma}, ${Math.min(255, luma + 8)})`;
          nctx.fillRect(x, y, 4, 2);
        }
      }
    }
    this.snowCanvas = snow;
  }

  public drawCrtGlass(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    opts: CrtGlassOptions
  ): void {
    if (w <= 0 || h <= 0) return;
    const isMini = Boolean(opts.isMini);
    const key = `${w}x${h}:${isMini}`;
    let glass = this.glassCache.get(key);
    // Match the destination backing store even when only the display DPR changed.
    if (!glass || glass.width !== ctx.canvas.width || glass.height !== ctx.canvas.height) {
      glass = document.createElement('canvas');
      glass.width = ctx.canvas.width;
      glass.height = ctx.canvas.height;
      const layer = glass.getContext('2d');
      if (!layer) return;
      layer.scale(glass.width / w, glass.height / h);
      this.bakeGlass(layer, w, h, isMini);
      this.glassCache.set(key, glass);
      // The two tubes, main monitor and result photos share this renderer.
      if (this.glassCache.size > 4) this.glassCache.delete(this.glassCache.keys().next().value!);
    }
    ctx.drawImage(glass, 0, 0, w, h);

    if (isMini || !(opts.danger || opts.rescueOnly)) return;
    const pulse = 0.5 + 0.5 * Math.sin(opts.timeSec * (opts.rescueOnly ? 18 : 13));
    const band = Math.min(12, w * 0.025, h * 0.025);
    ctx.save();
    ctx.strokeStyle = opts.rescueOnly ? '#ffc424' : '#ed1738';
    ctx.globalAlpha = 0.07 + pulse * 0.1;
    ctx.lineWidth = band;
    ctx.strokeRect(band / 2, band / 2, w - band, h - band);
    ctx.globalAlpha = 0.14 + pulse * 0.2;
    ctx.lineWidth = band / 3;
    ctx.strokeRect(band / 4, band / 4, w - band / 2, h - band / 2);
    ctx.restore();
  }

  private bakeGlass(ctx: CanvasRenderingContext2D, w: number, h: number, isMini: boolean): void {
    const pattern = this.scanlineCanvas && ctx.createPattern(this.scanlineCanvas, 'repeat');
    if (pattern) {
      ctx.globalAlpha = isMini ? 0.32 : 0.42;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w, h);
    }

    // A static phosphor texture on the main tube.
    if (!isMini && this.grainCanvas) {
      const grain = ctx.createPattern(this.grainCanvas, 'repeat');
      if (grain) {
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = grain;
        ctx.fillRect(0, 0, w, h);
      }
    }

    // Subtle CRT edge chromatic fringe (cyan left, warm magenta right)
    ctx.globalAlpha = isMini ? 0.28 : 0.36;
    const edgeW = Math.max(6, Math.min(18, w * 0.02));
    const leftGrad = ctx.createLinearGradient(0, 0, edgeW, 0);
    leftGrad.addColorStop(0, 'rgba(38, 245, 220, 0.42)');
    leftGrad.addColorStop(1, 'rgba(38, 245, 220, 0)');
    ctx.fillStyle = leftGrad;
    ctx.fillRect(0, 0, edgeW, h);

    const rightGrad = ctx.createLinearGradient(w - edgeW, 0, w, 0);
    rightGrad.addColorStop(0, 'rgba(255, 58, 128, 0)');
    rightGrad.addColorStop(1, 'rgba(255, 58, 128, 0.42)');
    ctx.fillStyle = rightGrad;
    ctx.fillRect(w - edgeW, 0, edgeW, h);

    // Curved tube corner vignette (clear center, warm deep bezel corners)
    ctx.globalAlpha = 1;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const outerR = Math.hypot(cx, cy);
    const vig = ctx.createRadialGradient(cx, cy, outerR * 0.54, cx, cy, outerR * 1.03);
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(0.76, 'rgba(18, 10, 6, 0.08)');
    vig.addColorStop(1, isMini ? 'rgba(12, 8, 6, 0.42)' : 'rgba(12, 8, 6, 0.34)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    // Curved glass top-left specular reflection highlight
    const sheen = ctx.createLinearGradient(0, 0, w * 0.52, h * 0.44);
    sheen.addColorStop(0, 'rgba(255, 252, 240, 0.11)');
    sheen.addColorStop(0.28, 'rgba(255, 252, 240, 0.03)');
    sheen.addColorStop(0.55, 'rgba(255, 252, 240, 0)');
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(w * 0.72, 0);
    ctx.quadraticCurveTo(w * 0.28, h * 0.16, 0, h * 0.54);
    ctx.closePath();
    ctx.fill();

    // Thin curved rim highlight along very top
    ctx.strokeStyle = 'rgba(255, 250, 238, 0.14)';
    ctx.lineWidth = isMini ? 1.2 : 2;
    ctx.beginPath();
    ctx.moveTo(w * 0.06, 2);
    ctx.quadraticCurveTo(w * 0.5, 0, w * 0.94, 2);
    ctx.stroke();
  }

  /** A single tracking tear at the cut. The following rule card owns the text. */
  public drawSwitchStatic(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    progress: number
  ): void {
    if (progress <= 0 || progress >= 1) return;
    const p = progress;
    const envelope = Math.sin(p * Math.PI);
    ctx.save();

    // 1. Horizontal snow static bands
    if (this.snowCanvas) {
      ctx.globalAlpha = envelope * 0.68;
      const ox = -Math.floor((p * 791) % 128);
      const oy = -Math.floor((p * 373) % 64);
      for (let y = oy; y < h; y += 64) {
        for (let x = ox; x < w; x += 128) {
          ctx.drawImage(this.snowCanvas, x, y);
        }
      }
    } else {
      ctx.fillStyle = `rgba(215, 220, 224, ${envelope * 0.65})`;
      ctx.fillRect(0, 0, w, h);
    }

    // 2. VHS horizontal tracking tear bars
    ctx.globalAlpha = envelope * 0.78;
    const barCount = 5;
    for (let i = 0; i < barCount; i++) {
      const barY = ((p * 2.6 + i * 0.23) % 1.15 - 0.08) * h;
      const barH = 4 + (i % 3) * 6;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.72)' : 'rgba(20, 16, 14, 0.65)';
      ctx.fillRect(0, barY, w, barH);
    }

    // 3. Peak tube collapse bright horizontal line flash
    if (p > 0.32 && p < 0.64) {
      const flashAlpha = 1 - Math.abs(p - 0.48) / 0.16;
      ctx.fillStyle = `rgba(255, 252, 240, ${flashAlpha * 0.55})`;
      ctx.fillRect(0, h * 0.46, w, h * 0.08);
    }

    ctx.restore();
  }

  /** The author and punchline travel as one measured unit inside the tube. */
  public drawDanmakuOverlay(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    danmaku: ChatDanmaku[],
    nowMs: number,
    act: ActId,
    isPreview: boolean
  ): void {
    if (!danmaku.length || h < 105) return;
    const recent = danmaku.slice(-6);
    for (const [id, tr] of this.danmakuTracks) {
      if (!recent.some(msg => msg.id === id && msg.createdAt === tr.createdAt)) {
        this.danmakuTracks.delete(id);
      }
    }

    const fontSize = Math.max(12, Math.min(21, Math.round(Math.min(w * 0.039, h * 0.04))));
    const tagSize = Math.max(10, Math.round(fontSize * 0.65));
    const pillH = tagSize + 6;
    const halfH = Math.max(fontSize, pillH) / 2 + 5;
    const top = Math.max(46 + halfH, act === 1 ? 0 : h * 0.23 + 26);
    const bottom = h - Math.max(96, h * 0.21) - halfH;
    const lanes = isPreview || bottom < top + 2 * halfH ? [top] : [top, bottom];

    // A newer message takes the lane. Never paint two authors on top of one another.
    const visible = new Set<number>();
    ctx.save();
    for (let i = recent.length - 1; i >= 0; i--) {
      const msg = recent[i];
      let track = this.danmakuTracks.get(msg.id);
      if (!track) {
        if (nowMs - msg.createdAt > 4600) continue;
        const hash = this.hashString(msg.id);
        track = {
          id: msg.id, createdAt: msg.createdAt,
          lane: this.nextLane++ % lanes.length,
          startMs: nowMs,
          durationMs: isPreview ? (act === 1 ? 1270 : 540) : 3250 + hash % 450,
          seedOffset: hash % 7,
        };
        this.danmakuTracks.set(msg.id, track);
      }
      const lane = track.lane % lanes.length;
      if (visible.has(lane)) continue;
      visible.add(lane);
      const age = nowMs - track.startMs;
      const t = age / track.durationMs;
      if (t < 0 || t >= 1) continue;

      const author = msg.authorName || `P${msg.seatId + 1}`;
      ctx.font = `900 ${tagSize}px ${FONT_STACK}`;
      const authorW = ctx.measureText(author).width + 12;
      ctx.font = `900 ${fontSize}px ${FONT_STACK}`;
      const width = authorW + 7 + ctx.measureText(msg.text).width + 4;
      // Leave the two shutter pills their own corners on the live photo set.
      const inset = act === 1 && !isPreview && lane === 0
        ? Math.min(w * 0.28, Math.max(92, w * 0.19)) : Math.max(14, w * 0.045);
      const room = w - 2 * inset;
      const scale = Math.min(1, room * 0.93 / width);
      const x = inset + (room - width * scale) * (1 - t);
      const y = lanes[lane] + Math.sin(age * 0.007 + track.seedOffset) * 1.2;
      const fade = Math.min(1, t / 0.12, (1 - t) / 0.2);
      ctx.save();
      ctx.globalAlpha = fade * fade * (3 - 2 * fade);
      ctx.translate(x, y);
      ctx.scale(scale, scale);
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#17100e';
      this.roundRect(ctx, 0, -pillH / 2, authorW, pillH, 4);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = msg.color;
      ctx.stroke();
      ctx.font = `900 ${tagSize}px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = msg.color;
      ctx.fillText(author, authorW * 0.5, 0);

      ctx.font = `900 ${fontSize}px ${FONT_STACK}`;
      ctx.textAlign = 'left';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#180f11';
      ctx.lineWidth = Math.max(4, fontSize * 0.28);
      ctx.strokeText(msg.text, authorW + 7, 0);
      ctx.strokeStyle = '#fffce8';
      ctx.lineWidth = Math.max(1.4, fontSize * 0.085);
      ctx.strokeText(msg.text, authorW + 7, 0);
      ctx.fillText(msg.text, authorW + 7, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  public drawStandbyBadge(ctx: CanvasRenderingContext2D, h: number): void {
    ctx.save();
    const fs = Math.max(8, Math.min(11, Math.round(h * 0.09)));
    ctx.font = `800 ${fs}px monospace`;
    ctx.fillStyle = 'rgba(20, 16, 14, 0.72)';
    this.roundRect(ctx, 7, h - fs - 12, ctx.measureText('● STANDBY').width + 8, fs + 6, 3);
    ctx.fill();
    ctx.fillStyle = '#9ef7dc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('● STANDBY', 11, h - fs * 0.5 - 9);
    ctx.restore();
  }

  private hashString(str: string): number {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ): void {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
}
