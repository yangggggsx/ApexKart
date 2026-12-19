import type { CornerSegment, LapData, SessionAnalytics } from './types';

export type InstabilityCategory = 'braking' | 'apex' | 'line' | 'exit' | 'consistent';

export interface LapCornerMetrics {
  lapNumber: number;
  durationSec: number;
  lossToBestSec: number;
  brakePointS: number | null;
  entrySpeedKmh: number;
  apexMinSpeedKmh: number;
  apexOffsetM: number;
  exitSpeedKmh: number;
  coastingSec: number;
  /** 0 = fastest lap in this corner, 1 = slowest lap in this corner */
  pace01: number;
  /** Uniformly sampled speed trace (km/h) across [windowStartS, windowEndS] */
  speedCurve: number[];
}

export interface InstabilityCause {
  category: InstabilityCategory;
  tag: string;
  title: string;
  evidence: string;
  actionTip: string;
  /** Pearson correlation r between this metric and corner time loss (0..1) */
  correlation: number;
  /** Fast-group vs slow-group measured spread in physical units */
  impactScore: number;
}

export interface CornerStabilityDiagnosis {
  corner: CornerSegment;
  windowStartS: number;
  windowEndS: number;
  gridS: number[];
  /** Unified ODE AI limit speed curve sampled on gridS */
  aiSpeedCurve: number[];
  laps: LapCornerMetrics[];
  bestLapNumber: number;
  worstLapNumber: number;
  bestDurationSec: number;
  worstDurationSec: number;
  meanLossSec: number;
  sigmaSec: number;
  rangeSec: number;
  /** 0..100 stability score (100 = metronomic) */
  stabilityScore: number;
  grade: '极稳' | '较稳' | '波动明显' | '重点攻坚';
  primaryCause: InstabilityCause;
  causes: InstabilityCause[];
  /** Summary metrics for fast-group vs slow-group comparison */
  fastVsSlow: {
    fastAvgBrakeS: number | null;
    slowAvgBrakeS: number | null;
    fastAvgApexKmh: number;
    slowAvgApexKmh: number;
    fastAvgExitKmh: number;
    slowAvgExitKmh: number;
    fastAvgCoastSec: number;
    slowAvgCoastSec: number;
    apexOffsetStdM: number;
    brakePointStdM: number | null;
  };
}

export interface SessionStabilityReport {
  validLapNumbers: number[];
  corners: CornerStabilityDiagnosis[];
  /** Corners ordered from highest volatility (most unstable) to most consistent */
  rankedByVolatility: CornerStabilityDiagnosis[];
  totalMeanLossSec: number;
  overallStabilityScore: number;
  headline: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  let s = 0;
  for (const v of arr) s += v;
  return s / arr.length;
}

function stdDev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  let sumSq = 0;
  for (const v of arr) sumSq += (v - m) * (v - m);
  return Math.sqrt(sumSq / arr.length);
}

function pearsonR(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;
  const mx = mean(xs.slice(0, n));
  const my = mean(ys.slice(0, n));
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 1e-9 ? clamp(num / den, -1, 1) : 0;
}

/**
 * Project a single valid lap onto the dense PB spine within a corner window, returning
 * exact per-station speed, time, longG, and signed lateral offset.
 */
