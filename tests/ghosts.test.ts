import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createGhostVisual } from '../src/main';
import { GHOST_STYLES } from '../src/shared/constants';

beforeAll(() => {
  const fakeCanvas = () => ({
    width: 0, height: 0,
    getContext: () => ({
      font: '', textAlign: '', fillStyle: '', strokeStyle: '', lineWidth: 0,
      strokeText: () => undefined, fillText: () => undefined,
    }),
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: (tag: string) => tag === 'canvas' ? fakeCanvas() : {} } });
});

describe('ghost readability visuals', () => {
  it('uses saturated non-white and distinct teal/violet body colors', () => {
    const first = createGhostVisual(GHOST_STYLES[0]);
    const second = createGhostVisual(GHOST_STYLES[1]);
    const firstBody = first.getObjectByName('ghost-saturated-body') as THREE.Mesh;
    const secondBody = second.getObjectByName('ghost-saturated-body') as THREE.Mesh;
    const a = (firstBody.material as THREE.MeshStandardMaterial).color;
    const b = (secondBody.material as THREE.MeshStandardMaterial).color;
    expect(a.getHex()).toBe(0x008f9c);
    expect(b.getHex()).toBe(0x6f22e6);
    expect(a.getHex()).not.toBe(0xffffff);
    expect(b.getHex()).not.toBe(0xffffff);
    expect(a.getHSL({ h: 0, s: 0, l: 0 }).h).not.toBeCloseTo(b.getHSL({ h: 0, s: 0, l: 0 }).h, 1);
  });

  it('keeps ghost silhouettes opaque enough with an outline, ground ellipse, and floating label', () => {
    for (const style of GHOST_STYLES) {
      const ghost = createGhostVisual(style);
      const body = ghost.getObjectByName('ghost-saturated-body') as THREE.Mesh;
      const bodyMaterial = body.material as THREE.MeshStandardMaterial;
      expect(bodyMaterial.opacity).toBeGreaterThanOrEqual(0.75);
      expect(bodyMaterial.depthWrite).toBe(true);
      const outline = ghost.getObjectByName('ghost-glowing-outline-shell') as THREE.Mesh;
      expect(outline).toBeTruthy();
      expect((outline.material as THREE.MeshBasicMaterial).side).toBe(THREE.BackSide);
      expect((outline.material as THREE.MeshBasicMaterial).opacity).toBeGreaterThanOrEqual(0.75);
      const shadow = ghost.getObjectByName('ghost-ground-shadow-ellipse') as THREE.Mesh;
      expect(shadow.geometry).toBeInstanceOf(THREE.CircleGeometry);
      expect(shadow.scale.x).toBeGreaterThan(shadow.scale.y);
      const label = ghost.getObjectByName('ghost-floating-label');
      expect(label).toBeInstanceOf(THREE.Sprite);
      expect(label!.position.y).toBeGreaterThan(body.position.y);
    }
  });
});
