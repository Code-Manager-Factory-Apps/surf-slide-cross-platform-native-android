import { STORAGE_KEYS } from '../shared/constants';
import type { StorageAdapter, StorageBundle } from './types';

type Listener<T> = (records: readonly T[]) => void;

/** Browser Tier 1: local storage with portable JSON bundles. */
export class LocalShareAdapter<T extends { id: string }> implements StorageAdapter<T> {
  readonly tier = 1 as const;
  private readonly listeners = new Set<Listener<T>>();
  private records = new Map<string, T>();

  constructor(private readonly key = STORAGE_KEYS.ROOT) {
    this.records = this.readFromDisk();
  }

  async list(): Promise<T[]> {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  async get(id: string): Promise<T | null> {
    const record = this.records.get(id);
    return record ? { ...record } : null;
  }

  async upsert(record: T): Promise<void> {
    this.records.set(record.id, { ...record });
    this.persist();
    this.notify();
  }

  async remove(id: string): Promise<void> {
    this.records.delete(id);
    this.persist();
    this.notify();
  }

  subscribe(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async exportBundle(): Promise<string> {
    const bundle: StorageBundle<T> = {
      format: 'surf-slide-storage',
      version: 1,
      exportedAt: new Date().toISOString(),
      records: await this.list(),
    };
    return JSON.stringify(bundle);
  }

  async importBundle(bundleText: string): Promise<void> {
    const parsed: unknown = JSON.parse(bundleText);
    if (!isBundle<T>(parsed)) throw new Error('Invalid Surf Slide storage bundle');
    this.records = new Map(parsed.records.map((record) => [record.id, record]));
    this.persist();
    this.notify();
  }

  private readFromDisk(): Map<string, T> {
    if (typeof localStorage === 'undefined') return new Map();
    try {
      const raw = localStorage.getItem(this.key);
      if (!raw) return new Map();
      const parsed: unknown = JSON.parse(raw);
      const records = Array.isArray(parsed) ? parsed : (parsed as { records?: unknown }).records;
      if (!Array.isArray(records)) return new Map();
      return new Map(records.filter(isRecord<T>).map((record) => [record.id, record]));
    } catch {
      return new Map();
    }
  }

  private persist(): void {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(this.key, JSON.stringify({ records: [...this.records.values()] }));
      } catch {
        // Keep the in-memory save usable if storage is blocked or full.
      }
    }
  }

  private notify(): void {
    const snapshot = [...this.records.values()];
    for (const listener of this.listeners) listener(snapshot);
  }
}

function isRecord<T extends { id: string }>(value: unknown): value is T {
  return typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string';
}

function isBundle<T extends { id: string }>(value: unknown): value is StorageBundle<T> {
  if (typeof value !== 'object' || value === null) return false;
  const bundle = value as Partial<StorageBundle<T>>;
  return bundle.format === 'surf-slide-storage' && bundle.version === 1 &&
    Array.isArray(bundle.records) && bundle.records.every(isRecord<T>);
}
