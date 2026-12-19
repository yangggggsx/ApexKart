import { LogQuality, ParsedLog, ParseOptions, RawGpsSample, VboCoordFormat } from './types';

/**
 * Parse VBO time formatted as HHMMSS.SS into seconds since midnight.
 */
function parseVboTimeToSeconds(token: string): number {
  if (!/^\d{1,6}(?:\.\d+)?$/.test(token)) return NaN;
  const num = parseFloat(token);
  if (!Number.isFinite(num)) return NaN;
  const padded = token.trim();
  // Support HHMMSS.SS or HMMSS.SS
  const dotIdx = padded.indexOf('.');
  const intPart = dotIdx >= 0 ? padded.slice(0, dotIdx) : padded;
  const fracPart = dotIdx >= 0 ? parseFloat('0' + padded.slice(dotIdx)) : 0;
  const s = intPart.padStart(6, '0');
  const hh = parseInt(s.slice(0, 2), 10);
  const mm = parseInt(s.slice(2, 4), 10);
  const ss = parseInt(s.slice(4, 6), 10);
  if (hh >= 24 || mm >= 60 || ss + fracPart > 60) return NaN;
  return hh * 3600 + mm * 60 + ss + fracPart;
}

function decodeDdmm(val: number): number {
  const sign = val < 0 ? -1 : 1;
  const abs = Math.abs(val);
  const deg = Math.floor(abs / 100);
  const min = abs - deg * 100;
  return sign * (deg + min / 60);
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function decodeCoordinate(
  rawVal: number,
  format: Exclude<VboCoordFormat, 'auto'>,
  isLongitude: boolean,
  invertLongitude: boolean,
): number {
  let deg: number;
  if (format === 'decimal_deg') {
    deg = rawVal;
  } else if (format === 'ddmm') {
    deg = decodeDdmm(rawVal);
  } else {
    // racelogic_minutes: total arc-minutes (deg * 60 + min)
    deg = rawVal / 60;
  }
  if (isLongitude && invertLongitude) {
    deg = -deg;
  }
  return deg;
}

/**
 * Automatically determine whether raw VBO lat/long values are:
 * - decimal_deg (|lat| <= 90 and |lon| <= 180)
 * - racelogic_minutes (total arc-minutes, value / 60)
 * - ddmm (DDMM.MMMMM)
 * Validates candidate decodings against reported velocity * dt!
 */
function detectVboCoordFormat(
  rows: { latRaw: number; lonRaw: number; velKmh: number; utcSec: number }[],
): Exclude<VboCoordFormat, 'auto'> {
  if (rows.length < 3) return 'racelogic_minutes';

  const maxAbsLat = rows.reduce((m, r) => Math.max(m, Math.abs(r.latRaw)), 0);
  const maxAbsLon = rows.reduce((m, r) => Math.max(m, Math.abs(r.lonRaw)), 0);

  if (maxAbsLat <= 90 && maxAbsLon <= 180) {
    return 'decimal_deg';
  }

  // Check if any value has invalid minutes >= 60 under DDMM.MMMMM
  const hasInvalidDdmmMinutes = rows.some(
    (r) => Math.abs(r.latRaw) % 100 >= 60 || Math.abs(r.lonRaw) % 100 >= 60,
  );
  if (hasInvalidDdmmMinutes) {
    return 'racelogic_minutes';
  }

  // Compare displacement / (velocity * dt) error across moving samples
  const candidates: Exclude<VboCoordFormat, 'auto'>[] = ['racelogic_minutes', 'ddmm'];
  let bestFormat: Exclude<VboCoordFormat, 'auto'> = 'racelogic_minutes';
  let bestScore = Infinity;

  for (const fmt of candidates) {
    let errSum = 0;
    let count = 0;
    for (let i = 1; i < Math.min(rows.length, 400); i++) {
      const dt = rows[i].utcSec - rows[i - 1].utcSec;
      if (dt <= 0 || dt > 1.0) continue;
      const vMs = ((rows[i].velKmh + rows[i - 1].velKmh) * 0.5) / 3.6;
      if (!Number.isFinite(vMs) || vMs < 3) continue; // ignore stationary samples

      const lat1 = decodeCoordinate(rows[i - 1].latRaw, fmt, false, false);
      const lon1 = decodeCoordinate(rows[i - 1].lonRaw, fmt, true, true);
      const lat2 = decodeCoordinate(rows[i].latRaw, fmt, false, false);
      const lon2 = decodeCoordinate(rows[i].lonRaw, fmt, true, true);

      if (Math.abs(lat1) > 90 || Math.abs(lon1) > 180) {
        errSum += 1e6;
        count++;
        continue;
      }

      const geoDist = haversineMeters(lat1, lon1, lat2, lon2);
      const velDist = vMs * dt;
      errSum += Math.abs(geoDist - velDist) / Math.max(velDist, 0.5);
      count++;
    }
    const avgErr = count > 0 ? errSum / count : Infinity;
    if (avgErr < bestScore) {
      bestScore = avgErr;
      bestFormat = fmt;
    }
  }

  return bestFormat;
}

// Validate before smoothing or interpolation. Never synthesize a clock.
function validateSamples(samples: RawGpsSample[]): Pick<ParsedLog, 'quality' | 'sampleRateHz'> {
  const warnings: string[] = [];
  const intervals: number[] = [];
  let n = 0;
  let duplicateTimes = 0;
  let comparable = 0;
  let mismatches = 0;
  let derivedSpeedPoints = 0;
  let maxIntervalSec = 0;
  for (const row of samples) {
    if (!Number.isFinite(row.time)) throw new Error('时间戳无效，请检查日志。');
    if (!(Math.abs(row.lat) <= 90 && Math.abs(row.lon) <= 180)) {
      throw new Error('经纬度越界，请检查坐标格式。');
    }
    const prev = samples[n - 1];
    if (prev) {
      const dt = row.time - prev.time;
      if (dt < 0) throw new Error('时间戳逆序，不能推算速度或圈速。');
      if (!dt) {
        if (
          row.lat !== prev.lat ||
          row.lon !== prev.lon ||
          !Object.is(row.velocityKmh, prev.velocityKmh)
        )
          throw new Error('重复时间戳对应不同位置或速度。');
        duplicateTimes++;
        continue;
      }
      intervals.push(dt);
      maxIntervalSec = Math.max(maxIntervalSec, dt);
      const d = haversineMeters(prev.lat, prev.lon, row.lat, row.lon);
      if (d > 120 * dt + 4) throw new Error('GPS 位置跳变，请检查坐标、时间单位或信号。');
      const expected = ((row.velocityKmh + prev.velocityKmh) * dt) / 7.2;
      if (Number.isFinite(expected) && expected >= 0.4) {
        comparable++;
        if (Math.abs(d - expected) > Math.max(0.5, expected * 0.45)) mismatches++;
      }
    }
    if (row.velocityKmh < 0 || row.velocityKmh > 430) throw new Error('速度越界，请核对单位。');
    if (!Number.isFinite(row.velocityKmh)) derivedSpeedPoints++;
    samples[n++] = row;
  }
  samples.length = n;
  if (n < 10) throw new Error('独立有效时间点不足 10 个。');
  intervals.sort((a, b) => a - b);
  const period = intervals[Math.floor(intervals.length / 2)];
  if (period > 2 || period < 0.001) throw new Error('采样间隔异常，请检查时间单位。');
  const sampleRateHz = Math.round(100 / period) / 100;
  const gapCount = intervals.filter((dt) => dt > period * 1.5).length;
  const jitterPct =
    (100 * intervals.filter((dt) => Math.abs(dt - period) > period * 0.2).length) /
    intervals.length;
  const speedMismatchPct = comparable ? (mismatches * 100) / comparable : null;
  if (comparable >= 10 && mismatches > comparable * 0.5)
    throw new Error('速度与 GPS 位移严重不符，请检查坐标格式、时间与速度单位。');
  if (speedMismatchPct !== null && speedMismatchPct > 5)
    warnings.push('速度与位置不一致，请核对单位和定位质量。');
  if (duplicateTimes) warnings.push('已合并重复时间点。');
  if (gapCount) warnings.push('含采样缺口，跨越缺口的圈不参与分析。');
  if (jitterPct > 5) warnings.push('采样间隔不稳定，导数精度受限。');
  if (sampleRateHz < 8) warnings.push('采样率较低，弯道细节仅供参考。');
  if (derivedSpeedPoints) warnings.push('部分或全部速度由位置差分推算。');
  const quality: LogQuality = {
    duplicateTimes,
    gapCount,
    maxIntervalSec,
    jitterPct,
    speedMismatchPct,
    derivedSpeedPoints,
    warnings,
  };
  return { quality, sampleRateHz };
}

export function parseVbo(
  text: string,
  sourceName: string,
  options: ParseOptions = { coordFormat: 'auto', invertLongitude: true },
): ParsedLog {
  const lines = text.split(/\r?\n/);
  let section = '';
  let columnNames: string[] = [];
  let velocityUnit: 'kmh' | 'mph' | 'ms' | undefined;
  const channelUnits: string[] = [];
  const unit = (label: string) => {
    if (label.includes('mph')) return 'mph';
    if (label.includes('kmh') || label.includes('km/h')) return 'kmh';
    if (label.includes('m/s') || label.includes('mps')) return 'ms';
    return undefined;
  };
  const comments: string[] = [];
  const rawRows: {
    sats: number;
    utcSec: number;
    latRaw: number;
    lonRaw: number;
    velKmh: number;
    heading: number;
    height: number;
  }[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.toLowerCase();
      continue;
    }

    // Some VBO variants put column names on same line: "[column names] sats time ..."
    if (line.toLowerCase().startsWith('[column names]')) {
      section = '[column names]';
      const rest = line.slice('[column names]'.length).trim();
      if (rest) columnNames = rest.split(/\s+/).map((c) => c.toLowerCase());
      continue;
    }

    if (section === '[header]') {
      const lower = line.toLowerCase();
      // Auxiliary channels such as vertical velocity have independent units.
      if (/^(velocity|speed|vel)\b/.test(lower)) velocityUnit = unit(lower);
    } else if (section === '[channel units]') {
      channelUnits.push(...line.toLowerCase().split(/\s+/));
    } else if (section === '[comments]') {
      comments.push(line);
    } else if (section === '[column names]') {
      columnNames.push(...line.toLowerCase().split(/\s+/));
    } else if (section === '[data]') {
      const parts = line.split(/\s+/);
      if (parts.length < 4) throw new Error('VBO 数据行不完整。');

      if (columnNames.length === 0) {
        // Default Dragy / VBOX column order fallback
        columnNames = ['sats', 'time', 'lat', 'long', 'velocity', 'heading', 'height'];
      }

      const idx = (names: string[]) => {
        for (const n of names) {
          const i = columnNames.indexOf(n);
          if (i >= 0) return i;
        }
        return -1;
      };

      const iSats = idx(['sats', 'satellites']);
      const iTime = idx(['time', 'utc']);
      const iLat = idx(['lat', 'latitude']);
      const iLon = idx(['long', 'lon', 'longitude']);
      const iVel = idx(['velocity', 'speed', 'vel']);
      const iHeading = idx(['heading', 'head', 'course']);
      const iHeight = idx(['height', 'altitude', 'alt']);

      const utcSec = iTime >= 0 && parts[iTime] ? parseVboTimeToSeconds(parts[iTime]) : NaN;
      const latRaw = iLat >= 0 && parts[iLat] ? parseFloat(parts[iLat]) : NaN;
      const lonRaw = iLon >= 0 && parts[iLon] ? parseFloat(parts[iLon]) : NaN;

      if (!Number.isFinite(utcSec) || !Number.isFinite(latRaw) || !Number.isFinite(lonRaw)) {
        throw new Error('VBO 时间戳或经纬度缺失、格式错误。');
      }
      if (latRaw === 0 && lonRaw === 0) continue;

      if (!velocityUnit && iVel >= 0) {
        // VBOX channel units often list only auxiliary channels.
        const label =
          channelUnits.length === columnNames.length
            ? channelUnits[iVel]
            : channelUnits.length === 1
              ? channelUnits[0]
              : '';
        velocityUnit = unit(label) ?? 'kmh';
      }
      let velVal = iVel >= 0 && parts[iVel] ? parseFloat(parts[iVel]) : NaN;
      if (Number.isFinite(velVal)) {
        if (velocityUnit === 'mph') velVal *= 1.609344;
        else if (velocityUnit === 'ms') velVal *= 3.6;
      }

      rawRows.push({
        sats: iSats >= 0 && parts[iSats] ? parseInt(parts[iSats], 10) || 0 : 0,
        utcSec,
        latRaw,
        lonRaw,
        velKmh: velVal,
        heading: iHeading >= 0 && parts[iHeading] ? parseFloat(parts[iHeading]) || 0 : 0,
        height: iHeight >= 0 && parts[iHeight] ? parseFloat(parts[iHeight]) || 0 : 0,
      });
    }
  }

  if (rawRows.length < 10) {
    throw new Error('VBO 文件有效 GPS 数据点不足（少于 10 个点），请确认包含 [data] 区段。');
  }

  // Handle UTC midnight rollover
  let dayOffset = 0;
  for (let i = 1; i < rawRows.length; i++) {
    if (rawRows[i].utcSec + dayOffset < rawRows[i - 1].utcSec - 43200) {
      dayOffset += 86400;
    }
    rawRows[i].utcSec += dayOffset;
  }

  const detectedCoordFormat: Exclude<VboCoordFormat, 'auto'> =
    options.coordFormat === 'auto' ? detectVboCoordFormat(rawRows) : options.coordFormat;

  // Racelogic VBO uses West +, East -. If user has invertLongitude=true, East becomes + standard GIS.
  const t0 = rawRows[0].utcSec;
  const samples: RawGpsSample[] = rawRows.map((r) => ({
    time: r.utcSec - t0,
    utcSeconds: r.utcSec,
    lat: decodeCoordinate(r.latRaw, detectedCoordFormat, false, false),
    lon: decodeCoordinate(
      r.lonRaw,
      detectedCoordFormat,
      true,
      detectedCoordFormat === 'decimal_deg' ? false : options.invertLongitude,
    ),
    velocityKmh: r.velKmh,
    heading: r.heading,
    height: r.height,
    sats: r.sats,
  }));

  return {
    sourceName,
    format: 'vbo',
    ...validateSamples(samples),
    detectedCoordFormat,
    comments,
    samples,
  };
}

