import * as THREE from 'three';

export type ArmId = 'main' | 'left' | 'right';
export type SegmentKind = 'straight' | 'curve' | 'fork' | 'glider';

export interface PipeOffset {
  x: number;
  y: number;
  angle: number;
  normalX: number;
  normalY: number;
}

export interface TrackFrame {
  s: number;
  arm: ArmId;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  bank: number;
  curvature: number;
  slope: number;
  halfWidth: number;
  pipeRadius: number;
  hasFloor: boolean;
  segmentKind: SegmentKind;
  segmentIndex: number;
  inFork: boolean;
  riskArm: 'left' | 'right' | null;
  inGlider: boolean;
  isRamp: boolean;
  isLandingPad: boolean;
  gapProgress: number;
}

export interface TrackSegment {
  index: number;
  kind: SegmentKind;
  startS: number;
  endS: number;
  length: number;
  startYaw: number;
  endYaw: number;
  startSlope: number;
  endSlope: number;
  startBank: number;
  endBank: number;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  riskArm?: 'left' | 'right';
  forkSpread?: number;
  rampLength?: number;
  gapLength?: number;
  landingLength?: number;
  rampLift?: number;
  chasmDrop?: number;
  samples: SegmentSample[];
}

export interface DebugTarget {
  s: number;
  arm: ArmId;
  u: number;
  label: string;
  kind: 'fork' | 'glider' | 'curve' | 'powerup' | 'straight';
}

interface SegmentSample {
  s: number;
  pos: THREE.Vector3;
  yaw: number;
  slope: number;
  bank: number;
  curvature: number;
}

export const PIPE_RADIUS = 6.2;
export const PIPE_ARC_ANGLE = 0.92;
export const MAIN_HALF_WIDTH = 5.1;
export const FORK_ARM_HALF_WIDTH = 3.7;
export const LANDING_PAD_WIDTH_MULT = 1.28;
export const DEFAULT_TRACK_SEED = 20261227;

const BASE_SLOPE = -0.155;
const SAMPLE_STEP = 2.0;

/**
 * Deterministic Mulberry32 PRNG for reproducible procedural track generation.
 */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Smooth raised-cosine plateau in [0, 1] with zero value and zero derivative at 0 and 1.
 */
function plateauEnvelope(t: number, rampFraction = 0.22): number {
  const x = clamp(t, 0, 1);
  if (x <= 0 || x >= 1) return 0;
  if (x < rampFraction) {
    return 0.5 * (1 - Math.cos((Math.PI * x) / rampFraction));
  }
  if (x > 1 - rampFraction) {
    return 0.5 * (1 - Math.cos((Math.PI * (1 - x)) / rampFraction));
  }
  return 1;
}

function plateauDerivative(t: number, rampFraction = 0.22): number {
  const x = clamp(t, 0, 1);
  if (x <= 0 || x >= 1) return 0;
  if (x < rampFraction) {
    return (0.5 * Math.PI / rampFraction) * Math.sin((Math.PI * x) / rampFraction);
  }
  if (x > 1 - rampFraction) {
    return -(0.5 * Math.PI / rampFraction) * Math.sin((Math.PI * (1 - x)) / rampFraction);
  }
  return 0;
}

/**
 * Maps normalized lateral coordinate `u` in [-1, 1] (or slightly beyond for rims)
 * onto the curved ice pipe cross-section.
 */
export function getPipeOffset(
  u: number,
  radius: number = PIPE_RADIUS,
  arcAngle: number = PIPE_ARC_ANGLE
): PipeOffset {
  const angle = u * arcAngle;
  const sinA = Math.sin(angle);
  const cosA = Math.cos(angle);
  return {
    x: sinA * radius,
    y: (1 - cosA) * radius,
    angle,
    normalX: sinA === 0 ? 0 : -sinA,
    normalY: cosA,
  };
}

