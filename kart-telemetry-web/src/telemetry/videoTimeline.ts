import type { LapData } from './types';

// External references have their own clock and cannot index current footage.
export function videoLaps(laps: LapData[]) {
  return laps.filter((l) => l.sessionTag !== 'external_ref' && l.isValidFlyingLap);
}

export function currentLapAt(laps: LapData[], time: number) {
  return videoLaps(laps).find((l) => time >= l.startTime && time < l.endTime) ?? null;
}
