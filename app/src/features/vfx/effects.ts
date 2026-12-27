import * as THREE from 'three';

export interface EffectsUpdateInput {
  dt: number;
  playerPos: THREE.Vector3;
  playerForward: THREE.Vector3;
  playerSpeed: number;
  isGrounded: boolean;
  isAlive: boolean;
  boostActive?: boolean;
  superActive?: boolean;
  flightActive?: boolean;
  cameraPos?: THREE.Vector3;
}

interface ParticleSlot {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  gravity: number;
  startScale: number;
  endScale: number;
  color: THREE.Color;
}

interface StreakSlot {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  speedMultiplier: number;
  length: number;
}

const MAX_PARTICLES = 320;
const MAX_STREAKS = 48;
const SNOW_SPRAY_INTERVAL = 0.022;
const SUN_OFFSET = new THREE.Vector3(38, 62, 24);

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  varying vec3 vWorldDir;

  void main() {
    float h = clamp(vWorldDir.y, 0.0, 1.0);
    vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.28, h));
    col = mix(col, uTopColor, smoothstep(0.24, 0.88, h));

    float sunDot = max(dot(normalize(vWorldDir), normalize(uSunDir)), 0.0);
    float sunHalo = pow(sunDot, 16.0) * 0.28;
    float sunDisc = smoothstep(0.9965, 0.9992, sunDot) * 0.85;
    col += uSunColor * (sunHalo + sunDisc);

    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * Manages the arctic atmosphere (sky dome, directional sun + hemisphere lighting)
 * and zero-allocation pooled 3D VFX (snow spray, speed streaks, coin burst,
 * glider pop, landing splash, and crash/smash bursts).
 */
export class EffectsManager {
  private readonly scene: THREE.Scene;
  private readonly root: THREE.Group;

  // Atmosphere & Lighting
  private readonly skyDome: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly sunTarget: THREE.Object3D;

  // Pooled particles (snow spray, coin burst, glider pop, landing splash, crash/smash)
  private readonly particleGeo: THREE.IcosahedronGeometry;
  private readonly particleMat: THREE.MeshBasicMaterial;
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly particles: ParticleSlot[] = [];
  private particleCursor = 0;

  // Pooled speed streaks
  private readonly streakGeo: THREE.BoxGeometry;
  private readonly streakMat: THREE.MeshBasicMaterial;
  private readonly streakMesh: THREE.InstancedMesh;
  private readonly streaks: StreakSlot[] = [];
  private streakCursor = 0;

  private snowSprayAccumulator = 0;
  private streakAccumulator = 0;

  // Reusable scratch objects (zero per-frame heap allocations)
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpColor = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.root.name = 'EffectsManagerRoot';
    this.scene.add(this.root);

