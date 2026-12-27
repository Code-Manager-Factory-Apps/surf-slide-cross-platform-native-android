import * as THREE from 'three';

export type TrackArm = 'main' | 'left' | 'right';
export type PowerUpType = 'flight' | 'super' | 'magnet';
export type DebugPowerUpType = PowerUpType | 'third';
export type RampKind = 'short' | 'big';

export interface TrackSample {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  normal: THREE.Vector3;
  binormal: THREE.Vector3;
  halfWidth: number;
  isGap?: boolean;
  isFork?: boolean;
}

export interface TrackSampler {
  sampleAt(s: number, u?: number, arm?: TrackArm): TrackSample;
  isGapAt?(s: number, arm?: TrackArm): boolean;
  isForkAt?(s: number): boolean;
  getHalfWidthAt?(s: number, arm?: TrackArm): number;
}

export interface FairnessLogEntry {
  s: number;
  arm: TrackArm;
  gapCenterU: number;
  gapWidth: number;
  minRequiredWidth: number;
  obstacleCount: number;
  passable: boolean;
}

export interface EntityUpdateInput {
  dt: number;
  playerS: number;
  playerU: number;
  playerY: number;
  playerArm: TrackArm;
  playerWorldPos: THREE.Vector3;
  playerSpeed: number;
  playerRadius?: number;
  superActive: boolean;
  magnetActive: boolean;
  flightActive: boolean;
  isAlive: boolean;
}

export interface EntityUpdateResult {
  fishCollected: number;
  fishPositions: THREE.Vector3[];
  powerUpsCollected: PowerUpType[];
  powerUpPositions: THREE.Vector3[];
  rampsTriggered: Array<{ kind: RampKind; position: THREE.Vector3 }>;
  boostPadsTriggered: THREE.Vector3[];
  nearMisses: Array<{ distance: number; position: THREE.Vector3 }>;
  smashedObstacles: THREE.Vector3[];
  crashed: boolean;
  crashPosition: THREE.Vector3 | null;
}

export const MAGNET_PULL_RADIUS = 14.5;
export const MIN_SPAWN_S = 155;
const SPAWN_AHEAD_DISTANCE = 150;
const DESPAWN_BEHIND_DISTANCE = 28;
const CHUNK_LENGTH = 26;
const DEFAULT_PLAYER_RADIUS = 0.55;
const NEAR_MISS_MARGIN = 1.25;
const POWERUP_COOLDOWN_S = 95;
const MAX_FAIRNESS_LOG_ENTRIES = 500;

interface FishEntity {
  id: number;
  s: number;
  u: number;
  arm: TrackArm;
  heightOffset: number;
  mesh: THREE.Group;
  collected: boolean;
  magnetized: boolean;
  worldPos: THREE.Vector3;
  phase: number;
}

interface ObstacleEntity {
  id: number;
  s: number;
  u: number;
  arm: TrackArm;
  halfWidthMeters: number;
  heightMeters: number;
  mesh: THREE.Group;
  smashed: boolean;
  nearMissChecked: boolean;
  worldPos: THREE.Vector3;
}

interface RampEntity {
  id: number;
  s: number;
  u: number;
  arm: TrackArm;
  halfWidthU: number;
  lengthS: number;
  kind: RampKind;
  mesh: THREE.Group;
  triggered: boolean;
  worldPos: THREE.Vector3;
}

interface BoostPadEntity {
  id: number;
  s: number;
  u: number;
  arm: TrackArm;
  halfWidthU: number;
  lengthS: number;
  mesh: THREE.Group;
  triggered: boolean;
  worldPos: THREE.Vector3;
}

interface PowerUpEntity {
  id: number;
  s: number;
  u: number;
  arm: TrackArm;
  type: PowerUpType;
  mesh: THREE.Group;
  collected: boolean;
  worldPos: THREE.Vector3;
  phase: number;
}

/**
 * Deterministic-friendly PRNG for balanced procedural entity placement.
 */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

export function normalizePowerUpType(type: DebugPowerUpType): PowerUpType {
  return type === 'third' ? 'magnet' : type;
}

