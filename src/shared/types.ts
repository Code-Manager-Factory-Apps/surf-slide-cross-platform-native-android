export interface GhostRun {
  id?: string;
  score: number;
  distance: number;
  /** Optional per-frame samples used by the ghost playback system. */
  frames?: readonly unknown[];
  [key: string]: unknown;
}

export interface GameStats {
  bestScore: number;
  bestDistance: number;
  muted: boolean;
  [key: string]: unknown;
}

export interface GameSave {
  stats: GameStats;
  ghosts: GhostRun[];
}

export type StorageRecord = {
  id: string;
  [key: string]: unknown;
};
