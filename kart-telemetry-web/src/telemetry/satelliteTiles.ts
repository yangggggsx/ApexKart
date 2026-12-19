const EARTH_RADIUS = 6378137;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export type SatelliteProvider = 'gaode' | 'esri' | 'none';

export type SatelliteOffset = { dxM: number; dyM: number };

export type CustomCornerWalls = {
  inner: { x: number; y: number }[];
  outer: { x: number; y: number }[];
};

const OFFSET_PREFIX = 'apexkart.satOffset.v1:';
const OFFSET_VENUE_PREFIX = 'apexkart.satOffset.v2:';
const PROVIDER_VENUE_PREFIX = 'apexkart.satProvider.v1:';
const WALLS_PREFIX = 'apexkart.cornerWalls.v1:';

export function trackStorageKey(originLat: number, originLon: number): string {
  return `${originLat.toFixed(4)},${originLon.toFixed(4)}`;
}

/**
 * Venue-level key (~1.1 km bucket) so every corner, Workbench TrackMap,
 * and different sessions recorded at the same karting circuit share ONE unified satellite offset.
 */
export function trackVenueKey(originLat: number, originLon: number): string {
  return `${originLat.toFixed(2)},${originLon.toFixed(2)}`;
}

export function inChinaBounds(lat: number, lon: number): boolean {
  return lat >= 0.8293 && lat <= 55.8271 && lon >= 72.004 && lon <= 137.8347;
}

/**
 * Standard WGS-84 -> GCJ-02 (Mars coordinates) transform used by AutoNavi/Gaode tiles in China.
 */
export function wgs84ToGcj02(lat: number, lon: number): { lat: number; lon: number } {
  if (!inChinaBounds(lat, lon)) return { lat, lon };
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  const x = lon - 105.0;
  const y = lat - 35.0;

  let dLat =
    -100.0 +
    2.0 * x +
    3.0 * y +
    0.2 * y * y +
    0.1 * x * y +
    0.2 * Math.sqrt(Math.abs(x)) +
    ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0 +
    ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0 +
    ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;

  let dLon =
    300.0 +
    x +
    2.0 * y +
    0.1 * x * x +
    0.1 * x * y +
    0.1 * Math.sqrt(Math.abs(x)) +
    ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0 +
    ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0 +
    ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) /
      3.0;

  const radLat = lat * DEG_TO_RAD;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  dLon = (dLon * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { lat: lat + dLat, lon: lon + dLon };
}

export function lonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const latRad = lat * DEG_TO_RAD;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

export function tileToLonLat(tx: number, ty: number, z: number): { lon: number; lat: number } {
  const n = 2 ** z;
  const lon = (tx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n)));
  return { lon, lat: latRad * RAD_TO_DEG };
}

export function tileUrl(provider: Exclude<SatelliteProvider, 'none'>, z: number, x: number, y: number): string {
  if (provider === 'gaode') {
    const sub = ((x + y) & 3) + 1;
    return `https://webst0${sub}.is.autonavi.com/appmaptile?style=6&x=${x}&y=${y}&z=${z}`;
  }
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
}

const offsetListeners = new Set<() => void>();

export function subscribeSatelliteOffsetUpdates(cb: () => void): () => void {
  offsetListeners.add(cb);
  return () => offsetListeners.delete(cb);
}

function notifyOffsetUpdates() {
  for (const cb of offsetListeners) cb();
}

export function loadSatelliteOffset(originLat: number, originLon: number): SatelliteOffset {
  try {
    const venueRaw = localStorage.getItem(
      OFFSET_VENUE_PREFIX + trackVenueKey(originLat, originLon),
    );
    const raw = venueRaw ?? localStorage.getItem(OFFSET_PREFIX + trackStorageKey(originLat, originLon));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Number.isFinite(parsed?.dxM) && Number.isFinite(parsed?.dyM)) {
        return { dxM: parsed.dxM, dyM: parsed.dyM };
      }
    }
  } catch {
    /* ignore */
  }
  return { dxM: 0, dyM: 0 };
}

export function saveSatelliteOffset(
  originLat: number,
  originLon: number,
  offset: SatelliteOffset,
): void {
  try {
    const serialized = JSON.stringify(offset);
    localStorage.setItem(OFFSET_VENUE_PREFIX + trackVenueKey(originLat, originLon), serialized);
    localStorage.setItem(OFFSET_PREFIX + trackStorageKey(originLat, originLon), serialized);
  } catch {
    /* ignore */
  }
  notifyOffsetUpdates();
}

