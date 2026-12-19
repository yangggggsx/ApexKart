/**
 * Generate a realistic 10Hz Dragy Pro .vbo session for an outdoor 4-stroke competitive karting circuit.
 * Circuit length ~740m, 8 corners (hairpin, sweeping S, double apex, chicane), speeds 38-84 km/h.
 */
export function generateSampleDragyVbo(): string {
  // Base coordinates around an outdoor karting circuit (e.g., 31.2800 N, 121.1800 E)
  const originLat = 31.2815;
  const originLon = 121.1842;
  const earthR = 6378137;
  const cosLat = Math.cos((originLat * Math.PI) / 180);

  // Control polygon of a realistic outdoor ~740m kart circuit in meters (counter-clockwise)
  // Main straight along bottom (y=0) going East (+x) -> T1 fast right? Let's make a flowing technical track:
  const waypoints: [number, number][] = [
    [-80, 0],     // Start/Finish straight entry
    [85, 0],      // End of main straight -> T1 braking
    [135, 18],    // T1 fast right/left entry? Going CCW: +y is North, so turning North is Left!
    [142, 62],    // T2 exit
    [95, 92],     // T3 hairpin entry
    [72, 70],     // T3 hairpin apex (tight slow corner)
    [88, 122],    // T4 sweeping exit
    [35, 152],    // T5 fast back sweeper
    [-25, 138],   // T6 chicane entry
    [-42, 108],   // T6 chicane right-left
    [-92, 118],   // T7 outer loop
    [-128, 72],   // T8 long hairpin entry
    [-118, 18],   // T8 exit onto main straight
  ];

  // Catmull-Rom closed spline interpolation -> dense track centerline (1000 points)
  const densePts: { x: number; y: number }[] = [];
  const nW = waypoints.length;
  const stepsPerSeg = 60;

  const catmull = (p0: number, p1: number, p2: number, p3: number, t: number) => {
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      0.5 *
      (2 * p1 +
        (-p0 + p2) * t +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
    );
  };

  for (let i = 0; i < nW; i++) {
    const p0 = waypoints[(i - 1 + nW) % nW];
    const p1 = waypoints[i];
    const p2 = waypoints[(i + 1) % nW];
    const p3 = waypoints[(i + 2) % nW];
    for (let k = 0; k < stepsPerSeg; k++) {
      const t = k / stepsPerSeg;
      densePts.push({
        x: catmull(p0[0], p1[0], p2[0], p3[0], t),
        y: catmull(p0[1], p1[1], p2[1], p3[1], t),
      });
    }
  }

  // Arc-length & curvature along centerline
  const M = densePts.length;
  const sArr = new Array<number>(M).fill(0);
  for (let i = 1; i < M; i++) {
    sArr[i] = sArr[i - 1] + Math.hypot(densePts[i].x - densePts[i - 1].x, densePts[i].y - densePts[i - 1].y);
  }
  const totalLen =
    sArr[M - 1] + Math.hypot(densePts[0].x - densePts[M - 1].x, densePts[0].y - densePts[M - 1].y);

  const curvArr = new Array<number>(M).fill(0);
  for (let i = 0; i < M; i++) {
    const a = densePts[(i - 3 + M) % M];
    const b = densePts[i];
    const c = densePts[(i + 3) % M];
    const dx1 = b.x - a.x;
    const dy1 = b.y - a.y;
    const dx2 = c.x - b.x;
    const dy2 = c.y - b.y;
    const d1 = Math.hypot(dx1, dy1) || 1;
    const d2 = Math.hypot(dx2, dy2) || 1;
    const cross = (dx1 * dy2 - dy1 * dx2) / (d1 * d2);
    curvArr[i] = cross / ((d1 + d2) * 0.5);
  }

  // Forward-backward quasi-steady-state speed profile for a 4-stroke competitive kart
  // Max lateral grip ~1.25g, max braking ~0.78g, 4-stroke accel ~0.28g low speed tapering to 0.04g @ 84 km/h
  const buildLapSpeedProfile = (
    gripFactor: number,
    brakeFactor: number,
    coastZoneS?: { start: number; end: number },
    earlyApexS?: { center: number; width: number; shiftM: number }
  ) => {
    const vMaxCap = 23.3; // ~84 km/h
    const v = densePts.map((_, i) => {
      const k = Math.max(0.001, Math.abs(curvArr[i]));
      const cornerCap = Math.sqrt((1.22 * 9.81 * gripFactor) / k);
      return Math.min(vMaxCap, Math.max(9.8, cornerCap));
    });

    // Forward pass (4-stroke acceleration limit)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < M; i++) {
        const next = (i + 1) % M;
        const ds = Math.hypot(densePts[next].x - densePts[i].x, densePts[next].y - densePts[i].y);
        const speedKmh = v[i] * 3.6;
        // 4-stroke torque curve drops linearly with speed
        let maxAccelG = Math.max(0.035, 0.31 * (1 - speedKmh / 94));
        const sHere = sArr[i];
        if (coastZoneS && sHere >= coastZoneS.start && sHere <= coastZoneS.end) {
          maxAccelG = -0.04; // coasting hesitation!
        }
        const vNextMax = Math.sqrt(Math.max(1, v[i] * v[i] + 2 * maxAccelG * 9.81 * ds));
        if (v[next] > vNextMax) v[next] = vNextMax;
      }
      // Backward pass (braking limit)
      for (let i = M - 1; i >= 0; i--) {
        const next = (i + 1) % M;
        const ds = Math.hypot(densePts[next].x - densePts[i].x, densePts[next].y - densePts[i].y);
        const maxDecelG = 0.76 * brakeFactor;
        const vPrevMax = Math.sqrt(Math.max(1, v[i] * v[i] + 2 * maxDecelG * 9.81 * ds));
        const prev = (i - 1 + M) % M;
        if (v[prev] > vPrevMax) v[prev] = vPrevMax;
      }
    }

    // Also compute lateral line offset in meters
    const lineOffsets = densePts.map((_, i) => {
      const sHere = sArr[i];
      let off = Math.sin(sHere * 0.04) * 0.15;
      if (earlyApexS && Math.abs(sHere - earlyApexS.center) < earlyApexS.width) {
        const phase = (sHere - earlyApexS.center) / earlyApexS.width; // -1..1
        // Early apex: dives inside early (-1..0) then washes wide/pinched at exit (0..1)
        off += earlyApexS.shiftM * Math.cos(phase * Math.PI * 0.5) * (phase < 0 ? 1.2 : -0.7);
      }
      return off;
    });

    return { v, lineOffsets };
  };

  // Simulate 5 laps at 10Hz (dt = 0.1s)
  // Lap 1: Outlap / warmup (slower)
  // Lap 2: Coasting + Early Apex mistake in T3/T6 (~47.6s)
  // Lap 3: Personal Best clean lap (~46.7s)
  // Lap 4: Early braking + mid-corner scrub (~47.3s)
  // Lap 5: Strong first half, slight mistake in final hairpin (~47.0s)
  const lapConfigs = [
    { grip: 0.91, brake: 0.88, coast: { start: 190, end: 225 }, earlyApex: undefined },
    { grip: 0.96, brake: 0.94, coast: { start: 430, end: 465 }, earlyApex: { center: 270, width: 32, shiftM: 1.15 } },
    { grip: 1.0, brake: 1.0, coast: undefined, earlyApex: undefined },
    { grip: 0.95, brake: 0.86, coast: { start: 115, end: 145 }, earlyApex: { center: 540, width: 28, shiftM: -0.9 } },
    { grip: 0.985, brake: 0.97, coast: { start: 615, end: 642 }, earlyApex: undefined },
  ];

  // Deterministic pseudo-random noise so sample data is reproducible
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296 - 0.5;
  };

  const rows: string[] = [];
  let t = 0;
  const dt = 0.1; // 10Hz Dragy Pro
  const startUtcSeconds = 14 * 3600 + 22 * 60 + 10; // 14:22:10.00

  const formatVboTime = (secTotal: number) => {
    secTotal = Math.round(secTotal * 100) / 100;
    const h = Math.floor(secTotal / 3600) % 24;
    const m = Math.floor((secTotal % 3600) / 60);
    const s = secTotal % 60;
    return (
      String(h).padStart(2, '0') +
      String(m).padStart(2, '0') +
      s.toFixed(2).padStart(5, '0')
    );
  };

  const sampleAtArc = (sTarget: number, arr: number[]) => {
    const sMod = ((sTarget % totalLen) + totalLen) % totalLen;
    let idx = 0;
    while (idx < M - 1 && sArr[idx + 1] < sMod) idx++;
    const next = (idx + 1) % M;
    const s0 = sArr[idx];
    const s1 = next === 0 ? totalLen : sArr[next];
    const u = s1 > s0 ? (sMod - s0) / (s1 - s0) : 0;
    return arr[idx] + (arr[next] - arr[idx]) * u;
  };

  const samplePosAtArc = (sTarget: number, lineOff: number) => {
    const sMod = ((sTarget % totalLen) + totalLen) % totalLen;
    let idx = 0;
    while (idx < M - 1 && sArr[idx + 1] < sMod) idx++;
    const next = (idx + 1) % M;
    const s0 = sArr[idx];
    const s1 = next === 0 ? totalLen : sArr[next];
    const u = s1 > s0 ? (sMod - s0) / (s1 - s0) : 0;
    const bx = densePts[idx].x + (densePts[next].x - densePts[idx].x) * u;
    const by = densePts[idx].y + (densePts[next].y - densePts[idx].y) * u;
    const tx = densePts[next].x - densePts[idx].x;
    const ty = densePts[next].y - densePts[idx].y;
    const tLen = Math.hypot(tx, ty) || 1;
    const nx = -ty / tLen;
    const ny = tx / tLen;
    return {
      x: bx + nx * lineOff,
      y: by + ny * lineOff,
      heading: ((Math.atan2(tx, ty) * 180) / Math.PI + 360) % 360,
    };
  };

  // Start ~45m before Start/Finish so Lap 1 crossing is cleanly captured
  let currentS = totalLen - 45;
  let lapIdx = 0;
  let totalTraveled = 0;
  const targetTotalDist = totalLen * 5 + 90;

  const lapProfiles = lapConfigs.map((cfg) =>
    buildLapSpeedProfile(cfg.grip, cfg.brake, cfg.coast, cfg.earlyApex)
  );

  while (totalTraveled < targetTotalDist) {
    lapIdx = Math.min(lapProfiles.length - 1, Math.floor(totalTraveled / totalLen));
    const prof = lapProfiles[lapIdx];

    const vMs = sampleAtArc(currentS, prof.v);
    const offM = sampleAtArc(currentS, prof.lineOffsets);
    const pos = samplePosAtArc(currentS, offM);

    // Add realistic 10Hz consumer/sports GPS jitter (~0.08m position noise, ~0.25 km/h speed noise)
    const noisyX = pos.x + rand() * 0.14;
    const noisyY = pos.y + rand() * 0.14;
    const noisyVelKmh = Math.max(0, vMs * 3.6 + rand() * 0.35);

    const lat = originLat + (noisyY / earthR) * (180 / Math.PI);
    const lon = originLon + (noisyX / (earthR * cosLat)) * (180 / Math.PI);

    // Encode in Racelogic VBO total arc-minutes convention (lat * 60, East is negative -> -lon * 60)
    const vboLat = (lat * 60).toFixed(6);
    const vboLon = (-lon * 60).toFixed(6);
    const timeStr = formatVboTime(startUtcSeconds + t);
    const velStr = noisyVelKmh.toFixed(3).padStart(7, '0');
    const headStr = pos.heading.toFixed(2).padStart(6, '0');
    const altStr = '+00018.4';

    rows.push(`014 ${timeStr} ${vboLat} ${vboLon} ${velStr} ${headStr} ${altStr}`);

    const ds = vMs * dt;
    currentS += ds;
    totalTraveled += ds;
    t += dt;
  }

  return [
    'File created on 17/12/2026 @ 14:22',
    '[header]',
    'satellites',
    'time',
    'latitude',
    'longitude',
    'velocity kmh',
    'heading',
    'height',
    '',
    '[channel units]',
    'kmh',
    '',
    '[comments]',
    'Generated by dragy Pro (Sample Outdoor 4-Stroke Karting Session @ 10Hz)',
    'Kart Class: 4-Stroke Competitive Sprint (Outdoor)',
    '',
    '[column names]',
    'sats time lat long velocity heading height',
    '',
    '[data]',
    ...rows,
  ].join('\n');
}
