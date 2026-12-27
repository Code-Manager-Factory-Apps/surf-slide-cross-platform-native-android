import { isTauriRuntime } from '../platform/tauriBridge';
import type { StorageAdapter } from './types';
import { LocalShareAdapter } from './tier1Local';
import { TauriNativeStorageAdapter } from './tauriNativeAdapter';

export type AppStorageRecord = { id: string; [key: string]: unknown };

let currentAdapter: StorageAdapter<AppStorageRecord> = isTauriRuntime()
  ? new TauriNativeStorageAdapter<AppStorageRecord>()
  : new LocalShareAdapter<AppStorageRecord>();

export function getStorageAdapter(): StorageAdapter<AppStorageRecord> {
  return currentAdapter;
}

/** Swap storage implementations (for migration, tests, or platform integration). */
export function setStorageAdapter(adapter: StorageAdapter<AppStorageRecord>): void {
  currentAdapter = adapter;
}

export { LocalShareAdapter, TauriNativeStorageAdapter };
export type { StorageAdapter, StorageBundle, StorageTier } from './types';