export function loadSatelliteProvider(originLat: number, originLon: number): SatelliteProvider {
  try {
    const raw = localStorage.getItem(PROVIDER_VENUE_PREFIX + trackVenueKey(originLat, originLon));
    if (raw === 'esri' || raw === 'gaode' || raw === 'none') return raw;
  } catch {
    /* ignore */
  }
  return 'esri';
}

export function saveSatelliteProvider(
  originLat: number,
  originLon: number,
  provider: SatelliteProvider,
): void {
  try {
    localStorage.setItem(PROVIDER_VENUE_PREFIX + trackVenueKey(originLat, originLon), provider);
  } catch {
    /* ignore */
  }
}

export function loadCornerWalls(
  originLat: number,
  originLon: number,
  cornerId: string,
): CustomCornerWalls | null {
  try {
    const raw = localStorage.getItem(
      `${WALLS_PREFIX}${trackStorageKey(originLat, originLon)}:${cornerId}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.inner) && Array.isArray(parsed?.outer)) {
      return parsed as CustomCornerWalls;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function saveCornerWalls(
  originLat: number,
  originLon: number,
  cornerId: string,
  walls: CustomCornerWalls | null,
): void {
  const key = `${WALLS_PREFIX}${trackStorageKey(originLat, originLon)}:${cornerId}`;
  try {
    if (!walls) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(walls));
  } catch {
    /* ignore */
  }
}

export function loadAllCornerWalls(
  originLat: number,
  originLon: number,
  cornerIds: string[],
): Record<string, CustomCornerWalls> {
  const out: Record<string, CustomCornerWalls> = {};
  for (const id of cornerIds) {
    const w = loadCornerWalls(originLat, originLon, id);
    if (w) out[id] = w;
  }
  return out;
}

type TileEntry = {
  img: HTMLImageElement | null;
  status: 'loading' | 'ready' | 'error';
  corsOk: boolean;
};

const tileCache = new Map<string, TileEntry>();
const listeners = new Set<() => void>();

export function subscribeTileUpdates(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function notifyTiles() {
  for (const cb of listeners) cb();
}

function requestTile(
  provider: Exclude<SatelliteProvider, 'none'>,
  z: number,
  x: number,
  y: number,
): TileEntry {
  const key = `${provider}:${z}:${x}:${y}`;
  const existing = tileCache.get(key);
  if (existing) return existing;

  const entry: TileEntry = { img: null, status: 'loading', corsOk: false };
  tileCache.set(key, entry);

  if (typeof Image === 'undefined') {
    entry.status = 'error';
    return entry;
  }

  const url = tileUrl(provider, z, x, y);
  const tryLoad = (useCors: boolean) => {
    const img = new Image();
    if (useCors) img.crossOrigin = 'anonymous';
    img.onload = () => {
      entry.img = img;
      entry.status = 'ready';
      entry.corsOk = useCors;
      notifyTiles();
    };
    img.onerror = () => {
      if (useCors) {
        // Fallback without CORS so display still works even if provider omits ACAO header
        tryLoad(false);
      } else {
        entry.status = 'error';
        notifyTiles();
      }
    };
    img.src = url;
  };
  tryLoad(true);
  return entry;
}

export type SatelliteDrawParams = {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  originLat: number;
  originLon: number;
  provider: SatelliteProvider;
  offset: SatelliteOffset;
  /** World-to-screen mapping matching the exact GPS overlay */
  toScreen: (wx: number, wy: number) => { sx: number; sy: number };
  /** Screen-to-world inverse for computing visible tile bounds */
  screenToWorld: (sx: number, sy: number) => { wx: number; wy: number };
  /** Meters per screen pixel (1 / scale) to pick crisp zoom level */
  metersPerPx: number;
  /** When exporting canvas via WebCodecs/MP4, skip non-CORS tiles to avoid SecurityError */
  requireCors?: boolean;
  /** Optional dark veil opacity (0..1) so telemetry lines stay crisp */
  dimAlpha?: number;
};

/**
 * Projects and draws real satellite map tiles aligned precisely to the local metric GPS frame.
 * Returns number of tiles drawn so callers know whether satellite imagery is visible.
 */
export function drawSatelliteLayer({
  ctx,
  w,
  h,
  originLat,
  originLon,
  provider,
  offset,
  toScreen,
  screenToWorld,
  metersPerPx,
  requireCors = false,
  dimAlpha = 0.28,
}: SatelliteDrawParams): { drawn: number; loading: number } {
  if (provider === 'none' || !Number.isFinite(originLat) || !Number.isFinite(originLon)) {
    return { drawn: 0, loading: 0 };
  }

  const cosLat = Math.cos(originLat * DEG_TO_RAD);
  const mapOrigin =
    provider === 'gaode' ? wgs84ToGcj02(originLat, originLon) : { lat: originLat, lon: originLon };

  const worldToMapLonLat = (wx: number, wy: number) => {
    const shiftedX = wx - offset.dxM;
    const shiftedY = wy - offset.dyM;
    const lat = mapOrigin.lat + (shiftedY / EARTH_RADIUS) * RAD_TO_DEG;
    const lon = mapOrigin.lon + (shiftedX / (EARTH_RADIUS * cosLat)) * RAD_TO_DEG;
    return { lon, lat };
  };

  const mapLonLatToWorld = (lon: number, lat: number) => ({
    wx: (lon - mapOrigin.lon) * DEG_TO_RAD * EARTH_RADIUS * cosLat + offset.dxM,
    wy: (lat - mapOrigin.lat) * DEG_TO_RAD * EARTH_RADIUS + offset.dyM,
  });

  // Compute ideal Web Mercator zoom for current scale (cap at z=18 for Gaode reliability, z=19 for Esri)
  const rawZ = Math.round(Math.log2((156543.03392 * cosLat) / Math.max(0.08, metersPerPx)));
  const maxZ = provider === 'gaode' ? 18 : 19;
  const z = Math.max(15, Math.min(maxZ, rawZ));

  const nwWorld = screenToWorld(0, 0);
  const seWorld = screenToWorld(w, h);
  const nwLL = worldToMapLonLat(Math.min(nwWorld.wx, seWorld.wx), Math.max(nwWorld.wy, seWorld.wy));
  const seLL = worldToMapLonLat(Math.max(nwWorld.wx, seWorld.wx), Math.min(nwWorld.wy, seWorld.wy));

  const tNW = lonLatToTile(nwLL.lon, nwLL.lat, z);
  const tSE = lonLatToTile(seLL.lon, seLL.lat, z);

  const minTx = Math.floor(Math.min(tNW.x, tSE.x));
  const maxTx = Math.floor(Math.max(tNW.x, tSE.x));
  const minTy = Math.floor(Math.min(tNW.y, tSE.y));
  const maxTy = Math.floor(Math.max(tNW.y, tSE.y));

  // Guard against unreasonable tile floods on degenerate bounds
  if ((maxTx - minTx + 1) * (maxTy - minTy + 1) > 49) {
    return { drawn: 0, loading: 0 };
  }

  let drawn = 0;
  let loading = 0;

  ctx.save();
  for (let tx = minTx; tx <= maxTx; tx++) {
    for (let ty = minTy; ty <= maxTy; ty++) {
      let entry = requestTile(provider, z, tx, ty);
      let drawZ = z;
      let drawTx = tx;
      let drawTy = ty;

      // Fallback to z-1 parent tile if this high-zoom tile failed
      if (entry.status === 'error' && z > 16) {
        drawZ = z - 1;
        drawTx = Math.floor(tx / 2);
        drawTy = Math.floor(ty / 2);
        entry = requestTile(provider, drawZ, drawTx, drawTy);
      }

      if (entry.status === 'loading') {
        loading++;
        continue;
      }
      if (entry.status !== 'ready' || !entry.img) continue;
      if (requireCors && !entry.corsOk) continue;

      const tlLL = tileToLonLat(drawTx, drawTy, drawZ);
      const brLL = tileToLonLat(drawTx + 1, drawTy + 1, drawZ);
      const tlW = mapLonLatToWorld(tlLL.lon, tlLL.lat);
      const brW = mapLonLatToWorld(brLL.lon, brLL.lat);
      const p1 = toScreen(tlW.wx, tlW.wy);
      const p2 = toScreen(brW.wx, brW.wy);

      // Slight +0.5px overlap avoids hairline seams between adjacent tiles
      ctx.drawImage(entry.img, p1.sx, p1.sy, p2.sx - p1.sx + 0.6, p2.sy - p1.sy + 0.6);
      drawn++;
    }
  }

  if (drawn > 0 && dimAlpha > 0) {
    ctx.fillStyle = `rgba(5, 6, 8, ${dimAlpha})`;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();

  return { drawn, loading };
}
