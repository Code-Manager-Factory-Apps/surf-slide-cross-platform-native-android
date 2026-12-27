import * as THREE from 'three';
import { TrackBuilder } from './features/track/trackBuilder';
import { TrackModel, type ArmId } from './features/track/trackModel';
import { createJumpState, hazardOutcome, requestJump, steerFromDrag, steerFromKey, stepJump } from './features/input/jumpPhysics';
import { GHOST_STYLES, PLAYER, POWERUPS, SCORE, SPEED } from './shared/constants';
import { CAMERA, STAGE } from './shared/constants';
import { BIOMES, biomeForStage, stageForDistanceState, type Biome } from './features/stages/biomes';
import type { GhostRun } from './shared/types';
import { initGameStorage, loadGhostRuns, loadStats, saveBest, saveGhostRun, saveMuted } from './storage/gameStorage';

export type GhostVisualStyle = (typeof GHOST_STYLES)[number];

/** Builds the high contrast, testable scene layers used for replay penguins. */
export function createGhostVisual(style: GhostVisualStyle): THREE.Group {
  const group = new THREE.Group();
  group.name = `Ghost-${style.id}`;
  group.userData.ghostStyle = style.id;
  const bodyGeometry = new THREE.SphereGeometry(0.72, 20, 16);
  bodyGeometry.scale(0.78, 1.16, 0.62);
  const body = new THREE.Mesh(bodyGeometry, new THREE.MeshStandardMaterial({
    color: style.body, emissive: style.body, emissiveIntensity: 0.2,
    transparent: true, opacity: style.opacity, depthWrite: true, roughness: 0.48,
  }));
  body.name = 'ghost-saturated-body';
  body.position.y = 0.85;
  group.add(body);
  const belly = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12), new THREE.MeshStandardMaterial({
    color: style.accent, emissive: style.accent, emissiveIntensity: 0.12,
    transparent: true, opacity: style.opacity, depthWrite: true, roughness: 0.55,
  }));
  belly.name = 'ghost-accent-belly'; belly.scale.set(0.78, 0.92, 0.36); belly.position.set(0, 0.78, 0.32); group.add(belly);
  const shellGeometry = bodyGeometry.clone(); shellGeometry.scale(1.075, 1.075, 1.075);
  const shell = new THREE.Mesh(shellGeometry, new THREE.MeshBasicMaterial({
    color: style.rim, side: THREE.BackSide, transparent: true, opacity: style.rimOpacity,
    depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  shell.name = 'ghost-glowing-outline-shell'; shell.position.y = 0.85; group.add(shell);
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 32), new THREE.MeshBasicMaterial({
    color: style.body, transparent: true, opacity: 0.3, depthWrite: false,
  }));
  shadow.name = 'ghost-ground-shadow-ellipse'; shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(0.92, 0.43, 1); shadow.position.y = 0.035; group.add(shadow);
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 80;
  const context = canvas.getContext('2d');
  if (context) {
    context.font = 'bold 42px system-ui, sans-serif'; context.textAlign = 'center';
    context.fillStyle = '#ffffff'; context.strokeStyle = style.body; context.lineWidth = 9;
    context.strokeText(style.label, 128, 54); context.fillText(style.label, 128, 54);
  }
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthTest: false }));
  label.name = 'ghost-floating-label'; label.scale.set(1.55, 0.48, 1); label.position.set(0, 2.15, 0); group.add(label);
  return group;
}

interface GameState {
  running: boolean; score: number; distance: number; coins: number; speed: number;
  mode: string; arm: ArmId; gliding: boolean; best: number; lateral: number;
  paused: boolean; muted: boolean; nearMisses: number; activePowerUp: string | null;
  powerUpTimeLeft: number; airTime: number; lastAirTime: number; ghostCount: number;
  ghostDistances: number[]; fairness: number;
  stage: number; stageName: string;
}

const state: GameState = {
  running: false, score: 0, distance: 0, coins: 0, speed: SPEED.INITIAL,
  mode: 'menu', arm: 'main', gliding: false, best: loadStats().bestScore, lateral: 0,
  paused: false, muted: loadStats().muted, nearMisses: 0, activePowerUp: null,
  powerUpTimeLeft: 0, airTime: 0, lastAirTime: 0, ghostCount: 0, ghostDistances: [], fairness: 0,
  stage: 1, stageName: BIOMES[0]!.name,
};