/**
 * Computes an orthonormal right-handed frame from yaw, slope, and bank angles.
 * `tangent` points forward (-Z at yaw=0, slope=0), `right` points +X, `up` points +Y.
 */
function buildOrthonormalFrame(
  yaw: number,
  slope: number,
  bank: number
): { tangent: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3 } {
  const cosSlope = Math.cos(slope);
  const sinSlope = Math.sin(slope);
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);

  const tangent = new THREE.Vector3(
    sinYaw * cosSlope,
    sinSlope,
    -cosYaw * cosSlope
  ).normalize();

  const flatRight = new THREE.Vector3(cosYaw, 0, sinYaw).normalize();
  const flatUp = flatRight.clone().cross(tangent).normalize();

  const cosBank = Math.cos(bank);
  const sinBank = Math.sin(bank);
  const right = flatRight
    .clone()
    .multiplyScalar(cosBank)
    .addScaledVector(flatUp, -sinBank)
    .normalize();
  const up = right.clone().cross(tangent).normalize();

  return { tangent, right, up };
}

/**
 * Procedural infinite ice-slide track model supporting smooth banked curves,
 * dual-arm forks (with risk arm), and longer-air ramp + chasm glider segments.
 */
export class TrackModel {
  private readonly seed: number;
  private readonly rng: () => number;
  private readonly segments: TrackSegment[] = [];
  private generatedEndS = 0;
  private currentYaw = 0;
  private currentSlope = BASE_SLOPE;
  private currentPos = new THREE.Vector3(0, 0, 0);
  private lastKind: SegmentKind = 'straight';

  constructor(seed: number = DEFAULT_TRACK_SEED) {
    this.seed = seed;
    this.rng = createRng(seed);
    this.ensureGeneratedUpTo(450);
  }

  getSeed(): number {
    return this.seed;
  }

  getGeneratedLength(): number {
    return this.generatedEndS;
  }

  getSegments(): readonly TrackSegment[] {
    return this.segments;
  }

  /**
   * Ensures track segments are generated at least up to `targetS` meters.
   */
  ensureGeneratedUpTo(targetS: number): void {
    while (this.generatedEndS < targetS) {
      this.appendNextSegment();
    }
  }

