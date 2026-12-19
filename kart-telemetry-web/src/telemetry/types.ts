import type { TrackModel } from './trackModel';
import type { RaceReview, ModelEvidence } from './raceReview';
import type { VehicleDynamicsModel } from './vehicleDynamics';
import type { FullLapOptimalLine } from './fullLapLineSolver';
export type VboCoordFormat = 'auto' | 'racelogic_minutes' | 'ddmm' | 'decimal_deg';

export const SIM_LAP_NUMBER = -1;

export type DriverState = 'throttle' | 'braking' | 'coasting' | 'scrub' | 'cruise';

export interface ParseOptions {
  coordFormat: VboCoordFormat;
  invertLongitude: boolean;
}

export interface RawGpsSample {
  /** Elapsed time in seconds from start of log */
  time: number;
  /** Original UTC time-of-day in seconds (HHMMSS.SS -> seconds) */
  utcSeconds: number;
  /** Latitude in standard decimal degrees (North +, South -) */
  lat: number;
  /** Longitude in standard decimal degrees (East +, West -) */
  lon: number;
  /** Speed in km/h (from Doppler velocity channel if available, else NaN) */
  velocityKmh: number;
  /** Heading in degrees (0-360) */
  heading: number;
  /** Altitude in meters */
  height: number;
  /** Satellite count */
  sats: number;
}

export interface LogQuality {
  duplicateTimes: number;
  gapCount: number;
  maxIntervalSec: number;
  jitterPct: number;
  speedMismatchPct: number | null;
  derivedSpeedPoints: number;
  warnings: string[];
}

export interface ParsedLog {
  quality: LogQuality;
  sourceName: string;
  format: 'vbo' | 'csv' | 'gpx';
  sampleRateHz: number;
  detectedCoordFormat: Exclude<VboCoordFormat, 'auto'>;
  comments: string[];
  samples: RawGpsSample[];
}

export interface ProcessedSample extends RawGpsSample {
  index: number;
  /** Local metric East coordinate in meters */
  x: number;
  /** Local metric North coordinate in meters */
  y: number;
  /** Smoothed speed in m/s */
  speedMs: number;
  /** Smoothed speed in km/h */
  speedKmh: number;
  /** Longitudinal acceleration in g (+ accel, - braking) */
  longG: number;
  /** Lateral acceleration in g (+ left turn, - right turn) */
  latG: number;
  /** Signed path curvature (1/m) */
  curvature: number;
  /** Turn radius in meters (clamped up to 9999) */
  radiusM: number;
  /** Cumulative session distance in meters */
  sessionDist: number;
  /** Inferred throttle intensity 0..100 (%) */
  inferredThrottle: number;
  /** Inferred brake intensity 0..100 (%) */
  inferredBrake: number;
  /** Inferred driver state */
  driverState: DriverState;
}

export interface StartFinishLine {
  p1: { x: number; y: number };
  p2: { x: number; y: number };
  center: { x: number; y: number };
  direction: { dx: number; dy: number };
}

export interface LapData {
  lapNumber: number;
  /** Optional source tag when comparing cross-session external VBO or simulated limit lap */
  sessionTag?: 'current' | 'external_ref' | 'simulated';
  startTime: number;
  endTime: number;
  lapTime: number;
  distanceM: number;
  maxSpeedKmh: number;
  minSpeedKmh: number;
  avgSpeedKmh: number;
  maxLatG: number;
  maxBrakeG: number;
  maxAccelG: number;
  coastingSeconds: number;
  coastingRatio: number;
  isValidFlyingLap: boolean;
  samples: ProcessedSample[];
}

export interface AlignedPoint {
  /** Distance along reference lap (m) */
  s: number;
  /** Reference lap properties at s */
  refTime: number;
  refX: number;
  refY: number;
  refSpeedKmh: number;
  refLongG: number;
  refLatG: number;
  /** Geometry and model inputs stay on the current session PB. */
  pbDistance: number;
  trackCurvature: number;
  trackLatG: number;
  trackSpeedKmh: number;
  refThrottle: number;
  refBrake: number;
  refState: DriverState;
  /** Target lap properties at s */
  targetTime: number;
  targetX: number;
  targetY: number;
  targetSpeedKmh: number;
  targetLongG: number;
  targetLatG: number;
  targetThrottle: number;
  targetBrake: number;
  targetState: DriverState;
  /** Physics-limit simulated ideal speed at s (km/h) */
  idealSpeedKmh: number;
  /** Physics-limit simulated cumulative elapsed time at s (s) */
  idealTime: number;
  /** Delta-T in seconds: > 0 means target is slower (losing time), < 0 means faster */
  deltaT: number;
  /** Speed diff (target - ref) in km/h */
  speedDiffKmh: number;
  /** Signed lateral offset from reference line in meters (+ left, - right) */
  lateralOffsetM: number;
}