const model = new TrackModel();
let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let track: TrackBuilder | null = null;
let player: THREE.Group | null = null;
let ghosts: Array<{ group: THREE.Group; run: GhostRun; index: number }> = [];
let previousTime = 0;
const jump = createJumpState();
let forkLocked = false;
let runFrames: Array<{ distance: number; lateral: number; arm: ArmId; height: number }> = [];
let lastEventDistance = -100;
let audioContext: AudioContext | null = null;
let audioGain: GainNode | null = null;
let ambientLight: THREE.HemisphereLight | null = null;
let sunLight: THREE.DirectionalLight | null = null;
let stageFrom: Biome = BIOMES[0]!;
let stageTo: Biome = BIOMES[0]!;
let stageTransition = 1;
let stageAnnouncementLeft = 0;

const $ = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

function installMinimalStyles(): void {
  const style = document.createElement('style');
  style.textContent = `html,body,#app{margin:0;width:100%;height:100%;overflow:hidden;background:#9bdcf5;font-family:system-ui,sans-serif}#game-canvas{position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none}.modal-overlay{position:fixed;inset:0;display:grid;place-items:center;background:linear-gradient(180deg,#071d38a8,#071d38c9);z-index:3;padding:18px;box-sizing:border-box}.modal-overlay[hidden],[hidden]{display:none!important}.modal-card{max-width:480px;width:min(100%,480px);box-sizing:border-box;padding:24px;border:1px solid #bceaff88;border-radius:24px;background:#082949ed;color:#f5fbff;text-align:center;box-shadow:0 24px 80px #06192c77}.game-title,.modal-title{letter-spacing:.08em}.game-subtitle,.controls-hint,.ghost-status,.tap-prompt{color:#c3eaff}.menu-stats,.results-grid{display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin:16px 0}.stat-chip,.result-item{padding:10px 14px;border-radius:14px;background:#ffffff13;display:grid;gap:4px}.stat-label{font-size:11px;letter-spacing:.12em;color:#9bdcf5}.stat-val{font-size:20px;font-weight:800}.menu-actions,.modal-actions{display:grid;gap:10px;margin-top:18px}.btn-primary,.btn-secondary,.btn-ghost{padding:14px;border:0;border-radius:14px;font-weight:800;font-size:16px;cursor:pointer}.btn-primary{background:#45d5e8;color:#07314a}.btn-secondary{background:#ffffff20;color:white}.btn-ghost{background:transparent;color:#c3eaff}.hud{position:fixed;z-index:2;inset:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) auto env(safe-area-inset-left,0px);padding:12px;pointer-events:none;color:white}.hud-top-row{display:flex;justify-content:space-between;gap:8px}.hud-metrics{display:flex;gap:6px;flex-wrap:wrap}.hud-pill{display:grid;padding:7px 10px;background:#062948cf;border:1px solid #bdefff55;border-radius:12px;min-width:50px}.hud-label{font-size:9px;color:#a8e8f7}.hud-value{font-size:15px;font-weight:800}.hud-actions{display:flex;gap:6px}.icon-btn{pointer-events:auto;border:0;border-radius:12px;background:#062948cf;color:white;font-size:18px;width:42px;height:42px}.standings-pill{margin:10px auto;width:max-content;max-width:100%;padding:8px 12px;border-radius:20px;background:#062948c9;font-size:11px;display:flex;gap:7px;flex-wrap:wrap;justify-content:center}.standing-best{color:#59fff0}.standing-second{color:#db9cff}.powerup-hud,.hud-callout{position:fixed;top:100px;left:50%;transform:translateX(-50%);background:#062948dd;border-radius:16px;padding:10px 15px;text-align:center}.hud-callout{top:150px;color:#fff4a8;font-weight:800}.steer-hint{position:fixed;top:auto;bottom:max(12px,env(safe-area-inset-bottom,0px));left:50%;transform:translateX(-50%);background:#062948dd;border-radius:16px;padding:8px 12px;text-align:center;white-space:nowrap}.stage-label{display:block;color:#9ef5ff;font-size:10px;font-weight:800;letter-spacing:.06em}.stage-banner{position:fixed;z-index:2;left:50%;top:clamp(115px,20vh,190px);transform:translate(-50%,-20px);opacity:0;pointer-events:none;padding:12px 20px;border:1px solid #bdefff77;border-radius:16px;background:#062948dd;color:#fff;font-weight:900;letter-spacing:.07em;white-space:nowrap;transition:opacity .24s ease,transform .24s ease}.stage-banner.visible{opacity:1;transform:translate(-50%,0)}.modal-card .result-item-wide{flex-basis:100%}@media(min-width:700px){.menu-actions,.modal-actions{grid-template-columns:1fr 1fr}.menu-card .menu-actions{grid-template-columns:1fr 1fr}}@media(max-width:520px){.hud{padding:calc(env(safe-area-inset-top,0px) + 6px) calc(env(safe-area-inset-right,0px) + 6px) 6px calc(env(safe-area-inset-left,0px) + 6px)}.hud-top-row{gap:4px;align-items:flex-start}.hud-metrics{gap:3px;flex-wrap:nowrap;min-width:0}.hud-pill{min-width:0;padding:4px 5px;border-radius:9px}.hud-label{font-size:8px;letter-spacing:0}.hud-value{font-size:12px}.icon-btn{width:34px;height:34px;font-size:15px}.standings-pill{margin:6px auto 0;padding:5px 7px;gap:4px;font-size:9px;white-space:nowrap;flex-wrap:nowrap}.powerup-hud{top:70px;padding:6px 10px}.hud-callout{top:116px;margin:0;padding:7px 13px}.steer-hint{top:82px;bottom:auto;padding:5px 9px;border-radius:10px;font-size:10px;max-width:calc(100vw - 16px)}.stage-banner{top:160px;font-size:13px;padding:10px 13px}}`;
  document.head.append(style);
}

