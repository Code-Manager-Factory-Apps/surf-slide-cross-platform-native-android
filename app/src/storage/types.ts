export type StorageTier = 1 | 2 | 3 | 4;

export interface StorageAdapter<T extends { id: string }> {
  readonly tier: StorageTier;
  list(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  upsert(record: T): Promise<void>;
  remove(id: string): Promise<void>;
  subscribe(listener: (records: readonly T[]) => void): () => void;
  exportBundle(): Promise<string>;
  importBundle(bundle: string): Promise<void>;
}

export interface StorageBundle<T> {
  format: 'surf-slide-storage';
  version: 1;
  exportedAt: string;
  records: T[];
}