export interface CornerSegment {
  id: string;
  name: string;
  direction: 'left' | 'right' | 'chicane';
  entryS: number;
  apexS: number;
  exitS: number;
  /** Time lost (+) or gained (-) in this corner vs reference lap in seconds */
  deltaSeconds: number;
  refMinSpeedKmh: number;
  targetMinSpeedKmh: number;
  refExitSpeedKmh: number;
  targetExitSpeedKmh: number;
  refEntrySpeedKmh: number;
  targetEntrySpeedKmh: number;
  /** Positive means target braked later (closer to apex), negative means braked earlier */
  brakePointDiffM: number;
  /** Positive means target got back on throttle later after apex */
  throttlePickupDiffM: number;
  /** Average lateral offset near apex (+ left, - right relative to ref line) */
  apexLineOffsetM: number;
  targetCoastingSeconds: number;
  refCoastingSeconds: number;
  targetMaxLatG: number;
  refMaxLatG: number;
  /** Best time across all valid laps in this segment */
  bestSegmentTime: number;
  bestSegmentLapNumber: number;
  /** Physics-limit corner analytics (works even for single lap / slow session!) */
  idealMinSpeedKmh: number;
  idealExitSpeedKmh: number;
  /** Estimated seconds that can be gained in this corner by reaching session physical grip/brake limit */
  physicsPotentialSec: number;
  /** Percentage of session proven peak lateral grip used in this corner (0..100+) */
  gripUtilizationPct: number;
  /** Percentage of session proven peak braking G used entering this corner (0..100+) */
  brakeUtilizationPct: number;
  /** Ratio of post-apex peak curvature vs pre-apex curvature (>1.25 suggests early-apex pinch) */
  lineAsymmetryRatio: number;
  /** Target corner rating vs physics limit */
  paceRating: 'at_limit' | 'good' | 'moderate_loss' | 'slow_corner';
}

export interface CoachingInsight {
  id: string;
  cornerId: string;
  cornerName: string;
  severity: 'high' | 'medium' | 'low' | 'positive';
  category:
    | 'braking'
    | 'coasting'
    | 'line'
    | 'apex_speed'
    | 'exit'
    | 'scrub'
    | 'consistency'
    | 'physics_limit';
  timeImpactSec: number;
  title: string;
  detail: string;
  actionTip: string;
}

export interface SessionAnalytics {
  track: TrackModel;
  trackResidualM: number | null;
  review: RaceReview;
  evidence: ModelEvidence;
  sourceName: string;
  externalRefSourceName?: string | null;
  quality: LogQuality;
  externalResidualM: number | null;
  bestLapNumber: number;
  gripSource: string;
  brakeSource: string;
  sampleRateHz: number;
  detectedCoordFormat: Exclude<VboCoordFormat, 'auto'>;
  originLat: number;
  originLon: number;
  allSamples: ProcessedSample[];
  startFinishLine: StartFinishLine;
  laps: LapData[];
  simulatedLap: LapData;
  referenceLapNumber: number;
  targetLapNumber: number;
  theoreticalBestLapTime: number;
  physicsLimitLapTime: number;
  sessionGripLimitG: number;
  sessionBrakeLimitG: number;
  vehicleModel: VehicleDynamicsModel;
  /** Unified 360° pure-GPS-envelope optimal racing line solved with solveUnifiedKartDynamics */
  fullLapLine?: FullLapOptimalLine | null;
  alignedPoints: AlignedPoint[];
  corners: CornerSegment[];
  insights: CoachingInsight[];
  maxObservedAccelEnvelope: { speedKmh: number; maxLongG: number }[];
}