function makePenguin(): THREE.Group {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.72, 24, 18), new THREE.MeshStandardMaterial({ color: 0x1f2d4a, roughness: 0.56 }));
  body.scale.set(0.8, 1.16, 0.66); body.position.y = 0.82; group.add(body);
  const belly = new THREE.Mesh(new THREE.SphereGeometry(0.48, 20, 14), new THREE.MeshStandardMaterial({ color: 0xf7fbff, roughness: 0.62 }));
  belly.scale.set(0.8, 0.95, 0.34); belly.position.set(0, 0.76, 0.34); group.add(belly);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.34, 8), new THREE.MeshStandardMaterial({ color: 0xfb923c }));
  beak.rotation.x = Math.PI / 2; beak.position.set(0, 1.23, 0.55); group.add(beak);
  for (const x of [-0.19, 0.19]) { const eye = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), new THREE.MeshBasicMaterial({ color: 0xffffff })); eye.position.set(x, 1.27, 0.48); group.add(eye); }
  const shell = new THREE.Mesh(new THREE.SphereGeometry(0.735, 24, 18), new THREE.MeshBasicMaterial({ color: 0x83dff5, side: THREE.BackSide, transparent: true, opacity: 0.48 })); shell.scale.set(0.84, 1.18, 0.69); shell.position.y = 0.82; group.add(shell);
  const tail = new THREE.Mesh(new THREE.SphereGeometry(0.23, 12, 8), new THREE.MeshStandardMaterial({ color: 0xf7fbff, roughness: 0.7 })); tail.scale.set(0.72, 0.55, 0.32); tail.position.set(0, 0.55, -0.46); group.add(tail);
  for (const side of [-1, 1]) {
    const flipper = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.46, 4, 8), new THREE.MeshStandardMaterial({ color: 0x263957, roughness: 0.55 }));
    flipper.position.set(side * 0.59, 0.78, -0.04); flipper.rotation.z = side * -0.48; flipper.rotation.x = -0.1; group.add(flipper);
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 8), new THREE.MeshStandardMaterial({ color: 0xfb923c, roughness: 0.52 }));
    foot.scale.set(1.25, 0.48, 1.55); foot.position.set(side * 0.23, 0.1, -0.04); group.add(foot);
  }
  const scarfTail = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.45, 0.05), new THREE.MeshStandardMaterial({ color: 0xff5470, roughness: 0.5 }));
  scarfTail.position.set(0.12, 1.13, -0.43); scarfTail.rotation.z = -0.25; group.add(scarfTail);
  return group;
}