function sampleLapOnCornerGrid(
  lap: LapData,
  spinePts: { s: number; x: number; y: number; nx: number; ny: number }[],
) {
  const pts = lap.samples;
  const m = spinePts.length;
  if (pts.length < 10 || m < 4) return null;

  const speeds = new Array<number>(m);
  const times = new Array<number>(m);
  const longGs = new Array<number>(m);
  const offsets = new Array<number>(m);

  // Find global closest sample for the first grid station
  let cursor = 0;
  let bestD2 = Infinity;
  for (let idx = 0; idx < pts.length; idx++) {
    const d2 = (pts[idx].x - spinePts[0].x) ** 2 + (pts[idx].y - spinePts[0].y) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      cursor = idx;
    }
  }
  if (bestD2 > 144) return null;

  for (let i = 0; i < m; i++) {
    const sp = spinePts[i];
    let idxBest = cursor;
    let d2Best = Infinity;
    const win = i === 0 ? 6 : 24;
    for (let step = -4; step <= win; step++) {
      const idx = clamp(cursor + step, 0, pts.length - 1);
      const d2 = (pts[idx].x - sp.x) ** 2 + (pts[idx].y - sp.y) ** 2;
      if (d2 < d2Best) {
        d2Best = d2;
        idxBest = idx;
      }
    }
    if (d2Best > 100) {
      // Fallback global search in case lap wrapped or jumped
      for (let idx = 0; idx < pts.length; idx++) {
        const d2 = (pts[idx].x - sp.x) ** 2 + (pts[idx].y - sp.y) ** 2;
        if (d2 < d2Best) {
          d2Best = d2;
          idxBest = idx;
        }
      }
    }
    cursor = idxBest;
    const p = pts[idxBest];
    // Interpolate gently along segment to eliminate 10Hz quantization jitter in corner time
    const prevIdx = Math.max(0, idxBest - 1);
    const nextIdx = Math.min(pts.length - 1, idxBest + 1);
    let interpT = p.time;
    let interpV = p.speedKmh;
    let interpLongG = p.longG;
    let interpX = p.x;
    let interpY = p.y;

    const segA = pts[prevIdx];
    const segB = pts[nextIdx];
    const dx = segB.x - segA.x;
    const dy = segB.y - segA.y;
    const len2 = dx * dx + dy * dy;
    if (len2 > 1e-4) {
      const u = clamp(((sp.x - segA.x) * dx + (sp.y - segA.y) * dy) / len2, 0, 1);
      interpT = segA.time + (segB.time - segA.time) * u;
      interpV = segA.speedKmh + (segB.speedKmh - segA.speedKmh) * u;
      interpLongG = segA.longG + (segB.longG - segA.longG) * u;
      interpX = segA.x + dx * u;
      interpY = segA.y + dy * u;
    }

    speeds[i] = interpV;
    times[i] = interpT;
    longGs[i] = interpLongG;
    offsets[i] = (interpX - sp.x) * sp.nx + (interpY - sp.y) * sp.ny;
  }

  // Verify monotonic time across the corner window (rejects laps wrapping over start-finish improperly)
  const totalDt = times[m - 1] - times[0];
  if (!Number.isFinite(totalDt) || totalDt <= 0.2 || totalDt > 35) return null;

  return { speeds, times, longGs, offsets };
}

/**
 * Analyze multi-lap cross-curve stability across every corner in the session,
 * identifying which corners are most volatile and diagnosing exact physical root causes
 * (braking point drift, apex speed/coasting, line scatter, or exit throttle pickup).
 */
