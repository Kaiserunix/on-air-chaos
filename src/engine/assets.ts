import type { AssetBundle } from './types';

export const ASSET_FILES: Record<string, string> = {
  // Act 1: Class Photo Chaos
  act1_bg: './assets/act1_bg.webp',
  puffer_body: './assets/puffer_body.png',
  puffer_face_normal: './assets/puffer_face_normal.png',
  puffer_face_panic: './assets/puffer_face_panic.png',
  puffer_face_squish: './assets/puffer_face_squish.png',
  grad_hat: './assets/grad_hat.png',

  // Act 2: Candles Out, Wig On!
  act2_bg: './assets/act2_bg.webp',
  grandpa_calm: './assets/grandpa_calm.png',
  grandpa_shock: './assets/grandpa_shock.png',
  grandpa_wig: './assets/grandpa_wig.png',
  birthday_cake: './assets/birthday_cake.png',
  blower_head: './assets/blower_head.png',

  // Act 3: Your Majesty Is Sliding!
  act3_bg: './assets/act3_bg.webp',
  sedan_chair: './assets/sedan_chair.png',
  emperor: './assets/emperor.png',
  emperor_crown: './assets/emperor_crown.png',
  porter_body: './assets/porter_body.png',
};

const PREWARM_PUFFER_COLORS = ['#FFD84D', '#FF5E8A', '#35D4FF', '#4BE38A'];

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function parseHexColor(hex: string): Rgb | null {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  }
  return null;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ];
}

/**
 * Generates a tinted copy of puffer_body preserving crisp #141414 black ink outlines
 * and bright ivory spike highlights. Safely falls back to pure canvas compositing if
 * pixel readback is restricted (e.g. opaque-origin sandboxed iframe).
 */
function buildTintedPufferCanvas(
  baseImg: HTMLImageElement,
  colorHex: string
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const w = baseImg.naturalWidth || baseImg.width;
  const h = baseImg.naturalHeight || baseImg.height;
  if (!w || !h) return null;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(baseImg, 0, 0, w, h);

  const targetRgb = parseHexColor(colorHex);
  if (!targetRgb) return canvas;

  const [targetH, targetS, targetL] = rgbToHsl(targetRgb.r, targetRgb.g, targetRgb.b);

  // If target color is already warm golden yellow (near P1 base), apply a very gentle normalization
  // so it matches the base illustration vibrantly without over-shifting.
  const isNearBaseYellow =
    targetH >= 0.09 && targetH <= 0.16 && targetS >= 0.55 && targetL >= 0.45 && targetL <= 0.72;
  if (isNearBaseYellow) {
    return canvas;
  }

  try {
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;

    // Base puffer body yellow sits around l ~ 0.60; remap relative brightness to targetL
    const baseBodyL = 0.60;

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 8) continue;

      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const [h0, s0, l0] = rgbToHsl(r, g, b);

      // Preserve crisp charcoal/black ink outlines (#141414 and anti-aliased dark edges)
      if (l0 < 0.22) continue;

      // Preserve bright cream/ivory spike tips and white specular highlights
      if (l0 > 0.87 && s0 < 0.42) continue;

      // Tint weight ramps smoothly for saturated body/spot pixels while sparing near-neutral pixels
      const satWeight = Math.min(1, Math.max(0, (s0 - 0.14) / 0.34));
      if (satWeight <= 0.01) continue;

      // Preserve cel-shading contrast & spot darkness relative to base yellow body
      const lDelta = l0 - baseBodyL;
      const newL = Math.min(0.92, Math.max(0.20, targetL + lDelta * 0.92));
      const newS = Math.min(0.98, Math.max(0.18, targetS * (0.68 + 0.38 * s0)));

      // Slight hue warmth preservation for shadow spots (amber spots stay richly shaded)
      const hueShift = (h0 - 0.13) * 0.22;
      const newH = (targetH + hueShift + 1) % 1;

      const [nr, ng, nb] = hslToRgb(newH, newS, newL);
      data[i] = Math.round(r + (nr - r) * satWeight);
      data[i + 1] = Math.round(g + (ng - g) * satWeight);
      data[i + 2] = Math.round(b + (nb - b) * satWeight);
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
  } catch {
    // Opaque-origin sandbox fallback: zero pixel reads, preserves luminance & #141414 ink outlines
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(baseImg, 0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = 'color';
    ctx.fillStyle = colorHex;
    ctx.fillRect(0, 0, w, h);

    // Slight multiply punch so deeper target hues (e.g. hot pink) stay vibrant
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = colorHex;
    ctx.fillRect(0, 0, w, h);

    // Clip cleanly back to original alpha silhouette
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(baseImg, 0, 0, w, h);
    ctx.restore();

    return canvas;
  }
}

function createBundleImpl(
  images: Map<string, HTMLImageElement>,
  totalCount: number
): AssetBundle & { _setLoadedCount: (n: number) => void; _setReady: (v: boolean) => void } {
  const tintCache = new Map<string, HTMLCanvasElement>();
  let loadedCount = 0;
  let ready = false;

  const bundle = {
    get(key: string): HTMLImageElement | null {
      const img = images.get(key);
      if (!img || !img.complete || img.naturalWidth === 0) return null;
      return img;
    },
    getTintedPuffer(colorHex: string): HTMLCanvasElement | null {
      const normKey = colorHex.trim().toLowerCase();
      const cached = tintCache.get(normKey);
      if (cached) return cached;

      const base = bundle.get('puffer_body');
      if (!base) return null;

      const tinted = buildTintedPufferCanvas(base, colorHex);
      if (tinted) {
        tintCache.set(normKey, tinted);
      }
      return tinted;
    },
    get loadedCount(): number {
      return loadedCount;
    },
    get totalCount(): number {
      return totalCount;
    },
    get ready(): boolean {
      return ready;
    },
    _setLoadedCount(n: number) {
      loadedCount = n;
    },
    _setReady(v: boolean) {
      ready = v;
    },
  };

  return bundle;
}

export function createEmptyAssetBundle(): AssetBundle {
  const entries = Object.keys(ASSET_FILES);
  return createBundleImpl(new Map(), entries.length);
}

export function loadAssets(
  onProgress?: (loaded: number, total: number) => void
): Promise<AssetBundle> {
  const entries = Object.entries(ASSET_FILES);
  const total = entries.length;
  const images = new Map<string, HTMLImageElement>();
  const bundle = createBundleImpl(images, total);

  if (typeof Image === 'undefined' || total === 0) {
    bundle._setReady(true);
    onProgress?.(0, total);
    return Promise.resolve(bundle);
  }

  let settled = 0;
  let loaded = 0;

  return new Promise<AssetBundle>((resolve) => {
    const markSettled = (succeeded: boolean) => {
      settled += 1;
      if (succeeded) {
        loaded += 1;
        bundle._setLoadedCount(loaded);
      }
      onProgress?.(loaded, total);

      if (settled >= total) {
        // Pre-warm the 4 standard player puffer tints if base sprite loaded
        if (bundle.get('puffer_body')) {
          for (const hex of PREWARM_PUFFER_COLORS) {
            bundle.getTintedPuffer(hex);
          }
        }
        bundle._setReady(true);
        resolve(bundle);
      }
    };

    for (const [key, url] of entries) {
      const img = new Image();
      img.decoding = 'async';

      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        if (ok && img.naturalWidth > 0) {
          images.set(key, img);
          markSettled(true);
        } else {
          markSettled(false);
        }
      };

      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = url;

      // Guard against already-cached synchronous completion
      if (img.complete && img.naturalWidth > 0) {
        finish(true);
      }
    }
  });
}