function setupRenderer(): boolean {
  const canvas = $('game-canvas') as HTMLCanvasElement | null;
  if (!canvas) return false;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.shadowMap.enabled = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    scene = new THREE.Scene(); scene.background = new THREE.Color(0x9bdcf5); scene.fog = new THREE.Fog(0x9bdcf5, 60, 260);
    camera = new THREE.PerspectiveCamera(54, window.innerWidth / window.innerHeight, 0.1, 500);
    ambientLight = new THREE.HemisphereLight(0xe5faff, 0x365a7d, 2.1); scene.add(ambientLight);
    sunLight = new THREE.DirectionalLight(0xffffff, 3.2); sunLight.position.set(-12, 24, 16); scene.add(sunLight);
    resizeViewport();
    track = new TrackBuilder(model, scene); track.update(0);
    player = makePenguin(); scene.add(player);
    return true;
  } catch {
    // Keep the failure visible in the menu without emitting browser console errors.
    return false;
  }
}

function showRendererError(): void {
  const menu = $('menu-overlay'); if (!menu) return;
  const text = document.createElement('p'); text.setAttribute('role', 'alert');
  text.textContent = 'This device could not start 3D graphics. Try updating your browser or enabling hardware acceleration.';
  menu.querySelector('.modal-card')?.append(text);
}

function callout(text: string): void {
  const target = $('hud-callout'); if (!target) return;
  target.textContent = text; target.hidden = false;
  window.setTimeout(() => { if (target.textContent === text) target.hidden = true; }, 1350);
}

function refreshGhosts(): void {
  if (!scene) return;
  for (const item of ghosts) scene.remove(item.group);
  ghosts = loadGhostRuns().slice(0, 2).map((run, index) => {
    const group = createGhostVisual(GHOST_STYLES[index]!); scene!.add(group); return { group, run, index };
  });
  state.ghostCount = ghosts.length;
  state.ghostDistances = ghosts.map(({ run }) => run.distance);
}

function startRun(): void {
  if (!track || !player) return;
  state.running = true; state.paused = false; state.mode = 'slide'; state.distance = 0;
  state.score = 0; state.coins = 0; state.speed = SPEED.INITIAL; state.arm = 'main'; state.lateral = 0;
  state.nearMisses = 0; state.activePowerUp = null; state.powerUpTimeLeft = 0; state.airTime = 0;
  state.lastAirTime = 0; state.fairness = 0; jump.height = 0; jump.velocity = 0; jump.airTime = 0; jump.jumpUsed = false; runFrames = [];
  forkLocked = false;
  state.stage = 1; state.stageName = BIOMES[0]!.name; stageFrom = BIOMES[0]!; stageTo = BIOMES[0]!; stageTransition = 1; stageAnnouncementLeft = 0;
  applyBiome(stageTo, 1);
  track.reset(); track.update(0); $('menu-overlay')!.hidden = true; $('results-overlay')!.hidden = true;
  $('pause-overlay')!.hidden = true; $('hud')!.hidden = false; refreshGhosts(); updateHud(); playTone(440, 0.08);
  $('steer-hint')!.hidden = false;
}

function finishRun(): void {
  state.running = false; state.mode = 'results'; state.paused = false;
  const oldBest = loadStats().bestScore; state.best = Math.max(oldBest, state.score); saveBest(state.score, state.distance);
  saveGhostRun({ id: `run-${Date.now()}`, score: state.score, distance: state.distance, frames: runFrames });
  $('results-score')!.textContent = String(state.score); $('results-distance')!.textContent = `${Math.floor(state.distance)}m`;
  $('results-fish')!.textContent = String(state.coins); $('results-near-misses')!.textContent = String(state.nearMisses);
  $('results-best')!.textContent = String(state.best); $('results-new-best')!.hidden = state.score <= oldBest;
  $('results-standings')!.textContent = `YOU ${Math.floor(state.distance)}m · BEST ${state.ghostDistances[0] ?? '--'}m`;
  $('results-overlay')!.hidden = false; $('hud')!.hidden = true; refreshGhosts();
  $('steer-hint')!.hidden = true;
}

function updateHud(): void {
  const put = (id: string, value: string): void => { const el = $(id); if (el) el.textContent = value; };
  put('score-value', String(state.score)); put('distance-value', `${Math.floor(state.distance)}m`);
  put('fish-value', String(state.coins)); put('best-value', String(state.best));
  put('standing-you', `YOU ${Math.floor(state.distance)}m`);
  put('standing-best', `BEST ${state.ghostDistances[0] === undefined ? '--' : `${Math.floor(state.ghostDistances[0])}m`}`);
  put('standing-second', `2ND BEST ${state.ghostDistances[1] === undefined ? '--' : `${Math.floor(state.ghostDistances[1])}m`}`);
  const power = $('powerup-hud'); if (power) power.hidden = !state.activePowerUp;
  put('powerup-name', (state.activePowerUp ?? '').toUpperCase()); put('powerup-timer', `${state.powerUpTimeLeft.toFixed(1)}s`);
  put('stage-value', `STAGE ${state.stage} · ${state.stageName.toUpperCase()}`);
}

