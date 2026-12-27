import { safeInvoke } from '../platform/tauriBridge';
import type { StorageAdapter, StorageBundle } from './types';

/** Native Tier 1 adapter backed by the app's atomic Rust file store. */
export class TauriNativeStorageAdapter<T extends { id: string }> implements StorageAdapter<T> {
  readonly tier = 1 as const;
  private records = new Map<string, T>();
  private readonly listeners = new Set<(records: readonly T[]) => void>();
  private hydrated = false;

  async list(): Promise<T[]> {
    await this.hydrate();
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  async get(id: string): Promise<T | null> {
    await this.hydrate();
    const record = this.records.get(id);
    return record ? { ...record } : null;
  }

  async upsert(record: T): Promise<void> {
    await this.hydrate();
    this.records.set(record.id, { ...record });
    await this.write();
    this.notify();
  }

  async remove(id: string): Promise<void> {
    await this.hydrate();
    this.records.delete(id);
    await this.write();
    this.notify();
  }

  subscribe(listener: (records: readonly T[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async exportBundle(): Promise<string> {
    const bundle: StorageBundle<T> = {
      format: 'surf-slide-storage', version: 1,
      exportedAt: new Date().toISOString(), records: await this.list(),
    };
    return JSON.stringify(bundle);
  }

  async importBundle(text: string): Promise<void> {
    const parsed: unknown = JSON.parse(text);
    if (!isBundle<T>(parsed)) throw new Error('Invalid Surf Slide storage bundle');
    this.records = new Map(parsed.records.map((record) => [record.id, record]));
    this.hydrated = true;
    await this.write();
    this.notify();
  }

  private async hydrate(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    const raw = await safeInvoke<string | null>('storage_read');
    if (!raw) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      const records = Array.isArray(parsed) ? parsed : (parsed as { records?: unknown }).records;
      if (Array.isArray(records)) {
        this.records = new Map(records.filter(isRecord<T>).map((record) => [record.id, record]));
      }
    } catch {
      // Rust storage can be empty or contain an older version; retain the cache.
    }
  }

  private async write(): Promise<void> {
    const result = await safeInvoke<boolean>('storage_write', {
      payload: JSON.stringify({ records: [...this.records.values()] }),
    });
    if (result === false || result === null) throw new Error('Native storage write failed');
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
