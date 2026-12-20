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
  private scanlinePatterns = new WeakMap<CanvasRenderingContext2D, CanvasPattern | null>();
  private grainPatterns = new WeakMap<CanvasRenderingContext2D, CanvasPattern>();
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

  private getScanlinePattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
    if (!this.scanlineCanvas) return null;
    if (this.scanlinePatterns.has(ctx)) {
      return this.scanlinePatterns.get(ctx) ?? null;
    }
    const pat = ctx.createPattern(this.scanlineCanvas, 'repeat');
    this.scanlinePatterns.set(ctx, pat);
    return pat;
  }

  /**
   * Restrained CRT glass finish: light scanlines, corner vignette,
   * outer edge RGB phosphor fringe, and soft curved tube specular sheen.
   */
  public drawCrtGlass(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    opts: CrtGlassOptions
  ): void {
    const isMini = Boolean(opts.isMini);
    ctx.save();

    // 1. Cached horizontal scanlines (kept light so sprites stay vibrant & razor-sharp)
    const pattern = this.getScanlinePattern(ctx);
    if (pattern) {
      ctx.globalAlpha = isMini ? 0.32 : 0.42;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w, h);
    }

    // 2. Very light animated analog grain on main screen only
    if (!isMini && this.grainCanvas) {
      const gx = -((Math.floor(opts.timeSec * 14) * 19) % 64);
      const gy = -((Math.floor(opts.timeSec * 11) * 13) % 64);
      // A single pattern fill keeps the focused, full-width tube inexpensive.
      const grain = this.grainPatterns.get(ctx) ?? ctx.createPattern(this.grainCanvas, 'repeat');
      if (grain) {
        this.grainPatterns.set(ctx, grain);
        ctx.save();
        ctx.translate(gx, gy);
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = grain;
        ctx.fillRect(-gx, -gy, w, h);
        ctx.restore();
      }
    }

    // 3. Subtle CRT edge chromatic fringe (cyan left, warm magenta right, gold top/bottom tint)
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

    // 4. Curved tube corner vignette (clear center, warm deep bezel corners)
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

    // 5. Curved glass top-left specular reflection highlight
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

    // 6. Subtle danger / rescue frame border pulse (kept to edges so faces stay clear)
    if (!isMini && (opts.danger || opts.rescueOnly)) {
      const pulse = 0.5 + 0.5 * Math.sin(opts.timeSec * (opts.rescueOnly ? 18 : 13));
      const borderGrad = ctx.createRadialGradient(cx, cy, outerR * 0.62, cx, cy, outerR * 1.02);
      if (opts.rescueOnly) {
        borderGrad.addColorStop(0, 'rgba(255, 210, 40, 0)');
        borderGrad.addColorStop(1, `rgba(255, 196, 36, ${0.14 + pulse * 0.18})`);
      } else {
        borderGrad.addColorStop(0, 'rgba(255, 36, 36, 0)');
        borderGrad.addColorStop(1, `rgba(255, 36, 28, ${0.14 + pulse * 0.2})`);
      }
      ctx.fillStyle = borderGrad;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.restore();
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