function applyBiome(biome: Biome, alpha: number): void {
  if (!scene) return;
  const blend = (from: number, to: number): THREE.Color => new THREE.Color(from).lerp(new THREE.Color(to), alpha);
  scene.background = blend(stageFrom.sky, biome.sky);
  if (scene.fog instanceof THREE.Fog) { scene.fog.color.copy(blend(stageFrom.fog, biome.fog)); scene.fog.far = stageFrom.fogFar + (biome.fogFar - stageFrom.fogFar) * alpha; }
  ambientLight?.color.copy(blend(stageFrom.fill, biome.fill));
  sunLight?.color.copy(blend(0xffffff, biome.fill));
  track?.setPalette({ rail: new THREE.Color(stageFrom.rail).lerp(new THREE.Color(biome.rail), alpha).getHex(), railGlow: new THREE.Color(stageFrom.railGlow).lerp(new THREE.Color(biome.railGlow), alpha).getHex(), scenery: new THREE.Color(stageFrom.scenery).lerp(new THREE.Color(biome.scenery), alpha).getHex() });
}

function setDistanceForStage(distance: number): void {
  state.distance = Math.max(0, distance);
  const next = stageForDistanceState(state.distance, state.stage, STAGE.DISTANCE_INTERVAL);
  if (!next.changed) return;
  state.stage = next.stage;
  state.stageName = biomeForStage(next.stage).name;
  stageFrom = stageTo; stageTo = biomeForStage(next.stage); stageTransition = 0;
  stageAnnouncementLeft = STAGE.ANNOUNCEMENT_SECONDS;
  const banner = $('stage-banner');
  if (banner) { banner.textContent = `STAGE ${state.stage} · ${state.stageName.toUpperCase()}`; banner.classList.add('visible'); }
}

function spawnAudio(): void {
  try { audioContext ??= new AudioContext(); audioGain ??= audioContext.createGain(); audioGain.gain.value = state.muted ? 0 : 0.035; audioGain.connect(audioContext.destination); } catch { /* Audio is optional. */ }
}
function playTone(frequency: number, duration: number): void {
  if (state.muted) return;
  spawnAudio(); if (!audioContext || !audioGain) return;
  const oscillator = audioContext.createOscillator(); const gain = audioContext.createGain();
  oscillator.frequency.value = frequency; gain.gain.setValueAtTime(0.0001, audioContext.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.12, audioContext.currentTime + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, audioContext.currentTime + duration);
  oscillator.connect(gain); gain.connect(audioGain); oscillator.start(); oscillator.stop(audioContext.currentTime + duration);
}
function setMuted(muted: boolean): void {
  state.muted = muted; saveMuted(muted); if (audioGain) audioGain.gain.value = muted ? 0 : 0.035;
  for (const id of ['btn-menu-mute', 'btn-pause-mute']) { const button = $(id); if (button) { button.textContent = `Sound: ${muted ? 'OFF' : 'ON'}`; button.setAttribute('aria-pressed', String(muted)); } }
  const icon = $('mute-icon'); if (icon) icon.textContent = muted ? '🔇' : '🔊';
}
function setPaused(paused: boolean): void {
  if (!state.running) return;
  state.paused = paused; state.mode = paused ? 'paused' : 'slide'; $('pause-overlay')!.hidden = !paused;
  if (!paused) previousTime = performance.now();
}

function activatePowerup(id: string): void {
  const spec = Object.values(POWERUPS).find((power) => power.id === id);
  if (!spec) return; state.activePowerUp = spec.id; state.powerUpTimeLeft = spec.duration;
  state.mode = spec.id; callout(`${spec.label.toUpperCase()}!`); playTone(760, 0.16);
}

