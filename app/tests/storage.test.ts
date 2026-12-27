import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalShareAdapter } from '../src/storage/tier1Local';
import { TauriNativeStorageAdapter } from '../src/storage/tauriNativeAdapter';
import { setStorageAdapter } from '../src/storage';
import { loadGhostRuns, loadStats, saveBest, saveGhostRun, saveMuted } from '../src/storage/gameStorage';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void { this.values.set(key, String(value)); }
}

describe('Surf Slide storage fallbacks', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage());
    vi.stubGlobal('window', {});
  });

  it('persists web records through the local adapter and portable bundle', async () => {
    const adapter = new LocalShareAdapter<{ id: string; value: number }>();
    await adapter.upsert({ id: 'best', value: 42 });
    expect(await adapter.get('best')).toEqual({ id: 'best', value: 42 });
    const second = new LocalShareAdapter<{ id: string; value: number }>();
    expect(await second.list()).toEqual([{ id: 'best', value: 42 }]);
    const bundle = await adapter.exportBundle();
    await second.remove('best');
    await second.importBundle(bundle);
    expect(await second.get('best')).toEqual({ id: 'best', value: 42 });
  });

  it('keeps native adapter calls guarded and allows local browser fallback', async () => {
    const native = new TauriNativeStorageAdapter<{ id: string; value: number }>();
    expect(await native.list()).toEqual([]);
    await expect(native.upsert({ id: 'native', value: 9 })).rejects.toThrow('Native storage write failed');
    const web = new LocalShareAdapter<{ id: string; value: number }>();
    await web.upsert({ id: 'browser', value: 7 });
    expect(await web.get('browser')).toEqual({ id: 'browser', value: 7 });
  });

  it('keeps the synchronous game facade writable from browser storage', async () => {
    const adapter = new LocalShareAdapter<{ id: string; [key: string]: unknown }>();
    setStorageAdapter(adapter);
    saveBest(300, 58);
    saveMuted(true);
    saveGhostRun({ id: 'ghost-a', score: 300, distance: 58, frames: [{ distance: 1 }] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(loadStats()).toMatchObject({ bestScore: 300, bestDistance: 58, muted: true });
    expect(loadGhostRuns()).toHaveLength(1);
    expect(await adapter.get('game-stats')).toMatchObject({ value: { bestScore: 300, muted: true } });
  });
});
