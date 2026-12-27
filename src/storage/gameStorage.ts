import { STORAGE_KEYS } from '../shared/constants';
import type { GameSave, GameStats, GhostRun } from '../shared/types';
import { getStorageAdapter, type AppStorageRecord } from './index';

const STATS_ID = 'game-stats';
const GHOSTS_ID = 'ghost-runs';
const DEFAULT_STATS: GameStats = { bestScore: 0, bestDistance: 0, muted: false };

let stats: GameStats = { ...DEFAULT_STATS };
let ghosts: GhostRun[] = [];
let initialized = false;
let initialization: Promise<void> | null = null;
let writeQueue: Promise<void> = Promise.resolve();

// Web startup needs synchronous reads before the first render. Native hydration
// is completed by initGameStorage() after its async Rust read.
if (!isNative()) {
  const saved = readBrowserSave();
  stats = saved.stats;
  ghosts = saved.ghosts;
  initialized = true;
}

export function loadStats(): GameStats {
  return { ...stats };
}

export function saveBest(bestScore: number, bestDistance: number): void {
  stats = {
    ...stats,
    bestScore: Math.max(stats.bestScore, finiteNonnegative(bestScore)),
    bestDistance: Math.max(stats.bestDistance, finiteNonnegative(bestDistance)),
  };
  persist();
}

export function saveMuted(muted: boolean): void {
  stats = { ...stats, muted };
  persist();
}

export function loadGhostRuns(): GhostRun[] {
  return ghosts.map((run) => ({ ...run }));
}

export function saveGhostRun(run: GhostRun): void {
  const normalized = normalizeRun(run);
  if (!normalized) return;
  ghosts = [normalized, ...ghosts.filter((entry) => entry.id !== normalized.id)]
    .sort((a, b) => b.score - a.score || b.distance - a.distance)
    .slice(0, 2);
  persist();
}

/** Hydrate native disk state and merge it with any available web-compatible data. */
export function initGameStorage(): Promise<void> {
  if (initialization) return initialization;
  initialization = (async () => {
    const adapter = getStorageAdapter();
    const records = await adapter.list();
    const storedStats = records.find((record) => record.id === STATS_ID);
    const storedGhosts = records.find((record) => record.id === GHOSTS_ID);
    const fallback = readBrowserSave();
    stats = mergeStats(fallback.stats, storedStats?.value);
    ghosts = mergeGhosts(fallback.ghosts, storedGhosts?.value);
    initialized = true;
    await persist();
  })().catch(() => {
    initialized = true;
  });
  return initialization;
}

export async function exportGameBundle(): Promise<string> {
  await initGameStorage();
  const save: GameSave = { stats: loadStats(), ghosts: loadGhostRuns() };
  return JSON.stringify({ format: 'surf-slide-game', version: 1, save });
}

export async function importGameBundle(text: string): Promise<void> {
  const parsed: unknown = JSON.parse(text);
  if (!isGameBundle(parsed)) throw new Error('Invalid Surf Slide game bundle');
  stats = mergeStats(DEFAULT_STATS, parsed.save.stats);
  ghosts = mergeGhosts([], parsed.save.ghosts);
  initialized = true;
  await persist();
}

function persist(): Promise<void> {
  const adapter = getStorageAdapter();
  const statsRecord: AppStorageRecord = { id: STATS_ID, value: { ...stats } };
  const ghostRecord: AppStorageRecord = { id: GHOSTS_ID, value: ghosts.map((run) => ({ ...run })) };
  // Synchronous browser mirror preserves prototype key compatibility; adapter
  // writes remain serialized so rapid score updates cannot land out of order.
  writeBrowserSave({ stats, ghosts });
  writeQueue = writeQueue.then(async () => {
    await adapter.upsert(statsRecord);
    await adapter.upsert(ghostRecord);
  }).catch(() => undefined);
  return writeQueue;
}