export function buildSessionStabilityReport(session: SessionAnalytics): SessionStabilityReport {
  const validLaps = session.laps.filter(
    (l) => l.isValidFlyingLap && l.sessionTag !== 'simulated' && l.sessionTag !== 'external_ref',
  );
  const validLapNumbers = validLaps.map((l) => l.lapNumber);
  const aligned = session.alignedPoints;
  const n = aligned.length;
  const totalS = n > 0 ? aligned[n - 1].s : 0;

  // Build PB-anchored spine coordinates for accurate lateral-offset measurement
  const pbLap = session.laps.find((l) => l.lapNumber === session.bestLapNumber);
  const fullPts = session.fullLapLine?.points;
  const getSpineXY = (i: number) => {
    if (fullPts && fullPts.length === n) {
      // Recover PB spine by subtracting offsetM along normal, or fallback to aligned refX/refY
      return { x: aligned[i].refX, y: aligned[i].refY };
    }
    return { x: aligned[i].refX, y: aligned[i].refY };
  };
  void pbLap;

  const corners: CornerStabilityDiagnosis[] = [];

  for (const corner of session.corners) {
    const windowStartS = Math.max(0, corner.entryS - 20);
    const windowEndS = Math.min(totalS, corner.exitS + 20);
    const GRID_N = 56;
    const gridS: number[] = [];
    const spinePts: { s: number; x: number; y: number; nx: number; ny: number }[] = [];
    const aiSpeedCurve: number[] = [];

    for (let k = 0; k < GRID_N; k++) {
      const sVal = windowStartS + ((windowEndS - windowStartS) * k) / (GRID_N - 1);
      gridS.push(sVal);
      // Binary search nearest aligned point
      let lo = 0;
      let hi = n - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (aligned[mid].s <= sVal) lo = mid;
        else hi = mid;
      }
      const pA = aligned[lo];
      const pB = aligned[hi];
      const span = Math.max(1e-4, pB.s - pA.s);
      const u = clamp((sVal - pA.s) / span, 0, 1);
      const xyA = getSpineXY(lo);
      const xyB = getSpineXY(hi);
      const x = xyA.x + (xyB.x - xyA.x) * u;
      const y = xyA.y + (xyB.y - xyA.y) * u;

      const pPrev = aligned[Math.max(0, lo - 2)];
      const pNext = aligned[Math.min(n - 1, hi + 2)];
      const dx = pNext.refX - pPrev.refX;
      const dy = pNext.refY - pPrev.refY;
      const len = Math.hypot(dx, dy) || 1;
      spinePts.push({ s: sVal, x, y, nx: -dy / len, ny: dx / len });

      const aiSpd = pA.idealSpeedKmh + (pB.idealSpeedKmh - pA.idealSpeedKmh) * u;
      aiSpeedCurve.push(aiSpd);
    }

    // Find grid indices corresponding to corner entry, apex, exit
    let idxEntry = 0;
    let idxApex = Math.floor(GRID_N / 2);
    let idxExit = GRID_N - 1;
    for (let k = 0; k < GRID_N; k++) {
      if (Math.abs(gridS[k] - corner.entryS) < Math.abs(gridS[idxEntry] - corner.entryS)) idxEntry = k;
      if (Math.abs(gridS[k] - corner.apexS) < Math.abs(gridS[idxApex] - corner.apexS)) idxApex = k;
      if (Math.abs(gridS[k] - corner.exitS) < Math.abs(gridS[idxExit] - corner.exitS)) idxExit = k;
    }
    const turnSign = corner.direction === 'left' ? 1 : -1;

    // Cross-reference RaceReview exact corner times when available so matrix numbers match 1:1
    const reviewTurn = session.review.turns.find((t) => t.id === corner.id);
    const reviewTimeByLap = new Map<number, number>();
    if (reviewTurn) {
      for (const t of reviewTurn.times) reviewTimeByLap.set(t.lapNumber, t.seconds);
    }

    const lapMetrics: LapCornerMetrics[] = [];
    for (const lap of validLaps) {
      const sampled = sampleLapOnCornerGrid(lap, spinePts);
      if (!sampled) continue;

      const exactDur =
        reviewTimeByLap.get(lap.lapNumber) ??
        Math.max(0.2, sampled.times[idxExit] - sampled.times[idxEntry]);

      // Entry / Apex / Exit speeds
      const entrySpeedKmh = sampled.speeds[idxEntry];
      const exitSpeedKmh = sampled.speeds[idxExit];
      let apexMinSpeedKmh = Infinity;
      let minIdx = idxApex;
      for (let k = idxEntry; k <= idxExit; k++) {
        if (sampled.speeds[k] < apexMinSpeedKmh) {
          apexMinSpeedKmh = sampled.speeds[k];
          minIdx = k;
        }
      }
      const apexOffsetM = sampled.offsets[minIdx] * turnSign;

      // Braking initiation point: first station before minIdx where sustained braking (longG < -0.22) starts
      let brakePointS: number | null = null;
      for (let k = 0; k < minIdx; k++) {
        if (sampled.longGs[k] < -0.22) {
          brakePointS = gridS[k];
          break;
        }
      }

      // Coasting time between entry and exit (|longG| < 0.08 while well below top speed)
      const topLimit = Math.max(50, session.vehicleModel.topSpeedKmh * 0.9);
      let coastingSec = 0;
      for (let k = Math.max(1, idxEntry); k <= idxExit; k++) {
        if (Math.abs(sampled.longGs[k]) < 0.08 && sampled.speeds[k] < topLimit) {
          coastingSec += Math.max(0, sampled.times[k] - sampled.times[k - 1]);
        }
      }

      lapMetrics.push({
        lapNumber: lap.lapNumber,
        durationSec: exactDur,
        lossToBestSec: 0,
        brakePointS,
        entrySpeedKmh,
        apexMinSpeedKmh,
        apexOffsetM,
        exitSpeedKmh,
        coastingSec,
        pace01: 0,
        speedCurve: sampled.speeds,
      });
    }

    if (lapMetrics.length === 0) continue;

    // Sort copy by duration to rank fast vs slow laps cleanly
    const byFast = [...lapMetrics].sort((a, b) => a.durationSec - b.durationSec);
    const best = byFast[0];
    const worst = byFast[byFast.length - 1];
    const rangeSec = Math.max(0, worst.durationSec - best.durationSec);
    for (const lm of lapMetrics) {
      lm.lossToBestSec = Math.max(0, lm.durationSec - best.durationSec);
      lm.pace01 = rangeSec > 0.005 ? clamp(lm.lossToBestSec / rangeSec, 0, 1) : 0;
    }

    const durs = lapMetrics.map((l) => l.durationSec);
    const sigmaSec = reviewTurn?.sigma ?? stdDev(durs);
    const meanLossSec = reviewTurn?.meanLoss ?? mean(lapMetrics.map((l) => l.lossToBestSec));

    // Fast 35% vs Slow 35% group analysis (at least 1 lap per group)
    const groupSize = Math.max(1, Math.round(byFast.length * 0.35));
    const fastGroup = byFast.slice(0, groupSize);
    const slowGroup = byFast.slice(byFast.length - groupSize);

    const fastBrakes = fastGroup.map((l) => l.brakePointS).filter((v): v is number => v !== null);
    const slowBrakes = slowGroup.map((l) => l.brakePointS).filter((v): v is number => v !== null);
    const allBrakes = lapMetrics.filter((l) => l.brakePointS !== null);
    const fastAvgBrakeS = fastBrakes.length > 0 ? mean(fastBrakes) : null;
    const slowAvgBrakeS = slowBrakes.length > 0 ? mean(slowBrakes) : null;
    const brakePointStdM =
      allBrakes.length >= 3 ? stdDev(allBrakes.map((l) => l.brakePointS as number)) : null;

    const fastAvgApexKmh = mean(fastGroup.map((l) => l.apexMinSpeedKmh));
    const slowAvgApexKmh = mean(slowGroup.map((l) => l.apexMinSpeedKmh));
    const fastAvgExitKmh = mean(fastGroup.map((l) => l.exitSpeedKmh));
    const slowAvgExitKmh = mean(slowGroup.map((l) => l.exitSpeedKmh));
    const fastAvgCoastSec = mean(fastGroup.map((l) => l.coastingSec));
    const slowAvgCoastSec = mean(slowGroup.map((l) => l.coastingSec));
    const fastAvgOffset = mean(fastGroup.map((l) => l.apexOffsetM));
    const slowAvgOffset = mean(slowGroup.map((l) => l.apexOffsetM));
    const apexOffsetStdM = stdDev(lapMetrics.map((l) => l.apexOffsetM));

    // Compute cross-lap correlations with corner time loss
    const causes: InstabilityCause[] = [];

    // 1. Braking point consistency
    if (allBrakes.length >= 3 && brakePointStdM !== null) {
      const rBrake = Math.abs(
        pearsonR(
          allBrakes.map((l) => l.brakePointS as number),
          allBrakes.map((l) => l.durationSec),
        ),
      );
      const brakeShiftM =
        fastAvgBrakeS !== null && slowAvgBrakeS !== null ? slowAvgBrakeS - fastAvgBrakeS : 0;
      if (brakePointStdM >= 2.2 || Math.abs(brakeShiftM) >= 3.0) {
        const earlyOrLate = brakeShiftM < 0 ? `提前 ${Math.abs(brakeShiftM).toFixed(1)}m` : `延后 ${Math.abs(brakeShiftM).toFixed(1)}m`;
        const score = (0.35 + 0.65 * rBrake) * clamp(brakePointStdM / 5.0, 0.2, 1.5);
        causes.push({
          category: 'braking',
          tag: '刹车点漂移',
          title: `入弯刹车点离散 ±${brakePointStdM.toFixed(1)}m（慢圈平均${earlyOrLate}）`,
          evidence: `最快组与最慢组刹车起始点相差 ${Math.abs(brakeShiftM).toFixed(1)}m，与本弯耗时波动相关性 r=${rBrake.toFixed(2)}。`,
          actionTip:
            brakeShiftM < 0
              ? `盯死快圈 L${best.lapNumber} 的入弯路边参照物，避免心理保守提前松油早刹，把刹车点离散压进 2m 内。`
              : `慢圈刹车过晚导致入弯顶不住线；宁可按 L${best.lapNumber} 的参考点提前 1–2m 稳刹，换更早的弯心回正开油。`,
          correlation: rBrake,
          impactScore: score,
        });
      }
    }

    // 2. Apex speed & coasting consistency
    const apexDropKmh = fastAvgApexKmh - slowAvgApexKmh;
    const coastIncrease = slowAvgCoastSec - fastAvgCoastSec;
    const rApex = Math.abs(
      pearsonR(
        lapMetrics.map((l) => -l.apexMinSpeedKmh),
        durs,
      ),
    );
    if (apexDropKmh >= 1.0 || coastIncrease >= 0.15) {
      const score =
        (0.35 + 0.65 * rApex) *
        clamp(apexDropKmh / 3.5 + Math.max(0, coastIncrease) * 1.2, 0.2, 1.6);
      causes.push({
        category: 'apex',
        tag: '弯心带速起伏',
        title: `慢圈弯心最低速低 ${apexDropKmh.toFixed(1)} km/h${coastIncrease >= 0.12 ? ` · 多滑行 ${coastIncrease.toFixed(2)}s` : ''}`,
        evidence: `最快组弯心均值 ${fastAvgApexKmh.toFixed(1)} km/h vs 最慢组 ${slowAvgApexKmh.toFixed(1)} km/h（r=${rApex.toFixed(2)}）。`,
        actionTip:
          coastIncrease >= 0.12
            ? '刹车释放后不要长时间空油滑行，松刹瞬间顺势转入柔和稳油，把弯心谷底托住。'
            : `保持 L${best.lapNumber} 的循迹释刹节奏，避免在弯心前过度刹死，让 270cc 发动机转速不掉出动力带。`,
        correlation: rApex,
        impactScore: score,
      });
    }

    // 3. Lateral racing-line scatter
    const lineDiffM = slowAvgOffset - fastAvgOffset;
    const rLine = Math.abs(
      pearsonR(
        lapMetrics.map((l) => Math.abs(l.apexOffsetM - fastAvgOffset)),
        durs,
      ),
    );
    if (apexOffsetStdM >= 0.35 || Math.abs(lineDiffM) >= 0.45) {
      const dirWord = lineDiffM > 0 ? `偏内 ${Math.abs(lineDiffM).toFixed(1)}m` : `偏外 ${Math.abs(lineDiffM).toFixed(1)}m`;
      const score = (0.35 + 0.65 * rLine) * clamp(apexOffsetStdM / 0.85, 0.2, 1.5);
      causes.push({
        category: 'line',
        tag: '走线不统一',
        title: `多圈弯心横向离散 ±${apexOffsetStdM.toFixed(2)}m（慢圈平均${dirWord}）`,
        evidence: `各圈过弯心位置未固定在 L${best.lapNumber} 的同一轨迹槽内，走线偏移与单弯掉速相关性 r=${rLine.toFixed(2)}。`,
        actionTip:
          lineDiffM > 0
            ? '慢圈过早贴内抢弯心导致出弯角度偏死；固定外切入弯视线，把每圈弯心锁定在同一块路肩上。'
            : '慢圈弯心抓不住内侧路肩、推头偏外；先确保入弯降速充分，再贴紧 L' + best.lapNumber + ' 的内侧弯心点。',
        correlation: rLine,
        impactScore: score,
      });
    }

    // 4. Exit throttle pickup & acceleration consistency
    const exitDropKmh = fastAvgExitKmh - slowAvgExitKmh;
    const rExit = Math.abs(
      pearsonR(
        lapMetrics.map((l) => -l.exitSpeedKmh),
        durs,
      ),
    );
    if (exitDropKmh >= 1.0) {
      const score = (0.35 + 0.65 * rExit) * clamp(exitDropKmh / 3.5, 0.2, 1.5);
      causes.push({
        category: 'exit',
        tag: '出弯开油起伏',
        title: `出弯车速相差 ${exitDropKmh.toFixed(1)} km/h（快组 ${fastAvgExitKmh.toFixed(1)} vs 慢组 ${slowAvgExitKmh.toFixed(1)}）`,
        evidence: `出弯开油时机与离合咬合节奏不统一，出弯速度差与本弯损失相关性 r=${rExit.toFixed(2)}。`,
        actionTip: '在弯心一过车头刚指向出弯点时就果断回正方向给满油，减少硬后轴拖拽，把出弯速度稳定锁在快圈水平。',
        correlation: rExit,
        impactScore: score,
      });
    }

    causes.sort((a, b) => b.impactScore - a.impactScore);

    const stabilityScore = Math.round(clamp(100 - sigmaSec * 240 - meanLossSec * 70, 20, 100));
    const grade: CornerStabilityDiagnosis['grade'] =
      sigmaSec <= 0.045 && meanLossSec <= 0.06
        ? '极稳'
        : sigmaSec <= 0.085 && meanLossSec <= 0.12
          ? '较稳'
          : sigmaSec <= 0.14
            ? '波动明显'
            : '重点攻坚';

    const primaryCause: InstabilityCause =
      causes.length > 0 && (sigmaSec > 0.045 || rangeSec > 0.12)
        ? causes[0]
        : {
            category: 'consistent',
            tag: '发挥稳定',
            title: `本弯各圈节奏非常一致（波动 σ=${sigmaSec.toFixed(3)}s）`,
            evidence: `最快 L${best.lapNumber} 与最慢 L${worst.lapNumber} 仅差 ${rangeSec.toFixed(2)}s，刹车点、走线与出弯速度复现度高。`,
            actionTip: '本弯稳定性已达标，下一步可在「走线实验室」对照 AI 最优线探索更高的单弯物理上限。',
            correlation: 0,
            impactScore: 0,
          };

    corners.push({
      corner,
      windowStartS,
      windowEndS,
      gridS,
      aiSpeedCurve,
      laps: lapMetrics,
      bestLapNumber: best.lapNumber,
      worstLapNumber: worst.lapNumber,
      bestDurationSec: best.durationSec,
      worstDurationSec: worst.durationSec,
      meanLossSec,
      sigmaSec,
      rangeSec,
      stabilityScore,
      grade,
      primaryCause,
      causes: causes.length > 0 ? causes.slice(0, 3) : [primaryCause],
      fastVsSlow: {
        fastAvgBrakeS,
        slowAvgBrakeS,
        fastAvgApexKmh,
        slowAvgApexKmh,
        fastAvgExitKmh,
        slowAvgExitKmh,
        fastAvgCoastSec,
        slowAvgCoastSec,
        apexOffsetStdM,
        brakePointStdM,
      },
    });
  }

  const rankedByVolatility = [...corners].sort(
    (a, b) => b.sigmaSec * 1.4 + b.meanLossSec - (a.sigmaSec * 1.4 + a.meanLossSec),
  );
  const totalMeanLossSec = corners.reduce((acc, c) => acc + c.meanLossSec, 0);
  const overallStabilityScore =
    corners.length > 0 ? Math.round(mean(corners.map((c) => c.stabilityScore))) : 100;

  const top1 = rankedByVolatility[0];
  const top2 = rankedByVolatility[1];
  const headline =
    !top1 || validLaps.length < 2
      ? '当前有效圈数不足 2 圈，跑满 3 圈以上即可自动生成多圈稳定性 AI 根因诊断。'
      : top1.sigmaSec <= 0.05
        ? `本节 ${validLaps.length} 圈整体发挥非常稳定（稳定度 ${overallStabilityScore}/100），可重点转入走线实验室挖掘绝对速度极限。`
        : `最不稳定弯道：${top1.corner.id}（σ=${top1.sigmaSec.toFixed(2)}s · ${top1.primaryCause.tag}）${
            top2 && top2.sigmaSec > 0.06
              ? `、${top2.corner.id}（σ=${top2.sigmaSec.toFixed(2)}s · ${top2.primaryCause.tag}）`
              : ''
          }；仅把各弯稳定复现到个人最好水平，全圈均值即可追回 ${totalMeanLossSec.toFixed(2)}s。`;

  return {
    validLapNumbers,
    corners,
    rankedByVolatility,
    totalMeanLossSec,
    overallStabilityScore,
    headline,
  };
}
