import { loadGhostRuns, saveGhostRun } from '../../storage/gameStorage';

export const GHOST_SAMPLE_INTERVAL = 0.2;
export const MAX_GHOST_SAMPLES = 600;

export interface GhostSample {
  time: number;
  distance: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  gliderOpen: boolean;
}

export interface GhostRun {
  id?: string;
  distance: number;
  samples: GhostSample[];
  createdAt?: number;
}

export interface GhostPose {
  x: number;
  y: number;
  z: number;
  heading: number;
  gliderOpen: boolean;
}

export interface GhostPlayback {
  index: 0 | 1;
  label: 'BEST' | '2ND BEST';
  distance: number;
  pose: GhostPose | null;
}

function normalizedRun(value: unknown): GhostRun | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<GhostRun>;
  if (!Array.isArray(raw.samples)) return null;
  const samples = raw.samples.filter((sample): sample is GhostSample =>
    Boolean(sample && Number.isFinite(sample.time) && Number.isFinite(sample.distance) && Number.isFinite(sample.x) && Number.isFinite(sample.y) && Number.isFinite(sample.z)),
  ).slice(-MAX_GHOST_SAMPLES);
  if (!samples.length) return null;
  return {
    id: raw.id,
    distance: Number.isFinite(raw.distance) ? Number(raw.distance) : samples[samples.length - 1]!.distance,
    samples,
    createdAt: raw.createdAt,
  };
}

function interpolate(a: GhostSample, b: GhostSample, distance: number): GhostPose {
  const span = b.distance - a.distance;
  const t = span <= 0 ? 0 : Math.max(0, Math.min(1, (distance - a.distance) / span));
  const deltaHeading = Math.atan2(Math.sin(b.heading - a.heading), Math.cos(b.heading - a.heading));
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    heading: a.heading + deltaHeading * t,
    gliderOpen: t < 0.5 ? a.gliderOpen : b.gliderOpen,
  };
}

/** Record current-run motion and replay the best two stored runs at the same distance. */
export class GhostManager {
  private readonly runs: GhostRun[] = [];
  private recording: GhostSample[] = [];
  private lastRecordedAt = Number.NEGATIVE_INFINITY;
  private recordingDistance = 0;

  async load(): Promise<void> {
    const stored = await loadGhostRuns();
    this.runs.splice(0, this.runs.length, ...(Array.isArray(stored) ? stored.map(normalizedRun).filter((run): run is GhostRun => run !== null) : []));
    this.sortRuns();
  }

  /** Capture at most one sample per 200 ms; pass game-clock time in seconds. */
  recordFrame(sample: GhostSample): boolean {
    if (sample.time - this.lastRecordedAt < GHOST_SAMPLE_INTERVAL) return false;
    if (this.recording.length >= MAX_GHOST_SAMPLES) return false;
    const copy: GhostSample = {
      time: sample.time,
      distance: sample.distance,
      x: sample.x,
      y: sample.y,
      z: sample.z,
      heading: sample.heading,
      gliderOpen: Boolean(sample.gliderOpen),
    };
    this.recording.push(copy);
    this.lastRecordedAt = sample.time;
    this.recordingDistance = Math.max(this.recordingDistance, sample.distance);
    return true;
  }

  /** Persist this run and retain at most two useful rivals. */
  async finishRecording(score = 0): Promise<GhostRun | null> {
    if (!this.recording.length) return null;
    const run: GhostRun = {
      id: `run-${Date.now()}`,
      distance: this.recordingDistance,
      samples: this.recording.slice(0, MAX_GHOST_SAMPLES),
      createdAt: Date.now(),
    };
    saveGhostRun({ ...run, score });
    this.runs.push(run);
    this.sortRuns();
    this.recording = [];
    this.lastRecordedAt = Number.NEGATIVE_INFINITY;
    this.recordingDistance = 0;
    return run;
  }

  replay(distance: number): GhostPlayback[] {
    return this.runs.slice(0, 2).map((run, index) => ({
      index: index as 0 | 1,
      label: index === 0 ? 'BEST' : '2ND BEST',
      distance: run.distance,
      pose: this.poseAt(run, distance),
    }));
  }

  poseAt(runOrIndex: GhostRun | number, distance: number): GhostPose | null {
    const run = typeof runOrIndex === 'number' ? this.runs[runOrIndex] : runOrIndex;
    if (!run?.samples.length || distance < run.samples[0]!.distance) return null;
    const samples = run.samples;
    if (distance >= samples[samples.length - 1]!.distance) {
      const last = samples[samples.length - 1]!;
      return { x: last.x, y: last.y, z: last.z, heading: last.heading, gliderOpen: last.gliderOpen };
    }
    // Find the first sample whose distance is >= the requested distance.
    let low = 0;
    let high = samples.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (samples[mid]!.distance < distance) low = mid + 1;
      else high = mid;
    }
    return interpolate(samples[Math.max(0, low - 1)]!, samples[low]!, distance);
  }

  get ghostCount(): number {
    return Math.min(2, this.runs.length);
  }

  get ghostDistances(): number[] {
    return this.runs.slice(0, 2).map((run) => run.distance);
  }

  get currentRecording(): readonly GhostSample[] {
    return this.recording;
  }

  private sortRuns(): void {
    this.runs.sort((a, b) => b.distance - a.distance || (b.createdAt ?? 0) - (a.createdAt ?? 0));
    if (this.runs.length > 2) this.runs.length = 2;
  }
}

export const ghostManager = new GhostManager();