function readBrowserSave(): GameSave {
  if (typeof localStorage === 'undefined') return { stats: { ...DEFAULT_STATS }, ghosts: [] };
  let legacyStats: unknown;
  let legacyGhosts: unknown;
  let root: unknown;
  try {
    const rawRoot = localStorage.getItem(STORAGE_KEYS.ROOT);
    if (rawRoot) root = JSON.parse(rawRoot);
    const rawStats = localStorage.getItem(STORAGE_KEYS.PROTOTYPE_STATS);
    if (rawStats) legacyStats = JSON.parse(rawStats);
    const rawGhosts = localStorage.getItem(STORAGE_KEYS.PROTOTYPE_GHOSTS);
    if (rawGhosts) legacyGhosts = JSON.parse(rawGhosts);
  } catch {
    // Ignore damaged legacy values and use the safest defaults.
  }
  const rootRecords = root && typeof root === 'object' && 'records' in root && Array.isArray(root.records)
    ? root.records as AppStorageRecord[] : [];
  const rootStats = rootRecords.find((record) => record.id === STATS_ID)?.value;
  const rootGhosts = rootRecords.find((record) => record.id === GHOSTS_ID)?.value;
  return {
    stats: mergeStats(mergeStats(DEFAULT_STATS, legacyStats), rootStats),
    ghosts: mergeGhosts(readGhostArray(legacyGhosts), rootGhosts),
  };
}

function writeBrowserSave(save: GameSave): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEYS.PROTOTYPE_STATS, JSON.stringify(save.stats));
    localStorage.setItem(STORAGE_KEYS.PROTOTYPE_GHOSTS, JSON.stringify(save.ghosts));
  } catch {
    // The adapter may still have durable storage available.
  }
}

function mergeStats(base: GameStats, value: unknown): GameStats {
  if (!value || typeof value !== 'object') return { ...base };
  const candidate = value as Partial<GameStats>;
  return {
    ...base,
    bestScore: Math.max(base.bestScore, finiteNonnegative(candidate.bestScore)),
    bestDistance: Math.max(base.bestDistance, finiteNonnegative(candidate.bestDistance)),
    muted: typeof candidate.muted === 'boolean' ? candidate.muted : base.muted,
  };
}

function mergeGhosts(first: readonly GhostRun[], value: unknown): GhostRun[] {
  const all = [...first, ...readGhostArray(value)].map(normalizeRun).filter((run): run is GhostRun => run !== null);
  const unique = new Map<string, GhostRun>();
  for (const [index, run] of all.entries()) unique.set(run.id ?? `run-${index}-${run.score}-${run.distance}`, run);
  return [...unique.values()].sort((a, b) => b.score - a.score || b.distance - a.distance).slice(0, 2);
}

function readGhostArray(value: unknown): GhostRun[] {
  if (Array.isArray(value)) return value as GhostRun[];
  if (value && typeof value === 'object' && 'runs' in value && Array.isArray(value.runs)) return value.runs as GhostRun[];
  return [];
}

function normalizeRun(value: unknown): GhostRun | null {
  if (!value || typeof value !== 'object') return null;
  const run = value as Partial<GhostRun>;
  const score = finiteNonnegative(run.score);
  const distance = finiteNonnegative(run.distance);
  return { ...run, id: typeof run.id === 'string' ? run.id : `${score}-${distance}`, score, distance };
}

function finiteNonnegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function isNative(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function isGameBundle(value: unknown): value is { format: 'surf-slide-game'; version: 1; save: GameSave } {
  if (!value || typeof value !== 'object') return false;
  const bundle = value as { format?: unknown; version?: unknown; save?: Partial<GameSave> };
  return bundle.format === 'surf-slide-game' && bundle.version === 1 &&
    !!bundle.save && Array.isArray(bundle.save.ghosts) && !!bundle.save.stats;
}

export const gameStorage = {
  init: initGameStorage,
  loadStats,
  saveBest,
  saveMuted,
  loadGhostRuns,
  saveGhostRun,
  exportBundle: exportGameBundle,
  importBundle: importGameBundle,
  get initialized(): boolean { return initialized; },
};
