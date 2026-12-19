import type { CornerLineAnalysis } from './cornerLineModel';
import {
  drawSatelliteLayer,
  type CustomCornerWalls,
  type SatelliteOffset,
  type SatelliteProvider,
} from './satelliteTiles';

export type WallDetectionResult = {
  status: 'ready' | 'loading' | 'cors_blocked' | 'unavailable';
  walls: CustomCornerWalls | null;
  avgWidthM?: number;
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = values.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
}

function medianFilter(arr: number[], radius = 2): number[] {
  const n = arr.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const win: number[] = [];
    for (let j = Math.max(0, i - radius); j <= Math.min(n - 1, i + radius); j++) {
      win.push(arr[j]);
    }
    out[i] = median(win);
  }
  return out;
}

function smooth(arr: number[], radius = 3, passes = 2): number[] {
  let cur = arr.slice();
  const n = cur.length;
  for (let p = 0; p < passes; p++) {
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let wSum = 0;
      for (let j = Math.max(0, i - radius); j <= Math.min(n - 1, i + radius); j++) {
        const w = 1 - Math.abs(j - i) / (radius + 1);
        sum += cur[j] * w;
        wSum += w;
      }
      next[i] = wSum > 0 ? sum / wSum : cur[i];
    }
    cur = next;
  }
  return cur;
}

type Rgb = { r: number; g: number; b: number };

function samplePatchRgb(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  sx: number,
  sy: number,
): Rgb | null {
  const cx = Math.round(sx);
  const cy = Math.round(sy);
  if (cx < 1 || cy < 1 || cx >= w - 1 || cy >= h - 1) return null;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const idx = ((cy + dy) * w + (cx + dx)) * 4;
      if (data[idx + 3] < 128) continue;
      r += data[idx];
      g += data[idx + 1];
      b += data[idx + 2];
      count++;
    }
  }
  if (count === 0) return null;
  return { r: r / count, g: g / count, b: b / count };
}

/**
 * Pure pixel-buffer asphalt wall extractor (unit-testable without DOM network).
 * Learns road appearance from the real GPS trajectories and marches outward/inward
 * along every cross-section normal until leaving asphalt (grass, red/white kerbs,
 * barriers, tents, or sharp contrast edges).
 */
