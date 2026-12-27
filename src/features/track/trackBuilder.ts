import * as THREE from 'three';
import {
  type ArmId,
  PIPE_ARC_ANGLE,
  type TrackFrame,
  type TrackModel,
  getPipeOffset,
} from './trackModel.ts';

export interface TrackBuilderOptions {
  chunkLength?: number;
  lookaheadChunks?: number;
  behindChunks?: number;
  longitudinalStep?: number;
  radialSegments?: number;
}

export interface TrackBuilderStats {
  activeChunks: number;
  totalBuiltChunks: number;
  totalDisposedChunks: number;
  activeGeometries: number;
}

export interface TrackPalette { rail: number; railGlow: number; scenery: number }

interface ChunkRecord {
  index: number;
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
}

interface SubRun {
  startS: number;
  endS: number;
  inFork: boolean;
  hasFloor: boolean;
  isRamp: boolean;
  isLandingPad: boolean;
  riskArm: 'left' | 'right' | null;
}

const DEFAULT_CHUNK_LENGTH = 36;
const DEFAULT_LOOKAHEAD_CHUNKS = 8;
const DEFAULT_BEHIND_CHUNKS = 2;
const DEFAULT_LONGITUDINAL_STEP = 2.0;
const DEFAULT_RADIAL_SEGMENTS = 18;
const PIPE_RIM_U = 1.08;