  /**
   * Samples a continuous orthonormal frame at track distance `s` on `arm`.
   */
  sample(s: number, arm: ArmId = 'main'): TrackFrame {
    const clampedS = Math.max(0, s);
    this.ensureGeneratedUpTo(clampedS + 80);

    const seg = this.findSegment(clampedS);
    const localS = clamp(clampedS - seg.startS, 0, seg.length);
    const t = seg.length > 0 ? localS / seg.length : 0;

    // Interpolate base spine from pre-integrated segment samples
    const base = this.interpolateSegmentSample(seg, localS);
    const frame = buildOrthonormalFrame(base.yaw, base.slope, base.bank);
    const position = base.pos.clone();

    let halfWidth = MAIN_HALF_WIDTH;
    let hasFloor = true;
    let inFork = false;
    let riskArm: 'left' | 'right' | null = null;
    let inGlider = false;
    let isRamp = false;
    let isLandingPad = false;
    let gapProgress = 0;

    if (seg.kind === 'fork') {
      inFork = true;
      riskArm = seg.riskArm ?? 'right';
      const spread = seg.forkSpread ?? 5.6;
      const env = plateauEnvelope(t, 0.22);
      const dEnvDs = seg.length > 0 ? plateauDerivative(t, 0.22) / seg.length : 0;

      const armSign = arm === 'left' ? -1 : arm === 'right' ? 1 : 0;
      const lateralOffset = armSign * spread * env;
      const lateralSlope = armSign * spread * dEnvDs;

      position.addScaledVector(frame.right, lateralOffset);

      if (Math.abs(lateralSlope) > 1e-6) {
        frame.tangent
          .addScaledVector(frame.right, lateralSlope)
          .normalize();
        frame.right.copy(frame.tangent).cross(frame.up).normalize();
        frame.up.copy(frame.right).cross(frame.tangent).normalize();
      }

      const armWidthTarget = arm === 'main' ? MAIN_HALF_WIDTH : FORK_ARM_HALF_WIDTH;
      halfWidth = lerp(MAIN_HALF_WIDTH, armWidthTarget, env);
    } else if (seg.kind === 'glider') {
      inGlider = true;
      const rampLen = seg.rampLength ?? 26;
      const gapLen = seg.gapLength ?? 66;
      const landingLen = seg.landingLength ?? 32;

      if (localS < rampLen) {
        isRamp = true;
        hasFloor = true;
      } else if (localS < rampLen + gapLen) {
        hasFloor = false;
        gapProgress = clamp((localS - rampLen) / gapLen, 0, 1);
      } else {
        isLandingPad = true;
        hasFloor = true;
        const padT = clamp((localS - (rampLen + gapLen)) / landingLen, 0, 1);
        const flare = Math.sin(Math.PI * (1 - padT * 0.85));
        halfWidth = lerp(MAIN_HALF_WIDTH, MAIN_HALF_WIDTH * LANDING_PAD_WIDTH_MULT, flare);
      }
    }

    return {
      s: clampedS,
      arm,
      position,
      tangent: frame.tangent,
      right: frame.right,
      up: frame.up,
      bank: base.bank,
      curvature: base.curvature,
      slope: base.slope,
      halfWidth,
      pipeRadius: PIPE_RADIUS * (halfWidth / MAIN_HALF_WIDTH),
      hasFloor,
      segmentKind: seg.kind,
      segmentIndex: seg.index,
      inFork,
      riskArm,
      inGlider,
      isRamp,
      isLandingPad,
      gapProgress,
    };
  }

  /**
   * Returns a navigation target for `?debug=1` `debugJumpTo(...)` testing.
   */
  getDebugTarget(
    kind: 'fork' | 'glider' | 'curve' | 'powerup' | 'straight' = 'glider',
    occurrence = 0
  ): DebugTarget | null {
    this.ensureGeneratedUpTo(3200);

    if (kind === 'powerup' || kind === 'straight') {
      const targetSeg = this.segments.find((seg) => seg.index >= 1 && seg.kind === 'straight');
      const s = targetSeg ? targetSeg.startS + 14 : 45;
      return {
        s,
        arm: 'main',
        u: 0,
        label: kind === 'powerup' ? 'Power-Up Stretch' : 'Straightaway',
        kind,
      };
    }

    let seen = 0;
    for (const seg of this.segments) {
      if (seg.kind === kind) {
        if (seen === occurrence) {
          const offset = kind === 'glider' ? 6 : 12;
          return {
            s: seg.startS + Math.min(offset, seg.length * 0.25),
            arm: kind === 'fork' ? (seg.riskArm ?? 'right') : 'main',
            u: 0,
            label: `${kind.toUpperCase()} #${occurrence + 1}`,
            kind,
          };
        }
        seen++;
      }
    }

    return null;
  }

