import * as THREE from 'three';
import { createPenguinRig, GHOST_PALETTES, type GhostPaletteName } from '../penguin/penguinModel';

export interface GhostVisualOptions {
  kind: GhostPaletteName;
  groundY?: number;
  gliderOpen?: boolean;
  scale?: number;
}

export interface GhostVisual extends THREE.Group {
  penguin: THREE.Group;
  groundShadow: THREE.Mesh;
  badge: THREE.Sprite;
  setAirHeight(height: number): void;
  setGliderOpen(open: boolean): void;
}

function makeShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is required to draw ghost shadows');
  const gradient = ctx.createRadialGradient(64, 64, 5, 64, 64, 62);
  gradient.addColorStop(0, 'rgba(5, 20, 32, 0.62)');
  gradient.addColorStop(0.42, 'rgba(5, 20, 32, 0.38)');
  gradient.addColorStop(0.76, 'rgba(5, 20, 32, 0.12)');
  gradient.addColorStop(1, 'rgba(5, 20, 32, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeBadge(label: string, accent: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 80;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is required to draw ghost labels');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.shadowColor = accent;
  ctx.shadowBlur = 18;
  ctx.fillStyle = 'rgba(6, 20, 31, 0.92)';
  ctx.beginPath();
  ctx.roundRect(11, 9, 234, 62, 18);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 4;
  ctx.strokeStyle = accent;
  ctx.stroke();
  ctx.font = '900 35px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, 128, 41);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false }));
  sprite.name = `ghost-badge-${label.toLowerCase().replaceAll(' ', '-')}`;
  sprite.scale.set(1.46, 0.46, 1);
  sprite.renderOrder = 20;
  return sprite;
}

function addRimShells(parent: THREE.Group, source: THREE.Object3D, color: number): void {
  const shellMaterial = new THREE.MeshBasicMaterial({
    color,
    side: THREE.BackSide,
    transparent: true,
    opacity: 0.88,
    depthWrite: true,
    toneMapped: false,
  });
  source.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || object.name === 'glider-canopy') return;
    const shell = new THREE.Mesh(object.geometry, shellMaterial);
    shell.name = `rim-${object.name}`;
    shell.position.copy(object.position);
    shell.rotation.copy(object.rotation);
    shell.scale.copy(object.scale).multiplyScalar(1.075);
    shell.castShadow = false;
    shell.renderOrder = 5;
    parent.add(shell);
  });
}

/** Create a saturated ghost, bright inverted-hull outline, ice shadow, and floating role tag. */
export function createGhostVisual(options: GhostVisualOptions): GhostVisual {
  const palette = GHOST_PALETTES[options.kind];
  const root = new THREE.Group() as GhostVisual;
  root.name = `ghost-${options.kind}`;
  const penguin = createPenguinRig({ ghost: options.kind, gliderOpen: options.gliderOpen, scale: options.scale });
  root.add(penguin);
  const shellGroup = new THREE.Group();
  shellGroup.name = 'ghost-rim-shells';
  root.add(shellGroup);
  addRimShells(shellGroup, penguin, palette.rim);

  const shadowMaterial = new THREE.MeshBasicMaterial({
    map: makeShadowTexture(),
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    color: 0x152634,
  });
  const groundShadow = new THREE.Mesh(new THREE.PlaneGeometry(2.15, 1.16), shadowMaterial);
  groundShadow.name = 'ghost-ground-shadow';
  groundShadow.rotation.x = -Math.PI / 2;
  groundShadow.position.set(0, options.groundY ?? 0.015, 0);
  groundShadow.renderOrder = 2;
  root.add(groundShadow);

  const badge = makeBadge(options.kind === 'best' ? 'BEST' : '2ND BEST', `#${palette.rim.toString(16).padStart(6, '0')}`);
  badge.position.set(0, 2.25, 0.02);
  root.add(badge);

  root.penguin = penguin;
  root.groundShadow = groundShadow;
  root.badge = badge;
  root.setAirHeight = (height: number) => {
    const air = Math.max(0, height);
    // The visual root follows the airborne penguin, so counter its local height
    // and keep the ellipse projected onto the ice plane beneath it.
    groundShadow.position.y = (options.groundY ?? 0.015) - air;
    const shadowScale = 1 + Math.min(air, 8) * 0.085;
    groundShadow.scale.set(shadowScale, 1 + Math.min(air, 8) * 0.035, 1);
    shadowMaterial.opacity = Math.max(0.22, 0.72 - air * 0.055);
    badge.position.y = 2.25 + air * 0.16;
  };
  root.setGliderOpen = (open: boolean) => {
    const setter = penguin.userData.setGliderOpen as ((value: boolean) => void) | undefined;
    setter?.(open);
    shellGroup.clear();
    addRimShells(shellGroup, penguin, palette.rim);
  };
  root.setAirHeight(0);
  return root;
}

export function setGhostAirHeight(ghost: GhostVisual, height: number): void {
  ghost.setAirHeight(height);
}
