import * as THREE from 'three';

/** Palette used by the two recorded rivals. The player rig keeps its own colors. */
export const GHOST_PALETTES = {
  best: { body: 0x008f9c, belly: 0x00b8c4, rim: 0x00fff0, opacity: 0.8, emissive: 0x00c8b8 },
  second: { body: 0x6f22e6, belly: 0x9945ff, rim: 0xf2a6ff, opacity: 0.78, emissive: 0xa64dff },
} as const;

export type GhostPaletteName = keyof typeof GHOST_PALETTES;

export interface PenguinRigOptions {
  ghost?: GhostPaletteName;
  gliderOpen?: boolean;
  scale?: number;
}

const mat = (color: THREE.ColorRepresentation, roughness = 0.66) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.02 });

function addMesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, name: string, position: THREE.Vector3, scale?: THREE.Vector3): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.copy(position);
  if (scale) mesh.scale.copy(scale);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** Build the low-poly penguin and its hinged delta glider. Coordinates face +Z. */
export function createPenguinRig(options: PenguinRigOptions = {}): THREE.Group {
  const rig = new THREE.Group();
  rig.name = options.ghost ? `penguin-${options.ghost}` : 'penguin-player';
  const palette = options.ghost ? GHOST_PALETTES[options.ghost] : null;
  const bodyMat = mat(palette?.body ?? 0x1f2d4a);
  const bellyMat = mat(palette?.belly ?? 0xf7fbff, 0.82);
  const darkMat = mat(options.ghost ? (palette?.body ?? 0x1f2d4a) : 0x17233b);
  const beakMat = mat(0xff9f3d, 0.5);
  const scarfMat = mat(0xf04c58, 0.54);

  const bodyGeo = new THREE.IcosahedronGeometry(0.57, 1);
  bodyGeo.scale(0.82, 1.08, 0.7);
  addMesh(rig, bodyGeo, bodyMat, 'penguin-body', new THREE.Vector3(0, 0.83, 0));
  addMesh(rig, new THREE.SphereGeometry(1, 10, 8), bellyMat, 'penguin-belly', new THREE.Vector3(0, 0.78, 0.302), new THREE.Vector3(0.34, 0.49, 0.16));
  addMesh(rig, new THREE.IcosahedronGeometry(0.31, 1), bodyMat, 'penguin-head', new THREE.Vector3(0, 1.48, 0.035), new THREE.Vector3(1, 0.92, 0.9));
  // Eyes remain dark and visible on both saturated ghost palettes.
  for (const x of [-0.105, 0.105]) {
    addMesh(rig, new THREE.SphereGeometry(0.045, 8, 6), darkMat, 'penguin-eye', new THREE.Vector3(x, 1.51, 0.298));
  }
  addMesh(rig, new THREE.ConeGeometry(0.105, 0.25, 5), beakMat, 'penguin-beak', new THREE.Vector3(0, 1.39, 0.35), new THREE.Vector3(1, 1, 0.75)).rotation.x = Math.PI / 2;
  addMesh(rig, new THREE.TorusGeometry(0.255, 0.075, 5, 10), options.ghost ? bellyMat : scarfMat, 'penguin-scarf', new THREE.Vector3(0, 1.21, 0.005));
  const flipperGeo = new THREE.IcosahedronGeometry(0.27, 0);
  addMesh(rig, flipperGeo, bodyMat, 'penguin-flipper-left', new THREE.Vector3(-0.45, 0.85, 0), new THREE.Vector3(0.46, 1.35, 0.55)).rotation.z = 0.28;
  addMesh(rig, flipperGeo, bodyMat, 'penguin-flipper-right', new THREE.Vector3(0.45, 0.85, 0), new THREE.Vector3(0.46, 1.35, 0.55)).rotation.z = -0.28;
  for (const x of [-0.2, 0.2]) {
    addMesh(rig, new THREE.ConeGeometry(0.12, 0.2, 4), beakMat, 'penguin-foot', new THREE.Vector3(x, 0.23, 0.12), new THREE.Vector3(1, 0.55, 1)).rotation.x = Math.PI / 2;
  }

  const glider = new THREE.Group();
  glider.name = 'delta-glider';
  glider.position.set(0, 1.63, -0.04);
  // One broad triangular delta canopy, segmented to keep the silhouette low-poly.
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0.03);
  wingShape.lineTo(-1.25, -0.9);
  wingShape.lineTo(1.25, -0.9);
  wingShape.closePath();
  const wingGeo = new THREE.ShapeGeometry(wingShape, 1);
  const wing = addMesh(glider, wingGeo, options.ghost ? bellyMat : mat(0x56b8e9, 0.36), 'glider-canopy', new THREE.Vector3(0, 0, -0.06));
  const wingMaterial = wing.material as THREE.MeshStandardMaterial;
  wingMaterial.side = THREE.DoubleSide;
  wingMaterial.transparent = Boolean(options.ghost);
  if (options.ghost) {
    wingMaterial.opacity = palette!.opacity;
    wingMaterial.depthWrite = true;
  }
  const sparMat = mat(options.ghost ? palette!.rim : 0xe7fbff, 0.4);
  addMesh(glider, new THREE.CylinderGeometry(0.025, 0.025, 2.55, 5), sparMat, 'glider-leading-edge', new THREE.Vector3(0, -0.43, -0.005), new THREE.Vector3(1, 1, 1)).rotation.z = Math.PI / 2;
  addMesh(glider, new THREE.CylinderGeometry(0.023, 0.023, 1.8, 5), sparMat, 'glider-keel', new THREE.Vector3(0, -0.43, 0.015));
  rig.add(glider);
  const deploy = options.gliderOpen ? 1 : 0;
  glider.scale.set(0.18 + deploy * 0.82, 0.18 + deploy * 0.82, 0.18 + deploy * 0.82);
  glider.rotation.x = deploy ? -0.12 : -0.48;
  glider.userData.deployed = Boolean(deploy);
  glider.userData.setDeployed = (open: boolean) => {
    glider.userData.deployed = open;
    glider.scale.setScalar(open ? 1 : 0.18);
    glider.rotation.x = open ? -0.12 : -0.48;
  };

  rig.scale.setScalar(options.scale ?? 1);
  rig.userData.glider = glider;
  rig.userData.setGliderOpen = glider.userData.setDeployed;
  return rig;
}

/** Recolors an existing rig's silhouette while preserving its shape and articulation. */
export function applyGhostPalette(rig: THREE.Object3D, name: GhostPaletteName): void {
  const palette = GHOST_PALETTES[name];
  rig.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const material = object.material;
    const materials = Array.isArray(material) ? material : [material];
    for (const item of materials) {
      if (!(item instanceof THREE.MeshStandardMaterial)) continue;
      if (object.name === 'penguin-belly' || object.name === 'penguin-scarf' || object.name === 'glider-canopy') item.color.setHex(palette.belly);
      else if (object.name.includes('eye')) item.color.setHex(0x07121b);
      else if (object.name.includes('beak') || object.name.includes('foot')) item.color.setHex(palette.belly);
      else item.color.setHex(palette.body);
      item.transparent = true;
      item.opacity = palette.opacity;
      item.depthWrite = true;
      item.emissive.setHex(palette.emissive);
      item.emissiveIntensity = 0.28;
      item.needsUpdate = true;
    }
  });
}