/**
 * Manages all dynamic gameplay entities on the ice slide:
 * fish collectibles (with Magnet pull), provably fair obstacle hazards,
 * near-miss detection, short/big ramps, boost pads, and Flight/Super/Magnet power-ups.
 */
export class EntityManager {
  private readonly scene: THREE.Scene;
  private readonly track: TrackSampler;
  private readonly root: THREE.Group;

  private fish: FishEntity[] = [];
  private obstacles: ObstacleEntity[] = [];
  private ramps: RampEntity[] = [];
  private boostPads: BoostPadEntity[] = [];
  private powerUps: PowerUpEntity[] = [];
  private fairnessLog: FairnessLogEntry[] = [];

  private nextId = 1;
  private nextSpawnS = 26;
  private lastPowerUpS = MIN_SPAWN_S - POWERUP_COOLDOWN_S;
  private powerUpCycleIndex = 0;
  private rng = createSeededRng(20261227);
  private elapsed = 0;

  // Shared geometries & materials to minimize GPU memory and draw overhead
  private readonly fishBodyGeo = new THREE.ConeGeometry(0.28, 0.72, 10);
  private readonly fishTailGeo = new THREE.ConeGeometry(0.2, 0.34, 4);
  private readonly fishMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 0.45,
    metalness: 0.35,
    roughness: 0.25,
  });
  private readonly fishFinMat = new THREE.MeshStandardMaterial({
    color: 0xfbbf24,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.35,
    roughness: 0.35,
  });

  private readonly iceBlockGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly iceCrystalGeo = new THREE.OctahedronGeometry(0.65, 0);
  private readonly obstacleIceMat = new THREE.MeshStandardMaterial({
    color: 0x1e6091,
    emissive: 0x0a2e4d,
    emissiveIntensity: 0.22,
    roughness: 0.25,
    metalness: 0.1,
  });
  private readonly obstacleCapMat = new THREE.MeshStandardMaterial({
    color: 0xe0f2fe,
    roughness: 0.6,
  });
  private readonly obstacleDangerMat = new THREE.MeshStandardMaterial({
    color: 0xf43f5e,
    emissive: 0xbe123c,
    emissiveIntensity: 0.35,
    roughness: 0.35,
  });

  private readonly rampMat = new THREE.MeshStandardMaterial({
    color: 0x7dd3fc,
    emissive: 0x0284c7,
    emissiveIntensity: 0.28,
    roughness: 0.2,
    metalness: 0.15,
  });
  private readonly rampStripeMat = new THREE.MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xfacc15,
    emissiveIntensity: 0.75,
    roughness: 0.25,
  });

  private readonly boostPadMat = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    emissive: 0x06b6d4,
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });

  private readonly orbCoreGeo = new THREE.OctahedronGeometry(0.52, 1);
  private readonly orbRingGeo = new THREE.TorusGeometry(0.78, 0.075, 10, 28);
  private readonly powerUpMats: Record<PowerUpType, THREE.MeshStandardMaterial> = {
    flight: new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.85,
      roughness: 0.15,
      metalness: 0.3,
    }),
    super: new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xea580c,
      emissiveIntensity: 0.95,
      roughness: 0.15,
      metalness: 0.4,
    }),
    magnet: new THREE.MeshStandardMaterial({
      color: 0xe879f9,
      emissive: 0x9333ea,
      emissiveIntensity: 0.85,
      roughness: 0.15,
      metalness: 0.35,
    }),
  };

  constructor(scene: THREE.Scene, track: TrackSampler) {
    this.scene = scene;
    this.track = track;
    this.root = new THREE.Group();
    this.root.name = 'EntityManagerRoot';
    this.scene.add(this.root);

    // Orient fish cone along Z
    this.fishBodyGeo.rotateX(Math.PI / 2);
    this.fishTailGeo.rotateX(-Math.PI / 2);
  }

  public reset(startS = 0, seed = 20261227): void {
    this.clearAllEntities();
    this.fairnessLog = [];
    this.nextId = 1;
    this.nextSpawnS = Math.max(24, startS + 24);
    this.lastPowerUpS = MIN_SPAWN_S - POWERUP_COOLDOWN_S;
    this.powerUpCycleIndex = 0;
    this.rng = createSeededRng(seed);
    this.elapsed = 0;
  }

  public getFairnessLog(): FairnessLogEntry[] {
    return this.fairnessLog.slice();
  }

  public getStats(): {
    fish: number;
    obstacles: number;
    ramps: number;
    boostPads: number;
    powerUps: number;
    fairnessLogCount: number;
  } {
    return {
      fish: this.fish.length,
      obstacles: this.obstacles.length,
      ramps: this.ramps.length,
      boostPads: this.boostPads.length,
      powerUps: this.powerUps.length,
      fairnessLogCount: this.fairnessLog.length,
    };
  }

  /**
   * Spawns a power-up orb immediately ahead of the player (or at explicit `s`/`u`/`arm`)
   * for `?debug=1` testing. Supports 'flight', 'super', 'magnet', and 'third' (alias for 'magnet').
   */
  public spawnDebugPowerUp(
    type: DebugPowerUpType,
    s?: number,
    u = 0,
    arm: TrackArm = 'main',
    currentPlayerS = 0,
  ): PowerUpType {
    const normalized = normalizePowerUpType(type);
    const spawnS = s !== undefined ? s : currentPlayerS + 18;
    const clampedU = Math.max(-0.8, Math.min(0.8, u));
    this.spawnPowerUpOrb(spawnS, clampedU, arm, normalized);
    return normalized;
  }

  public update(input: EntityUpdateInput): EntityUpdateResult {
    const {
      dt,
      playerS,
      playerU,
      playerY,
      playerArm,
      playerWorldPos,
      superActive,
      magnetActive,
      flightActive,
      isAlive,
    } = input;

    const playerRadius = input.playerRadius ?? DEFAULT_PLAYER_RADIUS;
    this.elapsed += dt;

    // 1. Procedural spawning ahead of the player
    while (this.nextSpawnS < playerS + SPAWN_AHEAD_DISTANCE) {
      this.spawnChunk(this.nextSpawnS);
      this.nextSpawnS += CHUNK_LENGTH;
    }

    const result: EntityUpdateResult = {
      fishCollected: 0,
      fishPositions: [],
      powerUpsCollected: [],
      powerUpPositions: [],
      rampsTriggered: [],
      boostPadsTriggered: [],
      nearMisses: [],
      smashedObstacles: [],
      crashed: false,
      crashPosition: null,
    };

    // 2. Update & collect fish (with Magnet pull radius 14.5)
    for (let i = this.fish.length - 1; i >= 0; i--) {
      const f = this.fish[i];
      if (!f) continue;

      if (f.collected || f.s < playerS - DESPAWN_BEHIND_DISTANCE) {
        this.root.remove(f.mesh);
        this.fish.splice(i, 1);
        continue;
      }

      // Bob & spin
      const bob = Math.sin(this.elapsed * 3.8 + f.phase) * 0.16;
      if (!f.magnetized) {
        const sample = this.track.sampleAt(f.s, f.u, f.arm);
        f.worldPos.copy(sample.position).addScaledVector(sample.normal, f.heightOffset + bob);
      }

      if (isAlive && magnetActive) {
        const distToPlayer = f.worldPos.distanceTo(playerWorldPos);
        if (distToPlayer <= MAGNET_PULL_RADIUS) {
          f.magnetized = true;
          const pullFactor = Math.min(1, dt * 13.5);
          f.worldPos.lerp(playerWorldPos, pullFactor);
        }
      }

      f.mesh.position.copy(f.worldPos);
      f.mesh.rotation.y += dt * 3.2;

      if (isAlive) {
        const collectRadius = magnetActive ? 1.85 : 1.45;
        if (f.worldPos.distanceTo(playerWorldPos) <= collectRadius) {
          f.collected = true;
          result.fishCollected += 1;
          result.fishPositions.push(f.worldPos.clone());
          this.root.remove(f.mesh);
          this.fish.splice(i, 1);
        }
      }
    }

    // 3. Update & collect Power-Up Orbs
    for (let i = this.powerUps.length - 1; i >= 0; i--) {
      const p = this.powerUps[i];
      if (!p) continue;

      if (p.collected || p.s < playerS - DESPAWN_BEHIND_DISTANCE) {
        this.root.remove(p.mesh);
        this.powerUps.splice(i, 1);
        continue;
      }

      const bob = Math.sin(this.elapsed * 3.0 + p.phase) * 0.22;
      const sample = this.track.sampleAt(p.s, p.u, p.arm);
      p.worldPos.copy(sample.position).addScaledVector(sample.normal, 1.15 + bob);
      p.mesh.position.copy(p.worldPos);
      p.mesh.rotation.y += dt * 2.2;
      const ring = p.mesh.children[1];
      if (ring) {
        ring.rotation.x += dt * 2.6;
        ring.rotation.z += dt * 1.7;
      }

      if (isAlive && p.worldPos.distanceTo(playerWorldPos) <= 1.85) {
        p.collected = true;
        result.powerUpsCollected.push(p.type);
        result.powerUpPositions.push(p.worldPos.clone());
        this.root.remove(p.mesh);
        this.powerUps.splice(i, 1);
      }
    }

    // 4. Update & trigger Ramps
    for (let i = this.ramps.length - 1; i >= 0; i--) {
      const r = this.ramps[i];
      if (!r) continue;

      if (r.s < playerS - DESPAWN_BEHIND_DISTANCE) {
        this.root.remove(r.mesh);
        this.ramps.splice(i, 1);
        continue;
      }

      if (
        isAlive &&
        !r.triggered &&
        this.armsMatch(r.arm, playerArm) &&
        playerY < 1.35 &&
        Math.abs(playerS - r.s) <= r.lengthS * 0.55 &&
        Math.abs(playerU - r.u) <= r.halfWidthU + 0.14
      ) {
        r.triggered = true;
        result.rampsTriggered.push({
          kind: r.kind,
          position: r.worldPos.clone(),
        });
      }
    }

    // 5. Update & trigger Boost Pads
    for (let i = this.boostPads.length - 1; i >= 0; i--) {
      const b = this.boostPads[i];
      if (!b) continue;

      if (b.s < playerS - DESPAWN_BEHIND_DISTANCE) {
        this.root.remove(b.mesh);
        this.boostPads.splice(i, 1);
        continue;
      }

      if (
        isAlive &&
        !b.triggered &&
        this.armsMatch(b.arm, playerArm) &&
        playerY < 1.1 &&
        Math.abs(playerS - b.s) <= b.lengthS * 0.6 &&
        Math.abs(playerU - b.u) <= b.halfWidthU + 0.14
      ) {
        b.triggered = true;
        result.boostPadsTriggered.push(b.worldPos.clone());
      }
    }

    // 6. Update Obstacles: collision, Super smashing, and Near-Miss detection
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const o = this.obstacles[i];
      if (!o) continue;

      if (o.smashed || o.s < playerS - DESPAWN_BEHIND_DISTANCE) {
        this.root.remove(o.mesh);
        this.obstacles.splice(i, 1);
        continue;
      }

      if (!isAlive || !this.armsMatch(o.arm, playerArm)) continue;

      const ds = Math.abs(playerS - o.s);
      const sample = this.track.sampleAt(o.s, o.u, o.arm);
      const lateralDist = Math.abs(playerU - o.u) * sample.halfWidth;
      const combinedLateral = o.halfWidthMeters + playerRadius;

      // Height clearance: flying or high jump clears ground obstacles
      const clearsVertically = playerY > o.heightMeters + (flightActive ? 0.15 : 0.35);

      if (ds <= 1.25 && lateralDist <= combinedLateral && !clearsVertically) {
        if (superActive) {
          o.smashed = true;
          result.smashedObstacles.push(o.worldPos.clone());
          this.root.remove(o.mesh);
          this.obstacles.splice(i, 1);
          continue;
        } else {
          result.crashed = true;
          result.crashPosition = o.worldPos.clone();
          o.nearMissChecked = true;
          continue;
        }
      }

      // Near-miss detection when player passes the obstacle's s coordinate cleanly
      if (!o.nearMissChecked && playerS > o.s + 0.9 && !clearsVertically) {
        o.nearMissChecked = true;
        const edgeClearance = lateralDist - combinedLateral;
        if (edgeClearance > 0 && edgeClearance <= NEAR_MISS_MARGIN) {
          result.nearMisses.push({
            distance: edgeClearance,
            position: o.worldPos.clone(),
          });
        }
      }
    }

    return result;
  }

  private armsMatch(entityArm: TrackArm, playerArm: TrackArm): boolean {
    return entityArm === playerArm || entityArm === 'main' || playerArm === 'main';
  }

  private spawnChunk(chunkS: number): void {
    const isFork = this.track.isForkAt?.(chunkS) ?? this.track.sampleAt(chunkS, 0, 'main').isFork ?? false;
    const arms: TrackArm[] = isFork ? ['left', 'right'] : ['main'];

    for (const arm of arms) {
      const isGap = this.track.isGapAt?.(chunkS, arm) ?? this.track.sampleAt(chunkS, 0, arm).isGap ?? false;
      if (isGap) {
        // Spawn an aerial arc of fish over gaps
        this.spawnFishArc(chunkS, (this.rng() - 0.5) * 0.6, arm, 5, 2.2);
        continue;
      }

      const roll = this.rng();

      // Ramps (short or big)
      if (roll < 0.22) {
        const kind: RampKind = this.rng() < 0.42 ? 'big' : 'short';
        const rampU = (this.rng() - 0.5) * 0.9;
        this.spawnRamp(chunkS + 4, rampU, arm, kind);
        this.spawnFishArc(chunkS + 10, rampU, arm, 5, kind === 'big' ? 3.8 : 2.1);
      } else if (roll < 0.40) {
        // Boost pad + fish line
        const boostU = (this.rng() - 0.5) * 1.1;
        this.spawnBoostPad(chunkS + 4, boostU, arm);
        this.spawnFishLine(chunkS + 8, boostU, arm, 5);
      } else {
        // Fair obstacle row + fish line in the guaranteed gap
        const gapCenterU = this.spawnFairObstacleRow(chunkS + 8, arm);
        this.spawnFishLine(chunkS + 2, gapCenterU, arm, 4);
      }
    }

    // Power-up orbs only start spawning naturally at MIN_SPAWN_S (155)
    if (chunkS >= MIN_SPAWN_S && chunkS - this.lastPowerUpS >= POWERUP_COOLDOWN_S) {
      const types: PowerUpType[] = ['flight', 'super', 'magnet'];
      const chosenType = types[this.powerUpCycleIndex % types.length] ?? 'flight';
      this.powerUpCycleIndex += 1;
      const orbArm: TrackArm = isFork ? (this.rng() < 0.5 ? 'left' : 'right') : 'main';
      const orbU = (this.rng() - 0.5) * 0.9;
      if (!(this.track.isGapAt?.(chunkS + 14, orbArm) ?? false)) {
        this.spawnPowerUpOrb(chunkS + 14, orbU, orbArm, chosenType);
        this.lastPowerUpS = chunkS;
      }
    }
  }

  /**
   * Places an obstacle row with a provably passable navigable gap and logs it
   * in `fairnessLog` for `getFairnessLog()`.
   */
  private spawnFairObstacleRow(s: number, arm: TrackArm): number {
    const sample = this.track.sampleAt(s, 0, arm);
    const halfWidth = this.track.getHalfWidthAt?.(s, arm) ?? sample.halfWidth;
    const minRequiredWidth = Math.min(halfWidth * 0.72, DEFAULT_PLAYER_RADIUS * 2 + 1.7);

    // Guarantee a generous gap in normalized u coordinates
    const minGapU = minRequiredWidth / Math.max(1, halfWidth);
    const gapWidthU = Math.max(minGapU, 0.44 + this.rng() * 0.16);
    const gapCenterU = (this.rng() - 0.5) * (1.5 - gapWidthU);

    const desiredCount = arm === 'main' ? (this.rng() < 0.5 ? 2 : 3) : 1 + (this.rng() < 0.45 ? 1 : 0);
    const candidateOffsets = [-0.72, -0.32, 0.0, 0.32, 0.72];
    let placedCount = 0;

    for (const candidateU of candidateOffsets) {
      if (placedCount >= desiredCount) break;
      const obsHalfWidthMeters = 0.65 + this.rng() * 0.3;
      const obsHalfWidthU = obsHalfWidthMeters / Math.max(1, halfWidth);

      // Must stay inside track walls
      if (Math.abs(candidateU) + obsHalfWidthU > 0.92) continue;

      // Must NOT intrude on the guaranteed fair gap
      if (Math.abs(candidateU - gapCenterU) < gapWidthU * 0.5 + obsHalfWidthU) continue;

      this.createObstacleMesh(s, candidateU, arm, obsHalfWidthMeters);
      placedCount += 1;
    }

    const actualGapMeters = gapWidthU * halfWidth;
    this.fairnessLog.push({
      s,
      arm,
      gapCenterU,
      gapWidth: Number(actualGapMeters.toFixed(3)),
      minRequiredWidth: Number(minRequiredWidth.toFixed(3)),
      obstacleCount: placedCount,
      passable: actualGapMeters >= minRequiredWidth,
    });
    if (this.fairnessLog.length > MAX_FAIRNESS_LOG_ENTRIES) {
      this.fairnessLog.shift();
    }

    return gapCenterU;
  }

  private createObstacleMesh(s: number, u: number, arm: TrackArm, halfWidthMeters: number): void {
    const sample = this.track.sampleAt(s, u, arm);
    const group = new THREE.Group();
    const heightMeters = 1.25 + this.rng() * 0.55;

    const base = new THREE.Mesh(this.iceBlockGeo, this.obstacleIceMat);
    base.scale.set(halfWidthMeters * 1.9, heightMeters, 1.15);
    base.position.y = heightMeters * 0.5;
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);

    const crystal = new THREE.Mesh(this.iceCrystalGeo, this.obstacleCapMat);
    crystal.scale.set(halfWidthMeters * 0.95, 0.75, 0.75);
    crystal.position.y = heightMeters + 0.2;
    crystal.castShadow = true;
    group.add(crystal);

    const stripe = new THREE.Mesh(this.iceBlockGeo, this.obstacleDangerMat);
    stripe.scale.set(halfWidthMeters * 1.96, 0.18, 1.2);
    stripe.position.y = heightMeters * 0.55;
    group.add(stripe);

    this.orientOnTrack(group, sample);
    this.root.add(group);

    this.obstacles.push({
      id: this.nextId++,
      s,
      u,
      arm,
      halfWidthMeters,
      heightMeters,
      mesh: group,
      smashed: false,
      nearMissChecked: false,
      worldPos: sample.position.clone(),
    });
  }

  private spawnFishLine(startS: number, u: number, arm: TrackArm, count: number): void {
    for (let i = 0; i < count; i++) {
      const s = startS + i * 2.4;
      if (this.track.isGapAt?.(s, arm)) continue;
      this.createFish(s, u, arm, 0.72);
    }
  }

  private spawnFishArc(startS: number, u: number, arm: TrackArm, count: number, peakHeight: number): void {
    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 0.5;
      const s = startS + i * 2.5;
      const arcHeight = 0.8 + Math.sin(t * Math.PI) * peakHeight;
      this.createFish(s, u, arm, arcHeight);
    }
  }

  private createFish(s: number, u: number, arm: TrackArm, heightOffset: number): void {
    const sample = this.track.sampleAt(s, u, arm);
    const group = new THREE.Group();

    const body = new THREE.Mesh(this.fishBodyGeo, this.fishMat);
    group.add(body);

    const tail = new THREE.Mesh(this.fishTailGeo, this.fishFinMat);
    tail.position.z = -0.45;
    group.add(tail);

    const worldPos = sample.position.clone().addScaledVector(sample.normal, heightOffset);
    group.position.copy(worldPos);
    this.root.add(group);

    this.fish.push({
      id: this.nextId++,
      s,
      u,
      arm,
      heightOffset,
      mesh: group,
      collected: false,
      magnetized: false,
      worldPos,
      phase: s * 0.4,
    });
  }

  private spawnRamp(s: number, u: number, arm: TrackArm, kind: RampKind): void {
    const sample = this.track.sampleAt(s, u, arm);
    const lengthS = kind === 'big' ? 7.2 : 4.6;
    const widthMeters = kind === 'big' ? 3.4 : 2.6;
    const heightMeters = kind === 'big' ? 1.55 : 0.85;

    const group = new THREE.Group();
    const wedge = new THREE.Mesh(this.iceBlockGeo, this.rampMat);
    wedge.scale.set(widthMeters, heightMeters, lengthS);
    wedge.rotation.x = -Math.atan2(heightMeters, lengthS);
    wedge.position.y = heightMeters * 0.35;
    wedge.receiveShadow = true;
    group.add(wedge);

    const chevron = new THREE.Mesh(this.iceBlockGeo, this.rampStripeMat);
    chevron.scale.set(widthMeters * 0.72, 0.08, lengthS * 0.75);
    chevron.rotation.x = wedge.rotation.x;
    chevron.position.y = heightMeters * 0.65;
    group.add(chevron);

    this.orientOnTrack(group, sample);
    this.root.add(group);

    const halfWidthU = (widthMeters * 0.5) / Math.max(1, sample.halfWidth);
    this.ramps.push({
      id: this.nextId++,
      s,
      u,
      arm,
      halfWidthU,
      lengthS,
      kind,
      mesh: group,
      triggered: false,
      worldPos: sample.position.clone(),
    });
  }

  private spawnBoostPad(s: number, u: number, arm: TrackArm): void {
    const sample = this.track.sampleAt(s, u, arm);
    const widthMeters = 2.4;
    const lengthS = 4.8;

    const group = new THREE.Group();
    const pad = new THREE.Mesh(this.iceBlockGeo, this.boostPadMat);
    pad.scale.set(widthMeters, 0.08, lengthS);
    pad.position.y = 0.06;
    group.add(pad);

    this.orientOnTrack(group, sample);
    this.root.add(group);

    const halfWidthU = (widthMeters * 0.5) / Math.max(1, sample.halfWidth);
    this.boostPads.push({
      id: this.nextId++,
      s,
      u,
      arm,
      halfWidthU,
      lengthS,
      mesh: group,
      triggered: false,
      worldPos: sample.position.clone(),
    });
  }

  private spawnPowerUpOrb(s: number, u: number, arm: TrackArm, type: PowerUpType): void {
    const sample = this.track.sampleAt(s, u, arm);
    const mat = this.powerUpMats[type];
    const group = new THREE.Group();

    const core = new THREE.Mesh(this.orbCoreGeo, mat);
    group.add(core);

    const ring = new THREE.Mesh(this.orbRingGeo, mat);
    group.add(ring);

    const worldPos = sample.position.clone().addScaledVector(sample.normal, 1.15);
    group.position.copy(worldPos);
    this.root.add(group);

    this.powerUps.push({
      id: this.nextId++,
      s,
      u,
      arm,
      type,
      mesh: group,
      collected: false,
      worldPos,
      phase: s * 0.25,
    });
  }

  private orientOnTrack(group: THREE.Group, sample: TrackSample): void {
    group.position.copy(sample.position);
    const basis = new THREE.Matrix4().makeBasis(sample.binormal, sample.normal, sample.tangent);
    group.quaternion.setFromRotationMatrix(basis);
  }

  private clearAllEntities(): void {
    for (const f of this.fish) this.root.remove(f.mesh);
    for (const o of this.obstacles) this.root.remove(o.mesh);
    for (const r of this.ramps) this.root.remove(r.mesh);
    for (const b of this.boostPads) this.root.remove(b.mesh);
    for (const p of this.powerUps) this.root.remove(p.mesh);
    this.fish = [];
    this.obstacles = [];
    this.ramps = [];
    this.boostPads = [];
    this.powerUps = [];
  }

  public dispose(): void {
    this.clearAllEntities();
    this.scene.remove(this.root);

    this.fishBodyGeo.dispose();
    this.fishTailGeo.dispose();
    this.fishMat.dispose();
    this.fishFinMat.dispose();
    this.iceBlockGeo.dispose();
    this.iceCrystalGeo.dispose();
    this.obstacleIceMat.dispose();
    this.obstacleCapMat.dispose();
    this.obstacleDangerMat.dispose();
    this.rampMat.dispose();
    this.rampStripeMat.dispose();
    this.boostPadMat.dispose();
    this.orbCoreGeo.dispose();
    this.orbRingGeo.dispose();
    this.powerUpMats.flight.dispose();
    this.powerUpMats.super.dispose();
    this.powerUpMats.magnet.dispose();
  }
}