  private findSegment(s: number): TrackSegment {
    let lo = 0;
    let hi = this.segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = this.segments[mid];
      if (!seg) break;
      if (s < seg.startS) {
        hi = mid - 1;
      } else if (s >= seg.endS && mid < this.segments.length - 1) {
        lo = mid + 1;
      } else {
        return seg;
      }
    }
    return this.segments[this.segments.length - 1]!;
  }

  private interpolateSegmentSample(seg: TrackSegment, localS: number): SegmentSample {
    const samples = seg.samples;
    if (samples.length === 0) {
      return {
        s: seg.startS,
        pos: seg.startPos.clone(),
        yaw: seg.startYaw,
        slope: seg.startSlope,
        bank: seg.startBank,
        curvature: 0,
      };
    }
    const clampedLocal = clamp(localS, 0, seg.length);
    const ds = samples.length > 1 ? seg.length / (samples.length - 1) : SAMPLE_STEP;
    const exactIdx = ds > 1e-6 ? clampedLocal / ds : 0;
    const i0 = Math.min(Math.floor(exactIdx), samples.length - 1);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const a = samples[i0]!;
    const b = samples[i1]!;
    const span = b.s - a.s;
    const alpha = span > 1e-6 ? clamp((seg.startS + clampedLocal - a.s) / span, 0, 1) : 0;

    return {
      s: lerp(a.s, b.s, alpha),
      pos: a.pos.clone().lerp(b.pos, alpha),
      yaw: lerp(a.yaw, b.yaw, alpha),
      slope: lerp(a.slope, b.slope, alpha),
      bank: lerp(a.bank, b.bank, alpha),
      curvature: lerp(a.curvature, b.curvature, alpha),
    };
  }

  private appendNextSegment(): void {
    const index = this.segments.length;
    const kind = this.pickNextKind(index);
    const startS = this.generatedEndS;
    const startYaw = this.currentYaw;
    const startSlope = this.currentSlope;
    const startBank = 0;
    const startPos = this.currentPos.clone();

    let length = 72;
    let deltaYaw = 0;
    let maxBank = 0;
    let riskArm: 'left' | 'right' | undefined;
    let forkSpread: number | undefined;
    let rampLength: number | undefined;
    let gapLength: number | undefined;
    let landingLength: number | undefined;
    let rampLift: number | undefined;
    let chasmDrop: number | undefined;

    if (kind === 'straight') {
      length = index === 0 ? 84 : lerp(56, 86, this.rng());
    } else if (kind === 'curve') {
      length = lerp(74, 108, this.rng());
      const dir = this.rng() < 0.5 ? -1 : 1;
      deltaYaw = dir * lerp(0.52, 1.05, this.rng());
      maxBank = dir * lerp(0.28, 0.48, this.rng());
    } else if (kind === 'fork') {
      length = lerp(96, 122, this.rng());
      riskArm = this.rng() < 0.5 ? 'left' : 'right';
      forkSpread = lerp(5.2, 6.4, this.rng());
      // Gentle overall curve allowed only slightly, keep forks clean
      deltaYaw = (this.rng() - 0.5) * 0.25;
      maxBank = deltaYaw * 0.25;
    } else if (kind === 'glider') {
      // Longer-air ramp + chasm + landing pad
      rampLength = lerp(24, 28, this.rng());
      gapLength = lerp(58, 76, this.rng());
      landingLength = lerp(30, 36, this.rng());
      length = rampLength + gapLength + landingLength;
      rampLift = 0.22; // upward launch pitch at lip
      chasmDrop = lerp(10, 14, this.rng());
    }

    const samples = this.integrateSegmentSamples({
      kind,
      startS,
      length,
      startYaw,
      startSlope,
      startPos,
      deltaYaw,
      maxBank,
      rampLength,
      gapLength,
      landingLength,
      rampLift,
      chasmDrop,
    });

    const lastSample = samples[samples.length - 1]!;
    const seg: TrackSegment = {
      index,
      kind,
      startS,
      endS: startS + length,
      length,
      startYaw,
      endYaw: lastSample.yaw,
      startSlope,
      endSlope: lastSample.slope,
      startBank,
      endBank: lastSample.bank,
      startPos,
      endPos: lastSample.pos.clone(),
      riskArm,
      forkSpread,
      rampLength,
      gapLength,
      landingLength,
      rampLift,
      chasmDrop,
      samples,
    };

    this.segments.push(seg);
    this.generatedEndS = seg.endS;
    this.currentYaw = seg.endYaw;
    this.currentSlope = seg.endSlope;
    this.currentPos.copy(seg.endPos);
    this.lastKind = kind;
  }

  private pickNextKind(index: number): SegmentKind {
    if (index === 0) return 'straight';
    if (index === 1) return 'curve';
    if (index === 2) return 'fork';
    if (index === 3) return 'glider';

    // Ensure variety without back-to-back forks or back-to-back gliders
    const r = this.rng();
    if (this.lastKind === 'fork' || this.lastKind === 'glider') {
      return r < 0.38 ? 'straight' : 'curve';
    }
    if (r < 0.22) return 'straight';
    if (r < 0.56) return 'curve';
    if (r < 0.79) return 'fork';
    return 'glider';
  }

  private integrateSegmentSamples(params: {
    kind: SegmentKind;
    startS: number;
    length: number;
    startYaw: number;
    startSlope: number;
    startPos: THREE.Vector3;
    deltaYaw: number;
    maxBank: number;
    rampLength?: number;
    gapLength?: number;
    landingLength?: number;
    rampLift?: number;
    chasmDrop?: number;
  }): SegmentSample[] {
    const {
      kind,
      startS,
      length,
      startYaw,
      startSlope,
      startPos,
      deltaYaw,
      maxBank,
      rampLength = 26,
      gapLength = 66,
      landingLength = 32,
      rampLift = 0.22,
      chasmDrop = 12,
    } = params;

    const evalAt = (localS: number): { yaw: number; slope: number; bank: number; curvature: number } => {
      const t = length > 0 ? clamp(localS / length, 0, 1) : 0;

      // Raised-cosine curvature bell: 0 at t=0 and t=1, integral = 1
      const bell = 1 - Math.cos(2 * Math.PI * t);
      const yaw = startYaw + deltaYaw * (t - Math.sin(2 * Math.PI * t) / (2 * Math.PI));
      const curvature = length > 0 ? (deltaYaw / length) * bell : 0;
      const bank = maxBank * 0.5 * bell;

      let slope = startSlope;
      if (kind === 'glider') {
        const launchPitch = startSlope + rampLift; // slightly upward at ramp lip
        const divePitch = startSlope - clamp(chasmDrop / gapLength, 0.12, 0.28);

        if (localS < rampLength) {
          const rt = smoothstep(localS / rampLength);
          slope = lerp(startSlope, launchPitch, rt);
        } else if (localS < rampLength + gapLength) {
          const gt = smoothstep((localS - rampLength) / gapLength);
          slope = lerp(launchPitch, divePitch, gt);
        } else {
          const lt = smoothstep((localS - (rampLength + gapLength)) / landingLength);
          slope = lerp(divePitch, BASE_SLOPE, lt);
        }
      } else {
        slope = lerp(startSlope, BASE_SLOPE, smoothstep(t));
      }

      return { yaw, slope, bank, curvature };
    };

    const steps = Math.max(1, Math.ceil(length / SAMPLE_STEP));
    const ds = length / steps;
    const samples: SegmentSample[] = [];

    const pos = startPos.clone();
    const s0 = evalAt(0);
    samples.push({
      s: startS,
      pos: pos.clone(),
      yaw: s0.yaw,
      slope: s0.slope,
      bank: s0.bank,
      curvature: s0.curvature,
    });

    for (let i = 0; i < steps; i++) {
      const localMid = (i + 0.5) * ds;
      const localEnd = (i + 1) * ds;
      const mid = evalAt(localMid);
      const end = evalAt(localEnd);

      // Midpoint integration for smooth arc-length preservation
      const cosSlope = Math.cos(mid.slope);
      const dirX = Math.sin(mid.yaw) * cosSlope;
      const dirY = Math.sin(mid.slope);
      const dirZ = -Math.cos(mid.yaw) * cosSlope;

      pos.x += dirX * ds;
      pos.y += dirY * ds;
      pos.z += dirZ * ds;

      samples.push({
        s: startS + localEnd,
        pos: pos.clone(),
        yaw: end.yaw,
        slope: end.slope,
        bank: end.bank,
        curvature: end.curvature,
      });
    }

    return samples;
  }
}