function update(dt: number): void {
  if (!state.running || state.paused || !track || !player || !camera || !scene) return;
  state.speed = Math.min(SPEED.MAX, state.speed + SPEED.ACCELERATION * dt);
  setDistanceForStage(state.distance + state.speed * dt);
  if (stageTransition < 1) {
    stageTransition = Math.min(1, stageTransition + dt / STAGE.TRANSITION_SECONDS);
    const eased = stageTransition * stageTransition * (3 - 2 * stageTransition);
    applyBiome(stageTo, eased);
  }
  if (stageAnnouncementLeft > 0) {
    stageAnnouncementLeft = Math.max(0, stageAnnouncementLeft - dt);
    if (stageAnnouncementLeft === 0) $('stage-banner')?.classList.remove('visible');
  }
  let frame = model.sample(state.distance, state.arm);
  if (!frame.inFork && state.arm !== 'main') {
    state.arm = 'main'; forkLocked = false;
    frame = model.sample(state.distance, state.arm);
  }
  if (frame.inFork && state.arm === 'main' && state.distance % 12 < state.speed * dt) state.fairness += 1;
  if (frame.inFork && state.arm === 'main' && !forkLocked && Math.abs(state.lateral) > 0.05) {
    state.arm = state.lateral < -0.05 ? 'left' : 'right';
    forkLocked = true;
    frame = model.sample(state.distance, state.arm);
  }
  if (frame.isRamp && jump.velocity === 0 && jump.height === 0) jump.velocity = PLAYER.HOP_VELOCITY;
  state.gliding = frame.inGlider && !frame.hasFloor;
  if (stepJump(jump, dt, state.gliding)) { state.lastAirTime = jump.airTime; jump.airTime = 0; }
  state.airTime = jump.airTime;
  if (frame.segmentKind === 'fork' && frame.inFork && frame.riskArm) state.fairness += dt;
  if (state.activePowerUp) {
    state.powerUpTimeLeft -= dt;
    if (state.powerUpTimeLeft <= 0) { state.activePowerUp = null; state.powerUpTimeLeft = 0; state.mode = 'slide'; }
  }
  const local = ((state.distance % 190) + 190) % 190;
  if (local > 32 && local < 34 && state.distance - lastEventDistance > 50) { state.coins++; state.score += SCORE.FISH; lastEventDistance = state.distance; callout('+100 FISH'); playTone(620, 0.08); }
  if (local > 80 && local < 81 && state.distance - lastEventDistance > 45) activatePowerup(['flight', 'super', 'magnet'][Math.floor(state.distance / 190) % 3]!);
  const hazard = local > 128 && local < 130;
  if (hazard && state.distance - lastEventDistance > 35) {
    lastEventDistance = state.distance;
    const outcome = hazardOutcome(jump, state.lateral, state.activePowerUp === 'super');
    if (outcome === 'smash') { state.score += 300; callout('SMASH! +300'); playTone(180, 0.12); }
    else if (outcome === 'near-miss') { state.nearMisses++; state.score += SCORE.NEAR_MISS; callout('NEAR MISS! +250'); playTone(880, 0.11); }
    else if (outcome === 'crash') { finishRun(); return; }
  }
  const pickUp = frame.segmentKind === 'straight' && local > 54 && local < 55;
  if (pickUp && state.activePowerUp === 'magnet') { state.coins++; state.score += SCORE.FISH; }
  state.score += Math.floor(state.distance / SCORE.DISTANCE_INTERVAL) > Math.floor((state.distance - state.speed * dt) / SCORE.DISTANCE_INTERVAL) ? SCORE.DISTANCE_POINTS : 0;
  runFrames.push({ distance: state.distance, lateral: state.lateral, arm: state.arm, height: jump.height });
  if (runFrames.length > 5000) runFrames.shift();
  track.update(state.distance);
  const laneOffset = Math.max(-0.88, Math.min(0.88, state.lateral)) * frame.halfWidth;
  player.position.copy(frame.position).addScaledVector(frame.right, laneOffset).addScaledVector(frame.up, jump.height + 0.9);
  player.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(frame.right, frame.up, frame.tangent.clone().negate()));
  player.rotateY(Math.PI);
  const portrait = camera.aspect < 1.3;
  camera.position.copy(frame.position).addScaledVector(frame.up, portrait ? 3 : CAMERA.FOLLOW_HEIGHT - 0.9).addScaledVector(frame.tangent, portrait ? -4.2 : -12.5);
  const look = model.sample(state.distance + (portrait ? CAMERA.LOOK_AHEAD * 0.3 : 14), state.arm); camera.lookAt(look.position.x, look.position.y + (portrait ? 1.15 : 1.8), look.position.z);
  ghosts.forEach(({ group, run, index }) => {
    const lead = Math.max(1, run.distance); const ghostS = Math.min(state.distance, lead);
    const gframe = model.sample(ghostS, 'main');
    group.position.copy(gframe.position).addScaledVector(gframe.up, 0.1 + Math.sin(performance.now() * 0.002 + index) * 0.05);
    group.position.addScaledVector(gframe.right, Math.sin(ghostS * 0.03 + index) * 0.7);
    group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(gframe.right, gframe.up, gframe.tangent.clone().negate()));
  });
  updateHud();
}