function hashChunk(seed: number, chunkIndex: number): () => number {
  let state = (seed ^ Math.imul(chunkIndex + 1, 0x9e3779b1)) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Streams and disposes 3D ice-track chunks, glossy curved pipe walls,
 * glider chasm rings, launch/landing markings, and distant arctic scenery
 * around the player's track distance `s` without WebGL memory leaks.
 */
export class TrackBuilder {
  private readonly model: TrackModel;
  private readonly scene: THREE.Scene;
  private readonly rootGroup = new THREE.Group();
  private readonly chunks = new Map<number, ChunkRecord>();

  private readonly chunkLength: number;
  private readonly lookaheadChunks: number;
  private readonly behindChunks: number;
  private readonly longitudinalStep: number;
  private readonly radialSegments: number;

  // Shared materials (created once, disposed in TrackBuilder.dispose())
  private readonly icePipeMaterial: THREE.MeshPhysicalMaterial;
  private readonly rimRailMaterial: THREE.MeshStandardMaterial;
  private readonly rampChevronMaterial: THREE.MeshStandardMaterial;
  private readonly landingPadMaterial: THREE.MeshStandardMaterial;
  private readonly glideRingMaterial: THREE.MeshStandardMaterial;
  private readonly mountainMaterial: THREE.MeshStandardMaterial;
  private readonly icebergMaterial: THREE.MeshPhysicalMaterial;

  private totalBuiltChunks = 0;
  private totalDisposedChunks = 0;
  private disposed = false;

  constructor(model: TrackModel, scene: THREE.Scene, options: TrackBuilderOptions = {}) {
    this.model = model;
    this.scene = scene;
    this.chunkLength = options.chunkLength ?? DEFAULT_CHUNK_LENGTH;
    this.lookaheadChunks = options.lookaheadChunks ?? DEFAULT_LOOKAHEAD_CHUNKS;
    this.behindChunks = options.behindChunks ?? DEFAULT_BEHIND_CHUNKS;
    this.longitudinalStep = options.longitudinalStep ?? DEFAULT_LONGITUDINAL_STEP;
    this.radialSegments = options.radialSegments ?? DEFAULT_RADIAL_SEGMENTS;

    this.rootGroup.name = 'SurfSlideTrackRoot';
    this.scene.add(this.rootGroup);

    this.icePipeMaterial = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 0.14,
      metalness: 0.06,
      clearcoat: 0.88,
      clearcoatRoughness: 0.1,
      reflectivity: 0.9,
      side: THREE.DoubleSide,
    });

    this.rimRailMaterial = new THREE.MeshStandardMaterial({
      color: 0xe6f9ff,
      roughness: 0.18,
      metalness: 0.05,
      emissive: 0x1a5f80,
      emissiveIntensity: 0.15,
    });

    this.rampChevronMaterial = new THREE.MeshStandardMaterial({
      color: 0x00f0ff,
      emissive: 0x00c8ff,
      emissiveIntensity: 0.75,
      roughness: 0.2,
      metalness: 0.1,
      side: THREE.DoubleSide,
    });

    this.landingPadMaterial = new THREE.MeshStandardMaterial({
      color: 0x7ef9ff,
      emissive: 0x1cb5e0,
      emissiveIntensity: 0.45,
      roughness: 0.22,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });

    this.glideRingMaterial = new THREE.MeshStandardMaterial({
      color: 0x72f5ff,
      emissive: 0x00d4ff,
      emissiveIntensity: 0.7,
      roughness: 0.2,
      metalness: 0.1,
      transparent: true,
      opacity: 0.82,
    });

    this.mountainMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.02,
      flatShading: true,
    });

    this.icebergMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x8be2ff,
      roughness: 0.18,
      metalness: 0.05,
      clearcoat: 0.65,
      clearcoatRoughness: 0.15,
      flatShading: true,
    });
  }

  /**
   * Streams in chunks ahead of `playerS` and disposes chunks behind `playerS`.
   */
  update(playerS: number): void {
    if (this.disposed) return;

    const currentChunk = Math.floor(Math.max(0, playerS) / this.chunkLength);
    const minChunk = Math.max(0, currentChunk - this.behindChunks);
    const maxChunk = currentChunk + this.lookaheadChunks;

    // Dispose out-of-range chunks first to keep memory bounded
    for (const [idx, chunk] of this.chunks.entries()) {
      if (idx < minChunk || idx > maxChunk) {
        this.disposeChunk(chunk);
        this.chunks.delete(idx);
      }
    }

    // Ensure model is generated before building chunks
    this.model.ensureGeneratedUpTo((maxChunk + 1) * this.chunkLength + 40);

    for (let idx = minChunk; idx <= maxChunk; idx++) {
      if (!this.chunks.has(idx)) {
        const chunk = this.buildChunk(idx);
        this.chunks.set(idx, chunk);
        this.rootGroup.add(chunk.group);
        this.totalBuiltChunks++;
      }
    }
  }

  /**
   * Unloads and disposes all active chunks (e.g., on Ride Again).
   */
  reset(): void {
    for (const chunk of this.chunks.values()) {
      this.disposeChunk(chunk);
    }
    this.chunks.clear();
  }

  /**
   * Disposes all active chunks, shared materials, and detaches from the scene.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();

    this.icePipeMaterial.dispose();
    this.rimRailMaterial.dispose();
    this.rampChevronMaterial.dispose();
    this.landingPadMaterial.dispose();
    this.glideRingMaterial.dispose();
    this.mountainMaterial.dispose();
    this.icebergMaterial.dispose();

    this.scene.remove(this.rootGroup);
  }

  getActiveChunkCount(): number {
    return this.chunks.size;
  }

  setPalette(palette: TrackPalette): void {
    this.rimRailMaterial.color.setHex(palette.rail);
    this.rimRailMaterial.emissive.setHex(palette.railGlow);
    this.rampChevronMaterial.color.setHex(palette.railGlow);
    this.rampChevronMaterial.emissive.setHex(palette.railGlow);
    this.landingPadMaterial.color.setHex(palette.rail);
    this.landingPadMaterial.emissive.setHex(palette.railGlow);
    this.glideRingMaterial.color.setHex(palette.rail);
    this.glideRingMaterial.emissive.setHex(palette.railGlow);
    this.icebergMaterial.color.setHex(palette.scenery);
    this.mountainMaterial.color.setHex(palette.scenery);
  }

  getStats(): TrackBuilderStats {
    let activeGeometries = 0;
    for (const chunk of this.chunks.values()) {
      activeGeometries += chunk.geometries.length;
    }
    return {
      activeChunks: this.chunks.size,
      totalBuiltChunks: this.totalBuiltChunks,
      totalDisposedChunks: this.totalDisposedChunks,
      activeGeometries,
    };
  }

  private disposeChunk(chunk: ChunkRecord): void {
    this.rootGroup.remove(chunk.group);
    for (const geom of chunk.geometries) {
      geom.dispose();
    }
    chunk.geometries.length = 0;
    chunk.group.clear();
    this.totalDisposedChunks++;
  }

  private buildChunk(chunkIndex: number): ChunkRecord {
    const startS = chunkIndex * this.chunkLength;
    const endS = startS + this.chunkLength;
    const group = new THREE.Group();
    group.name = `TrackChunk_${chunkIndex}`;
    const geometries: THREE.BufferGeometry[] = [];

    const runs = this.partitionChunkRuns(startS, endS);
    for (const run of runs) {
      if (run.hasFloor) {
        if (run.inFork) {
          this.addPipeArmMeshes(group, geometries, run.startS, run.endS, 'left', run.riskArm === 'left');
          this.addPipeArmMeshes(group, geometries, run.startS, run.endS, 'right', run.riskArm === 'right');
        } else {
          this.addPipeArmMeshes(group, geometries, run.startS, run.endS, 'main', false);
        }

        if (run.isRamp) {
          this.addRampMarkings(group, geometries, run.startS, run.endS);
        }
        if (run.isLandingPad) {
          this.addLandingMarkings(group, geometries, run.startS, run.endS);
        }
      } else {
        this.addChasmGlideRings(group, geometries, run.startS, run.endS);
      }
    }

    this.addArcticScenery(group, geometries, chunkIndex, startS, endS);

    return { index: chunkIndex, group, geometries };
  }

  private partitionChunkRuns(startS: number, endS: number): SubRun[] {
    const probeStep = 1.0;
    const runs: SubRun[] = [];

    const sampleState = (s: number) => {
      const f = this.model.sample(s, 'main');
      return {
        inFork: f.inFork,
        hasFloor: f.hasFloor,
        isRamp: f.isRamp,
        isLandingPad: f.isLandingPad,
        riskArm: f.riskArm,
      };
    };

    let curS = startS;
    let curState = sampleState(curS + 0.05);

    while (curS < endS - 1e-4) {
      let nextS = Math.min(endS, curS + probeStep);
      while (nextS < endS - 1e-4) {
        const probe = sampleState(Math.min(endS - 0.05, nextS + 0.05));
        if (
          probe.inFork !== curState.inFork ||
          probe.hasFloor !== curState.hasFloor ||
          probe.isRamp !== curState.isRamp ||
          probe.isLandingPad !== curState.isLandingPad
        ) {
          break;
        }
        nextS = Math.min(endS, nextS + probeStep);
      }

      runs.push({
        startS: curS,
        endS: nextS,
        ...curState,
      });

      curS = nextS;
      if (curS < endS - 1e-4) {
        curState = sampleState(Math.min(endS - 0.05, curS + 0.05));
      }
    }

    return runs;
  }

  private addPipeArmMeshes(
    group: THREE.Group,
    geometries: THREE.BufferGeometry[],
    startS: number,
    endS: number,
    arm: ArmId,
    isRiskArm: boolean
  ): void {
    const span = endS - startS;
    if (span < 0.2) return;

    const steps = Math.max(1, Math.ceil(span / this.longitudinalStep));
    const cols = this.radialSegments + 1;

    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const leftRimPoints: THREE.Vector3[] = [];
    const rightRimPoints: THREE.Vector3[] = [];

    const cCenter = new THREE.Color(isRiskArm ? 0x4fb8f0 : 0x5cc8f5);
    const cWall = new THREE.Color(isRiskArm ? 0xb8eeff : 0xd8f6ff);
    const cRiskEdge = new THREE.Color(0xff9f43);
    const cSafeEdge = new THREE.Color(0xf4fbff);
    const tempColor = new THREE.Color();
    const posVec = new THREE.Vector3();
    const normVec = new THREE.Vector3();

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const s = startS + span * t;
      const frame = this.model.sample(s, arm);

      for (let j = 0; j <= this.radialSegments; j++) {
        const uNorm = j / this.radialSegments; // 0..1
        const u = (uNorm * 2 - 1) * PIPE_RIM_U;
        const offset = getPipeOffset(u, frame.pipeRadius, PIPE_ARC_ANGLE);

        posVec
          .copy(frame.position)
          .addScaledVector(frame.right, offset.x)
          .addScaledVector(frame.up, offset.y);

        normVec
          .set(0, 0, 0)
          .addScaledVector(frame.right, offset.normalX)
          .addScaledVector(frame.up, offset.normalY)
          .normalize();

        positions.push(posVec.x, posVec.y, posVec.z);
        normals.push(normVec.x, normVec.y, normVec.z);
        uvs.push(uNorm, s * 0.05);

        const absU = Math.min(1, Math.abs(u));
        if (absU > 0.88) {
          const edgeBlend = (absU - 0.88) / 0.12;
          tempColor.copy(cWall).lerp(isRiskArm ? cRiskEdge : cSafeEdge, edgeBlend);
        } else {
          tempColor.copy(cCenter).lerp(cWall, absU * 0.9);
        }
        colors.push(tempColor.r, tempColor.g, tempColor.b);

        if (j === 0) leftRimPoints.push(posVec.clone());
        if (j === this.radialSegments) rightRimPoints.push(posVec.clone());
      }
    }

    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < this.radialSegments; j++) {
        const a = i * cols + j;
        const b = (i + 1) * cols + j;
        const c = (i + 1) * cols + (j + 1);
        const d = i * cols + (j + 1);
        indices.push(a, b, d);
        indices.push(b, c, d);
      }
    }

    const pipeGeo = new THREE.BufferGeometry();
    pipeGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    pipeGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    pipeGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    pipeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    pipeGeo.setIndex(indices);

    const pipeMesh = new THREE.Mesh(pipeGeo, this.icePipeMaterial);
    pipeMesh.receiveShadow = true;
    group.add(pipeMesh);
    geometries.push(pipeGeo);

    // Glossy raised ice rim rails along both pipe edges
    for (const rimPts of [leftRimPoints, rightRimPoints]) {
      if (rimPts.length >= 2) {
        const curve = new THREE.CatmullRomCurve3(rimPts);
        const railGeo = new THREE.TubeGeometry(curve, Math.max(4, steps), 0.22, 6, false);
        const railMesh = new THREE.Mesh(railGeo, this.rimRailMaterial);
        group.add(railMesh);
        geometries.push(railGeo);
      }
    }
  }

  private addRampMarkings(
    group: THREE.Group,
    geometries: THREE.BufferGeometry[],
    startS: number,
    endS: number
  ): void {
    const spacing = 6.0;
    for (let s = startS + 2.5; s < endS - 1.0; s += spacing) {
      const frame = this.model.sample(s, 'main');
      const stripGeo = new THREE.PlaneGeometry(frame.halfWidth * 0.85, 1.3);
      const stripMesh = new THREE.Mesh(stripGeo, this.rampChevronMaterial);

      this.orientOnTrackFrame(stripMesh, frame, 0.06);
      stripMesh.rotateX(-Math.PI / 2);
      group.add(stripMesh);
      geometries.push(stripGeo);
    }
  }

  private addLandingMarkings(
    group: THREE.Group,
    geometries: THREE.BufferGeometry[],
    startS: number,
    endS: number
  ): void {
    const spacing = 7.5;
    for (let s = startS + 3.0; s < endS - 2.0; s += spacing) {
      const frame = this.model.sample(s, 'main');
      const padGeo = new THREE.PlaneGeometry(frame.halfWidth * 1.1, 1.6);
      const padMesh = new THREE.Mesh(padGeo, this.landingPadMaterial);

      this.orientOnTrackFrame(padMesh, frame, 0.05);
      padMesh.rotateX(-Math.PI / 2);
      group.add(padMesh);
      geometries.push(padGeo);
    }
  }

  private addChasmGlideRings(
    group: THREE.Group,
    geometries: THREE.BufferGeometry[],
    startS: number,
    endS: number
  ): void {
    const spacing = 14.0;
    for (let s = startS + 6.0; s < endS - 4.0; s += spacing) {
      const frame = this.model.sample(s, 'main');
      const ringGeo = new THREE.TorusGeometry(4.2, 0.16, 8, 24);
      const ringMesh = new THREE.Mesh(ringGeo, this.glideRingMaterial);

      this.orientOnTrackFrame(ringMesh, frame, 1.4);
      group.add(ringMesh);
      geometries.push(ringGeo);
    }
  }

  private orientOnTrackFrame(obj: THREE.Object3D, frame: TrackFrame, upOffset: number): void {
    obj.position.copy(frame.position).addScaledVector(frame.up, upOffset);
    const basis = new THREE.Matrix4().makeBasis(
      frame.right,
      frame.up,
      frame.tangent.clone().negate()
    );
    obj.quaternion.setFromRotationMatrix(basis);
  }

  private addArcticScenery(
    group: THREE.Group,
    geometries: THREE.BufferGeometry[],
    chunkIndex: number,
    startS: number,
    endS: number
  ): void {
    const rng = hashChunk(this.model.getSeed(), chunkIndex);
    const midS = (startS + endS) * 0.5;
    const midFrame = this.model.sample(midS, 'main');

    // Distant arctic mountains (2 per chunk, alternating sides)
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const latDist = 52 + rng() * 75;
      const alongOffset = (rng() - 0.5) * this.chunkLength * 0.8;
      const radius = 16 + rng() * 22;
      const height = 28 + rng() * 44;

      const mtnGeo = this.createSnowMountainGeometry(radius, height);
      const mtnMesh = new THREE.Mesh(mtnGeo, this.mountainMaterial);

      mtnMesh.position
        .copy(midFrame.position)
        .addScaledVector(midFrame.right, side * latDist)
        .addScaledVector(midFrame.tangent, alongOffset);
      mtnMesh.position.y -= height * 0.28;
      mtnMesh.rotation.y = rng() * Math.PI * 2;

      group.add(mtnMesh);
      geometries.push(mtnGeo);
    }

    // Mid-distance angular icebergs
    const bergCount = midFrame.inGlider ? 3 : 2;
    for (let i = 0; i < bergCount; i++) {
      const side = rng() < 0.5 ? -1 : 1;
      const latDist = 24 + rng() * 28;
      const alongOffset = (rng() - 0.5) * this.chunkLength * 0.9;
      const size = 3.2 + rng() * 5.4;

      const bergGeo = new THREE.DodecahedronGeometry(size, 0);
      const bergMesh = new THREE.Mesh(bergGeo, this.icebergMaterial);

      bergMesh.position
        .copy(midFrame.position)
        .addScaledVector(midFrame.right, side * latDist)
        .addScaledVector(midFrame.tangent, alongOffset);
      bergMesh.position.y -= size * 0.35;
      bergMesh.scale.set(1 + rng() * 0.6, 0.7 + rng() * 0.9, 1 + rng() * 0.6);
      bergMesh.rotation.set(rng() * 0.4, rng() * Math.PI * 2, rng() * 0.4);

      group.add(bergMesh);
      geometries.push(bergGeo);
    }
  }

  private createSnowMountainGeometry(radius: number, height: number): THREE.BufferGeometry {
    const geo = new THREE.ConeGeometry(radius, height, 6, 2);
    const pos = geo.attributes.position;
    if (!pos) return geo;

    const colors: number[] = [];
    const snowColor = new THREE.Color(0xf3fbff);
    const glacierColor = new THREE.Color(0x88c8ea);
    const slateColor = new THREE.Color(0x4a7599);
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const normY = (y + height * 0.5) / height; // 0 at base, 1 at peak
      if (normY > 0.58) {
        tmp.copy(glacierColor).lerp(snowColor, (normY - 0.58) / 0.42);
      } else {
        tmp.copy(slateColor).lerp(glacierColor, normY / 0.58);
      }
      colors.push(tmp.r, tmp.g, tmp.b);
    }

    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return geo;
  }
}