export function detectWallsFromImageBuffer(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  analysis: CornerLineAnalysis,
  toScreen: (wx: number, wy: number) => { sx: number; sy: number },
): { walls: CustomCornerWalls; avgWidthM: number } | null {
  const { spine, insideSign, realLaps } = analysis;
  const n = spine.length;
  if (n < 6 || realLaps.length === 0) return null;

  // 1. Sample real asphalt pixels directly beneath all real GPS laps
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const lums: number[] = [];
  const sats: number[] = [];
  const greenEx: number[] = [];
  const redEx: number[] = [];

  for (const lap of realLaps) {
    for (let i = 0; i < lap.points.length; i += 1) {
      const pt = lap.points[i];
      const sc = toScreen(pt.x, pt.y);
      const rgb = samplePatchRgb(data, w, h, sc.sx, sc.sy);
      if (!rgb) continue;
      rs.push(rgb.r);
      gs.push(rgb.g);
      bs.push(rgb.b);
      lums.push(0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b);
      sats.push(Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b));
      greenEx.push(rgb.g - 0.5 * (rgb.r + rgb.b));
      redEx.push(rgb.r - 0.5 * (rgb.g + rgb.b));
    }
  }

  if (rs.length < 12) return null;

  const r0 = median(rs);
  const g0 = median(gs);
  const b0 = median(bs);
  const lum0 = median(lums);
  const sat0 = median(sats);
  const gEx0 = median(greenEx);
  const rEx0 = median(redEx);

  const colorDists = rs.map((_, k) => Math.hypot(rs[k] - r0, gs[k] - g0, bs[k] - b0));
  const lumDists = lums.map((l) => Math.abs(l - lum0));
  const madColor = Math.max(12, median(colorDists));
  const madLum = Math.max(10, median(lumDists));

  const maxColorDist = clamp(madColor * 2.5, 28, 60);
  const maxLumDist = clamp(madLum * 2.6, 26, 56);
  const maxSat = sat0 + 26;
  const maxGreenEx = gEx0 + 16;
  const maxRedEx = rEx0 + 20;

  const isAsphalt = (rgb: Rgb | null): boolean => {
    if (!rgb) return false;
    const dist = Math.hypot(rgb.r - r0, rgb.g - g0, rgb.b - b0);
    if (dist > maxColorDist) return false;
    const lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    if (Math.abs(lum - lum0) > maxLumDist) return false;
    const sat = Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);
    if (sat > maxSat) return false;
    if (rgb.g - 0.5 * (rgb.r + rgb.b) > maxGreenEx) return false;
    if (rgb.r - 0.5 * (rgb.g + rgb.b) > maxRedEx) return false;
    return true;
  };

  // 2. Compute real driven inner/outer envelope at each spine station
  const innerEnv = new Array<number>(n);
  const outerEnv = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let maxIn = -Infinity;
    let minIn = Infinity;
    for (const lap of realLaps) {
      const v = lap.points[i].insideM;
      if (v > maxIn) maxIn = v;
      if (v < minIn) minIn = v;
    }
    innerEnv[i] = maxIn;
    outerEnv[i] = minIn;
  }

  // 3. March along each station normal from real driven envelope until leaving asphalt
  const stepM = 0.25;
  const maxSearchM = 6.5;
  const rawInner = new Array<number>(n);
  const rawOuter = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const sp = spine[i];

    // March inward (+insideSign direction)
    let bestIn = innerEnv[i] + 0.65;
    let missesIn = 0;
    for (let dm = 0.5; dm <= maxSearchM; dm += stepM) {
      const testInside = innerEnv[i] + dm;
      const off = testInside * insideSign;
      const sc = toScreen(sp.x + sp.nx * off, sp.y + sp.ny * off);
      if (isAsphalt(samplePatchRgb(data, w, h, sc.sx, sc.sy))) {
        bestIn = testInside;
        missesIn = 0;
      } else {
        missesIn++;
        if (missesIn >= 2) break;
      }
    }
    rawInner[i] = bestIn;

    // March outward (-insideSign direction)
    let bestOut = outerEnv[i] - 0.65;
    let missesOut = 0;
    for (let dm = 0.5; dm <= maxSearchM; dm += stepM) {
      const testInside = outerEnv[i] - dm;
      const off = testInside * insideSign;
      const sc = toScreen(sp.x + sp.nx * off, sp.y + sp.ny * off);
      if (isAsphalt(samplePatchRgb(data, w, h, sc.sx, sc.sy))) {
        bestOut = testInside;
        missesOut = 0;
      } else {
        missesOut++;
        if (missesOut >= 2) break;
      }
    }
    rawOuter[i] = bestOut;
  }

  // 4. Reject shadow/tree outliers with median filter + gentle spatial smoothing
  const cleanInner = smooth(medianFilter(rawInner, 2), 3, 2);
  const cleanOuter = smooth(medianFilter(rawOuter, 2), 3, 2);

  const innerPts: { x: number; y: number }[] = [];
  const outerPts: { x: number; y: number }[] = [];
  let widthSum = 0;

  for (let i = 0; i < n; i++) {
    const sp = spine[i];
    let inVal = Math.max(cleanInner[i], innerEnv[i] + 0.55);
    let outVal = Math.min(cleanOuter[i], outerEnv[i] - 0.55);
    const width = inVal - outVal;
    if (width < 3.6) {
      const pad = (3.6 - width) * 0.5;
      inVal += pad;
      outVal -= pad;
    } else if (width > 13.5) {
      const mid = 0.5 * (inVal + outVal);
      inVal = Math.max(innerEnv[i] + 0.55, mid + 6.75);
      outVal = Math.min(outerEnv[i] - 0.55, mid - 6.75);
    }
    widthSum += inVal - outVal;

    const inOff = inVal * insideSign;
    const outOff = outVal * insideSign;
    innerPts.push({ x: sp.x + sp.nx * inOff, y: sp.y + sp.ny * inOff });
    outerPts.push({ x: sp.x + sp.nx * outOff, y: sp.y + sp.ny * outOff });
  }

  return {
    walls: { inner: innerPts, outer: outerPts },
    avgWidthM: widthSum / n,
  };
}

/**
 * Renders the aligned satellite imagery onto an offscreen canvas with CORS check
 * and extracts the real asphalt boundaries around the corner.
 */
export function detectCornerWallsFromSatellite(
  originLat: number,
  originLon: number,
  provider: SatelliteProvider,
  offset: SatelliteOffset,
  analysis: CornerLineAnalysis,
): WallDetectionResult {
  if (provider === 'none' || typeof document === 'undefined') {
    return { status: 'unavailable', walls: null };
  }

  // Compute world bounds around the real GPS trajectories (+12m search margin)
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const lap of analysis.realLaps) {
    for (const p of lap.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const marginM = 12;
  minX -= marginM;
  maxX += marginM;
  minY -= marginM;
  maxY += marginM;

  const W = 512;
  const H = 512;
  const spanX = Math.max(16, maxX - minX);
  const spanY = Math.max(16, maxY - minY);
  const scale = Math.min((W - 24) / spanX, (H - 24) / spanY);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  const toScreen = (wx: number, wy: number) => ({
    sx: W * 0.5 + (wx - cx) * scale,
    sy: H * 0.5 - (wy - cy) * scale,
  });
  const screenToWorld = (sx: number, sy: number) => ({
    wx: cx + (sx - W * 0.5) / scale,
    wy: cy - (sy - H * 0.5) / scale,
  });

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { status: 'unavailable', walls: null };

  const res = drawSatelliteLayer({
    ctx,
    w: W,
    h: H,
    originLat,
    originLon,
    provider,
    offset,
    toScreen,
    screenToWorld,
    metersPerPx: 1 / Math.max(0.1, scale),
    requireCors: true,
    dimAlpha: 0,
  });

  if (res.drawn === 0) {
    return {
      status: res.loading > 0 ? 'loading' : 'cors_blocked',
      walls: null,
    };
  }

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(0, 0, W, H);
  } catch {
    return { status: 'cors_blocked', walls: null };
  }

  const detected = detectWallsFromImageBuffer(imgData.data, W, H, analysis, toScreen);
  if (!detected) return { status: 'unavailable', walls: null };

  return {
    status: 'ready',
    walls: detected.walls,
    avgWidthM: detected.avgWidthM,
  };
}