    // 1. Arctic Sky Dome
    const skyGeo = new THREE.SphereGeometry(420, 24, 16);
    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(0x1b6ca8) },
        uMidColor: { value: new THREE.Color(0x6ec3f4) },
        uHorizonColor: { value: new THREE.Color(0xdcf3ff) },
        uSunDir: { value: SUN_OFFSET.clone().normalize() },
        uSunColor: { value: new THREE.Color(0xfff4d6) },
      },
    });
    this.skyDome = new THREE.Mesh(skyGeo, this.skyMat);
    this.skyDome.frustumCulled = false;
    this.root.add(this.skyDome);

    // Subtle arctic horizon fog
    if (!this.scene.fog) {
      this.scene.fog = new THREE.FogExp2(0xdcf3ff, 0.0036);
    }

    // 2. Hemisphere + Directional Sun Lighting
    this.hemiLight = new THREE.HemisphereLight(0xcbeeff, 0x76b3d6, 0.95);
    this.root.add(this.hemiLight);

    this.sunTarget = new THREE.Object3D();
    this.root.add(this.sunTarget);

    this.sunLight = new THREE.DirectionalLight(0xfff6e8, 1.5);
    this.sunLight.position.copy(SUN_OFFSET);
    this.sunLight.target = this.sunTarget;
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 160;
    const d = 28;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0008;
    this.root.add(this.sunLight);

    // 3. Instanced Particle Pool
    this.particleGeo = new THREE.IcosahedronGeometry(0.16, 0);
    this.particleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
    });
    this.particleMesh = new THREE.InstancedMesh(this.particleGeo, this.particleMat, MAX_PARTICLES);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        age: 0,
        maxAge: 0.5,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        gravity: 9.8,
        startScale: 1,
        endScale: 0,
        color: new THREE.Color(0xffffff),
      });
      this.tmpMatrix.makeScale(0, 0, 0);
      this.particleMesh.setMatrixAt(i, this.tmpMatrix);
      this.particleMesh.setColorAt(i, this.tmpColor.setHex(0xffffff));
    }
    this.root.add(this.particleMesh);

    // 4. Instanced Speed Streaks Pool
    this.streakGeo = new THREE.BoxGeometry(0.045, 0.045, 1.0);
    this.streakMat = new THREE.MeshBasicMaterial({
      color: 0xe0f7ff,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.streakMesh = new THREE.InstancedMesh(this.streakGeo, this.streakMat, MAX_STREAKS);
    this.streakMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.streakMesh.frustumCulled = false;

    for (let i = 0; i < MAX_STREAKS; i++) {
      this.streaks.push({
        active: false,
        age: 0,
        maxAge: 0.3,
        pos: new THREE.Vector3(),
        speedMultiplier: 1,
        length: 2.5,
      });
      this.tmpMatrix.makeScale(0, 0, 0);
      this.streakMesh.setMatrixAt(i, this.tmpMatrix);
    }
    this.root.add(this.streakMesh);
  }

  public reset(): void {
    this.snowSprayAccumulator = 0;
    this.streakAccumulator = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (p) p.active = false;
      this.tmpMatrix.makeScale(0, 0, 0);
      this.particleMesh.setMatrixAt(i, this.tmpMatrix);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < MAX_STREAKS; i++) {
      const s = this.streaks[i];
      if (s) s.active = false;
      this.tmpMatrix.makeScale(0, 0, 0);
      this.streakMesh.setMatrixAt(i, this.tmpMatrix);
    }
    this.streakMesh.instanceMatrix.needsUpdate = true;
  }

  public update(input: EffectsUpdateInput): void {
    const {
      dt,
      playerPos,
      playerForward,
      playerSpeed,
      isGrounded,
      isAlive,
      boostActive = false,
      superActive = false,
      flightActive = false,
      cameraPos,
    } = input;

    // Keep sky dome and sun shadow frustum centered on the player
    const anchor = cameraPos ?? playerPos;
    this.skyDome.position.copy(anchor);
    this.sunTarget.position.copy(playerPos);
    this.sunLight.position.copy(playerPos).add(SUN_OFFSET);

    // Continuous snow spray when sliding on ice
    if (isAlive && isGrounded && playerSpeed > 6) {
      this.snowSprayAccumulator += dt;
      while (this.snowSprayAccumulator >= SNOW_SPRAY_INTERVAL) {
        this.snowSprayAccumulator -= SNOW_SPRAY_INTERVAL;
        this.emitSnowSpraySample(playerPos, playerForward, playerSpeed);
      }
    }

    // Speed streaks when moving fast or using boost/super/flight
    const speedIntensity = Math.max(
      0,
      (playerSpeed - 24) / 18 + (boostActive ? 0.65 : 0) + (superActive ? 0.45 : 0) + (flightActive ? 0.35 : 0),
    );
    if (isAlive && speedIntensity > 0.15) {
      const interval = Math.max(0.016, 0.085 - speedIntensity * 0.04);
      this.streakAccumulator += dt;
      while (this.streakAccumulator >= interval) {
        this.streakAccumulator -= interval;
        this.spawnSpeedStreak(playerPos, playerForward, speedIntensity);
      }
    }

    // Update particles
    let particlesDirty = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p || !p.active) continue;

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.tmpMatrix.makeScale(0, 0, 0);
        this.particleMesh.setMatrixAt(i, this.tmpMatrix);
        particlesDirty = true;
        continue;
      }

      p.vel.y -= p.gravity * dt;
      p.pos.addScaledVector(p.vel, dt);

      const t = p.age / p.maxAge;
      const scale = p.startScale + (p.endScale - p.startScale) * t;
      this.tmpScale.setScalar(Math.max(0.001, scale));
      this.tmpQuat.identity();
      this.tmpMatrix.compose(p.pos, this.tmpQuat, this.tmpScale);
      this.particleMesh.setMatrixAt(i, this.tmpMatrix);
      particlesDirty = true;
    }

    if (particlesDirty) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
    }

    // Update speed streaks
    let streaksDirty = false;
    this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), playerForward);
    for (let i = 0; i < MAX_STREAKS; i++) {
      const s = this.streaks[i];
      if (!s || !s.active) continue;

      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.tmpMatrix.makeScale(0, 0, 0);
        this.streakMesh.setMatrixAt(i, this.tmpMatrix);
        streaksDirty = true;
        continue;
      }

      s.pos.addScaledVector(playerForward, -dt * Math.max(25, playerSpeed * 1.45 * s.speedMultiplier));
      const fade = 1 - s.age / s.maxAge;
      this.tmpScale.set(1, 1, s.length * fade);
      this.tmpMatrix.compose(s.pos, this.tmpQuat, this.tmpScale);
      this.streakMesh.setMatrixAt(i, this.tmpMatrix);
      streaksDirty = true;
    }

    if (streaksDirty) {
      this.streakMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public emitCoinBurst(position: THREE.Vector3): void {
    this.emitRadialBurst(position, 12, 0xfacc15, 0x38bdf8, 4.2, 0.38, 1.15);
  }

  public emitGliderPop(position: THREE.Vector3): void {
    this.emitRadialBurst(position, 18, 0x7dd3fc, 0xffffff, 5.5, 0.45, 1.35);
  }

  public emitLandingSplash(position: THREE.Vector3, strength = 1): void {
    const count = Math.min(26, Math.round(14 * Math.max(0.6, strength)));
    this.emitRadialBurst(position, count, 0xf0f9ff, 0xbae6fd, 5.0 * strength, 0.48, 1.45);
  }

  public emitCrashBurst(position: THREE.Vector3): void {
    this.emitRadialBurst(position, 32, 0xf43f5e, 0xe0f2fe, 8.2, 0.65, 1.9);
  }

  public emitSmashBurst(position: THREE.Vector3): void {
    this.emitRadialBurst(position, 28, 0xfbbf24, 0xf97316, 9.0, 0.55, 2.0);
  }

  public emitPowerUpBurst(position: THREE.Vector3, type: 'flight' | 'super' | 'magnet'): void {
    if (type === 'flight') {
      this.emitRadialBurst(position, 22, 0x38bdf8, 0xe0f2fe, 6.2, 0.52, 1.6);
    } else if (type === 'super') {
      this.emitRadialBurst(position, 24, 0xfbbf24, 0xf97316, 6.8, 0.52, 1.75);
    } else {
      this.emitRadialBurst(position, 22, 0xe879f9, 0xa855f7, 6.2, 0.52, 1.6);
    }
  }

  public getActiveCounts(): { particles: number; streaks: number } {
    let particles = 0;
    for (const p of this.particles) if (p.active) particles++;
    let streaks = 0;
    for (const s of this.streaks) if (s.active) streaks++;
    return { particles, streaks };
  }

  private emitSnowSpraySample(
    playerPos: THREE.Vector3,
    playerForward: THREE.Vector3,
    playerSpeed: number,
  ): void {
    this.tmpRight.crossVectors(playerForward, this.tmpUp).normalize();
    const side = (Math.random() - 0.5) * 0.75;
    this.tmpPos
      .copy(playerPos)
      .addScaledVector(playerForward, -0.55)
      .addScaledVector(this.tmpRight, side);
    this.tmpPos.y += 0.12;

    this.tmpVel
      .copy(playerForward)
      .multiplyScalar(-playerSpeed * 0.18)
      .addScaledVector(this.tmpRight, side * 2.4);
    this.tmpVel.y = 1.4 + Math.random() * 1.8;

    this.spawnParticle(
      this.tmpPos,
      this.tmpVel,
      0.34 + Math.random() * 0.18,
      7.5,
      0.85,
      0.1,
      Math.random() < 0.7 ? 0xf8fafc : 0xbae6fd,
    );
  }

  private spawnSpeedStreak(
    playerPos: THREE.Vector3,
    playerForward: THREE.Vector3,
    intensity: number,
  ): void {
    const slot = this.streaks[this.streakCursor];
    this.streakCursor = (this.streakCursor + 1) % MAX_STREAKS;
    if (!slot) return;

    this.tmpRight.crossVectors(playerForward, this.tmpUp).normalize();
    const lateral = (Math.random() < 0.5 ? -1 : 1) * (2.6 + Math.random() * 5.2);
    const vertical = 0.6 + Math.random() * 3.8;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = 0.22 + Math.random() * 0.14;
    slot.speedMultiplier = 1 + Math.min(1, intensity * 0.5);
    slot.length = 2.2 + Math.min(3.5, intensity * 1.8);
    slot.pos
      .copy(playerPos)
      .addScaledVector(playerForward, 14 + Math.random() * 10)
      .addScaledVector(this.tmpRight, lateral);
    slot.pos.y += vertical;
  }

  private emitRadialBurst(
    origin: THREE.Vector3,
    count: number,
    primaryHex: number,
    secondaryHex: number,
    speed: number,
    maxAge: number,
    startScale: number,
  ): void {
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.75;
      const spd = speed * (0.45 + Math.random() * 0.75);

      this.tmpVel.set(
        Math.sin(phi) * Math.cos(theta) * spd,
        Math.cos(phi) * spd + 1.4,
        Math.sin(phi) * Math.sin(theta) * spd,
      );

      this.spawnParticle(
        origin,
        this.tmpVel,
        maxAge * (0.75 + Math.random() * 0.45),
        10.5,
        startScale * (0.75 + Math.random() * 0.45),
        0.05,
        i % 2 === 0 ? primaryHex : secondaryHex,
      );
    }
  }

  private spawnParticle(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    maxAge: number,
    gravity: number,
    startScale: number,
    endScale: number,
    colorHex: number,
  ): void {
    const slot = this.particles[this.particleCursor];
    const index = this.particleCursor;
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
    if (!slot) return;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = maxAge;
    slot.pos.copy(pos);
    slot.vel.copy(vel);
    slot.gravity = gravity;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.color.setHex(colorHex);

    this.particleMesh.setColorAt(index, slot.color);
    if (this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.scene.remove(this.root);
    this.skyDome.geometry.dispose();
    this.skyMat.dispose();
    this.particleGeo.dispose();
    this.particleMat.dispose();
    this.streakGeo.dispose();
    this.streakMat.dispose();
  }
}