function render(time: number): void {
  requestAnimationFrame(render);
  const dt = Math.min(0.05, Math.max(0, (time - (previousTime || time)) / 1000)); previousTime = time;
  if (state.running && !state.paused) update(dt);
  else if (scene && camera && player && !state.running) {
    const showcase = model.sample(24 + (time / 1800) % 20, 'main');
    player.position.copy(showcase.position).addScaledVector(showcase.up, 0.95 + Math.sin(time * 0.0015) * 0.08);
    player.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(showcase.right, showcase.up, showcase.tangent.clone().negate()));
    player.rotateY(Math.PI);
    camera.position.set(0, 8 + Math.sin(time * 0.0005), 14); camera.lookAt(0, 1.3, -18);
    track?.update(0);
  }
  if (renderer && scene && camera) renderer.render(scene, camera);
}

function configureInput(): void {
  const canvas = $('game-canvas'); let pointer = -1; let initialX = 0; let initialY = 0; let initialLateral = 0; let swipeJumped = false; let gestureAxis: 'horizontal' | 'vertical' | null = null;
  canvas?.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pointer = event.pointerId; initialX = event.clientX; initialY = event.clientY; initialLateral = state.lateral; swipeJumped = false; gestureAxis = null;
    try { canvas.setPointerCapture(pointer); } catch { /* Capture may be unavailable on a document-backed canvas. */ }
  });
  canvas?.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointer || !state.running || state.paused) return;
    const dx = event.clientX - initialX, dy = event.clientY - initialY;
    if (!gestureAxis && Math.max(Math.abs(dx), Math.abs(dy)) > 12) gestureAxis = Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical';
    if (Math.abs(dy) > 48 && dy < 0 && !swipeJumped) { doJump(); swipeJumped = true; }
    if (gestureAxis === 'horizontal') state.lateral = steerFromDrag(initialLateral, dx, Math.max(130, innerWidth * 0.34));
  });
  const endPointer = (event: PointerEvent): void => { if (event.pointerId === pointer) pointer = -1; };
  canvas?.addEventListener('pointerup', endPointer);
  canvas?.addEventListener('pointercancel', endPointer);
  window.addEventListener('keydown', (event) => {
    const jumpKey = event.code === 'Space' || event.key === 'ArrowUp' || event.key.toLowerCase() === 'w';
    if (jumpKey && event.repeat) { event.preventDefault(); return; }
    if (event.key === 'Escape' || event.key.toLowerCase() === 'p') { event.preventDefault(); setPaused(!state.paused); }
    if (event.key.toLowerCase() === 'm') setMuted(!state.muted);
    if (event.key === 'ArrowLeft' || event.key.toLowerCase() === 'a') { if (state.running && !state.paused) state.lateral = steerFromKey(state.lateral, 'left'); }
    if (event.key === 'ArrowRight' || event.key.toLowerCase() === 'd') { if (state.running && !state.paused) state.lateral = steerFromKey(state.lateral, 'right'); }
    if (jumpKey) { event.preventDefault(); doJump(); }
  });
  window.addEventListener('resize', resizeViewport);
  window.addEventListener('orientationchange', resizeViewport);
  $('btn-play')?.addEventListener('click', () => { startRun(); requestLandscape(); }); $('btn-ride-again')?.addEventListener('click', () => { startRun(); requestLandscape(); });
  $('btn-results-menu')?.addEventListener('click', () => { $('results-overlay')!.hidden = true; $('menu-overlay')!.hidden = false; state.mode = 'menu'; });
  $('btn-pause')?.addEventListener('click', () => setPaused(true)); $('btn-resume')?.addEventListener('click', () => setPaused(false));
  $('btn-restart-pause')?.addEventListener('click', () => { startRun(); requestLandscape(); });
  $('btn-quit-menu')?.addEventListener('click', () => { state.running = false; state.paused = false; state.mode = 'menu'; $('pause-overlay')!.hidden = true; $('hud')!.hidden = true; $('menu-overlay')!.hidden = false; });
  for (const id of ['btn-mute', 'btn-menu-mute', 'btn-pause-mute']) $(id)?.addEventListener('click', () => setMuted(!state.muted));
}