/**
 * Fallback CSV parser (supports RaceBox, RaceChrono, generic lat/lon/speed/time CSVs).
 */
export function parseCsv(text: string, sourceName: string): ParsedLog {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Locate header line containing lat/lon
  let headerIdx = -1;
  let headers: string[] = [];
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const cols = lines[i].split(',').map((c) => c.trim().toLowerCase().replace(/^"|"$/g, ''));
    if (
      cols.some((c) => c.includes('lat')) &&
      cols.some((c) => c.includes('lon') || c.includes('lng'))
    ) {
      headerIdx = i;
      headers = cols;
      break;
    }
  }

  if (headerIdx < 0) {
    throw new Error('CSV 未识别到经纬度列（需要包含 latitude / longitude 或 lat / lon 表头）。');
  }

  const findCol = (preds: ((h: string) => boolean)[]) => {
    for (const p of preds) {
      const idx = headers.findIndex(p);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const iTime = findCol([
    (h) => h === 'time' || h === 'timestamp' || h.includes('elapsed'),
    (h) => h.includes('time'),
  ]);
  const iLat = findCol([(h) => h === 'lat' || h === 'latitude', (h) => h.includes('lat')]);
  const iLon = findCol([
    (h) => h === 'lon' || h === 'lng' || h === 'longitude' || h === 'long',
    (h) => h.includes('lon') || h.includes('lng'),
  ]);
  const iSpeed = findCol([
    (h) => /^(speed|velocity)\b/.test(h),
    (h) => !h.includes('vertical') && (h.includes('speed') || h.includes('velocity')),
  ]);
  if (iTime < 0) throw new Error('CSV 缺少时间戳，无法计算圈速。');
  const isMps = iSpeed >= 0 && (headers[iSpeed].includes('m/s') || headers[iSpeed].includes('mps'));
  const isMph = iSpeed >= 0 && headers[iSpeed].includes('mph');
  const iHead = findCol([(h) => h.includes('heading') || h.includes('bearing')]);
  const iAlt = findCol([(h) => h.includes('alt') || h.includes('height')]);

  const samples: RawGpsSample[] = [];
  let t0: number | null = null;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const parts = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const lat = parseFloat(parts[iLat]);
    const lon = parseFloat(parts[iLon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('经纬度缺失或格式错误。');

    let tSec = NaN;
    if (iTime >= 0 && parts[iTime]) {
      const rawT = parts[iTime];
      const numT = Number(rawT);
      const clock = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(rawT);
      if (clock && Number(clock[2]) < 60 && Number(clock[3]) < 60) {
        tSec = Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
      } else if (Number.isFinite(numT)) {
        tSec = numT > 1e12 || /\bms\b|millisecond|_ms$/.test(headers[iTime]) ? numT / 1000 : numT;
      } else if (/^\d{4}-\d{2}-\d{2}[T ]/.test(rawT)) {
        const parsedDate = Date.parse(rawT);
        if (Number.isFinite(parsedDate)) tSec = parsedDate / 1000;
      }
    }
    if (!Number.isFinite(tSec)) {
      throw new Error('CSV 时间戳缺失或无法解析。');
    }
    if (t0 === null) t0 = tSec;

    let velKmh = iSpeed >= 0 ? parseFloat(parts[iSpeed]) : NaN;
    if (Number.isFinite(velKmh)) {
      if (isMps) velKmh *= 3.6;
      else if (isMph) velKmh *= 1.609344;
    }

    samples.push({
      time: tSec - t0,
      utcSeconds: tSec,
      lat,
      lon,
      velocityKmh: velKmh,
      heading: iHead >= 0 ? parseFloat(parts[iHead]) || 0 : 0,
      height: iAlt >= 0 ? parseFloat(parts[iAlt]) || 0 : 0,
      sats: 0,
    });
  }

  if (samples.length < 10) {
    throw new Error('CSV 有效 GPS 点少于 10 个。');
  }

  return {
    sourceName,
    format: 'csv',
    ...validateSamples(samples),
    detectedCoordFormat: 'decimal_deg',
    comments: [],
    samples,
  };
}

/**
 * Fallback GPX parser.
 */
export function parseGpx(text: string, sourceName: string): ParsedLog {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  const trkpts = Array.from(doc.querySelectorAll('trkpt'));
  if (trkpts.length < 10) {
    throw new Error('GPX 文件有效轨迹点（trkpt）少于 10 个。');
  }

  const samples: RawGpsSample[] = [];
  let t0: number | null = null;

  for (const pt of trkpts) {
    const lat = parseFloat(pt.getAttribute('lat') || '');
    const lon = parseFloat(pt.getAttribute('lon') || '');
    const timeStr = pt.querySelector('time')?.textContent?.trim();
    const eleStr = pt.querySelector('ele')?.textContent?.trim();
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('经纬度缺失或格式错误。');
    const tMs = timeStr ? Date.parse(timeStr) : NaN;
    if (!Number.isFinite(tMs)) throw new Error('GPX 时间戳缺失或无法解析。');
    const tSec = tMs / 1000;
    if (t0 === null) t0 = tSec;

    samples.push({
      time: tSec - t0,
      utcSeconds: tSec,
      lat,
      lon,
      velocityKmh: NaN,
      heading: 0,
      height: eleStr ? parseFloat(eleStr) || 0 : 0,
      sats: 0,
    });
  }

  return {
    sourceName,
    format: 'gpx',
    ...validateSamples(samples),
    detectedCoordFormat: 'decimal_deg',
    comments: [],
    samples,
  };
}

export function parseTelemetryFile(
  text: string,
  fileName: string,
  options: ParseOptions = { coordFormat: 'auto', invertLongitude: true },
): ParsedLog {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.vbo') || text.includes('[data]') || text.includes('[column names]')) {
    return parseVbo(text, fileName, options);
  }
  if (lower.endsWith('.gpx') || text.includes('<gpx')) {
    return parseGpx(text, fileName);
  }
  return parseCsv(text, fileName);
}