function resizeViewport(): void {
  if (!renderer || !camera) return;
  const width = window.innerWidth, height = window.innerHeight, aspect = width / Math.max(1, height);
  renderer.setSize(width, height, false); camera.aspect = aspect;
  // Keep the 54° desktop framing. On narrow screens preserve horizontal coverage, capped at 95° vertical.
  const targetHorizontal = 80 * Math.PI / 180;
  const adaptiveVertical = 2 * Math.atan(Math.tan(targetHorizontal / 2) / Math.max(0.01, aspect)) * 180 / Math.PI;
  camera.fov = aspect >= 1.3 ? 54 : Math.max(54, Math.min(95, adaptiveVertical));
  camera.updateProjectionMatrix();
}

function requestLandscape(): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  try { void document.documentElement.requestFullscreen?.().catch(() => undefined); } catch { /* Fullscreen is optional. */ }
  try { void (screen.orientation as unknown as { lock?: (orientation: 'landscape') => Promise<void> }).lock?.('landscape').catch(() => undefined); } catch { /* Orientation lock is optional. */ }
}

function doJump(): void {
  if (requestJump(jump, state.running, state.paused, state.gliding)) playTone(520, 0.07);
}

function debugJumpTo(kind: string = 'glider', occurrence = 0): boolean {
  if (new URLSearchParams(location.search).get('debug') !== '1') return false;
  const accepted = ['fork', 'glider', 'curve', 'powerup', 'straight'] as const;
  const targetKind = accepted.includes(kind as (typeof accepted)[number]) ? kind as (typeof accepted)[number] : 'glider';
  const target = model.getDebugTarget(targetKind, Math.max(0, Math.floor(occurrence)));
  if (!target) return false;
  if (!state.running) startRun();
  state.distance = Math.max(0, target.s - 5); state.arm = target.arm; state.lateral = target.u;
  if (targetKind === 'powerup') activatePowerup(['flight', 'super', 'magnet'][Math.max(0, occurrence) % 3]!);
  previousTime = performance.now(); return true;
}

const gameHook = Object.defineProperties({}, Object.fromEntries(
  (Object.keys(state) as Array<keyof GameState>).map((key) => [key, { enumerable: true, configurable: false, get: () => key === 'ghostDistances' ? [...state.ghostDistances] : state[key] }]),
));
Object.defineProperty(gameHook, 'debugSetDistance', { value: (distance: number) => { if (!state.running) startRun(); setDistanceForStage(Number(distance)); track?.update(state.distance); updateHud(); }, enumerable: true, configurable: false });
Object.freeze(gameHook);
type GameWindow = Window & { __GAME__?: unknown; debugJumpTo?: (target: string | number) => void; };

async function boot(): Promise<void> {
  if (typeof window === 'undefined' || !document.getElementById('app')) return;
  installMinimalStyles(); window.__GAME__ = gameHook;
  const banner = document.createElement('div'); banner.id = 'stage-banner'; banner.className = 'stage-banner'; banner.setAttribute('aria-live', 'polite'); document.body.append(banner);
  const stageLabel = document.createElement('span'); stageLabel.id = 'stage-value'; stageLabel.className = 'stage-label'; $('hud-score')?.append(stageLabel);
  const debug = new URLSearchParams(location.search).get('debug') === '1';
  if (debug) {
    (window as GameWindow).debugJumpTo = (kind = 'glider', occurrence = 0) => { debugJumpTo(String(kind), Number(occurrence)); };
  }
  configureInput();
  try { await initGameStorage(); } catch { /* Run with local in-memory defaults if persistence is unavailable. */ }
  state.best = loadStats().bestScore; setMuted(loadStats().muted);
  const best = $('menu-best-score'); if (best) best.textContent = String(state.best);
  const distance = $('menu-best-distance'); if (distance) distance.textContent = `${Math.floor(loadStats().bestDistance)}m`;
  const ghostStatus = $('menu-ghost-status'); if (ghostStatus) ghostStatus.textContent = loadGhostRuns().length ? `${loadGhostRuns().length} ghost rival${loadGhostRuns().length === 1 ? '' : 's'} ready` : 'No ghost runs yet — set your first pace!';
  refreshGhosts();
  if (!setupRenderer()) { showRendererError(); return; }
  requestAnimationFrame(render);
}

if (typeof window !== 'undefined') void boot();

