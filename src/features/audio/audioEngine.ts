/** Procedural, file-free Web Audio sound engine for Surf Slide. */
type AudioContextLike = AudioContext;

export type AudioCue = 'fish' | 'nearMiss' | 'hop' | 'glider' | 'flight' | 'super' | 'magnet' | 'end' | 'smash' | 'crash';

export class AudioEngine {
  private context: AudioContextLike | null = null;
  private master: GainNode | null = null;
  private glideGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private mutedValue = false;
  private glideOn = false;
  private windOn = false;
  private disposed = false;

  constructor(muted = false) { this.mutedValue = muted; }

  get muted(): boolean { return this.mutedValue; }
  set muted(value: boolean) { this.setMuted(value); }

  /** Call from a user gesture. Locked or unsupported contexts are harmless. */
  async unlock(): Promise<boolean> {
    if (this.disposed || typeof window === 'undefined') return false;
    try {
      const Ctor = window.AudioContext;
      if (!Ctor) return false;
      if (!this.context) this.createGraph(new Ctor());
      if (!this.context) return false;
      if (this.context.state === 'suspended') await this.context.resume();
      this.syncLoops();
      return this.context.state === 'running';
    } catch { return false; }
  }

  /** Safe alias for gesture handlers; no unhandled resume rejection. */
  unlockFromGesture(): void { void this.unlock(); }

  private createGraph(ctx: AudioContextLike): void {
    this.context = ctx;
    const master = ctx.createGain();
    master.gain.value = this.mutedValue ? 0 : 0.62;
    master.connect(ctx.destination);
    this.master = master;
    const glide = ctx.createGain(); glide.gain.value = 0; glide.connect(master); this.glideGain = glide;
    const wind = ctx.createGain(); wind.gain.value = 0; wind.connect(master); this.windGain = wind;
    const length = Math.max(1, Math.floor(ctx.sampleRate * 1.5));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Soft, shaped broadband noise used for ice and wind. Generated locally.
    let smooth = 0;
    for (let i = 0; i < length; i++) { smooth = smooth * 0.72 + (Math.random() * 2 - 1) * 0.28; data[i] = smooth; }
    this.noiseBuffer = buffer;
    this.syncLoops();
  }

  private syncLoops(): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running') return;
    if (this.glideOn && this.glideGain && this.glideGain.gain.value < 0.001) {
      const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer; src.loop = true;
      const filter = ctx.createBiquadFilter(); filter.type = 'highpass'; filter.frequency.value = 520;
      src.connect(filter); filter.connect(this.glideGain); src.start();
      this.glideGain.gain.setTargetAtTime(0.12, ctx.currentTime, 0.2);
    }
    if (this.windOn && this.windGain && this.windGain.gain.value < 0.001) {
      const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer; src.loop = true;
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 780;
      src.connect(filter); filter.connect(this.windGain); src.start();
      this.windGain.gain.setTargetAtTime(0.075, ctx.currentTime, 0.3);
    }
  }

  setMuted(muted: boolean): void {
    this.mutedValue = muted;
    if (this.context && this.master) {
      try { this.master.gain.setTargetAtTime(muted ? 0 : 0.62, this.context.currentTime, 0.025); } catch { /* context may be closing */ }
    }
  }

  setGlide(active: boolean, intensity = 1): void {
    this.glideOn = active;
    if (!active && this.glideGain && this.context) this.glideGain.gain.setTargetAtTime(0, this.context.currentTime, 0.12);
    else { this.syncLoops(); if (this.glideGain && this.context) this.glideGain.gain.setTargetAtTime(Math.max(0, Math.min(1, intensity)) * 0.12, this.context.currentTime, 0.18); }
  }
  setWind(active: boolean, intensity = 1): void {
    this.windOn = active;
    if (!active && this.windGain && this.context) this.windGain.gain.setTargetAtTime(0, this.context.currentTime, 0.18);
    else { this.syncLoops(); if (this.windGain && this.context) this.windGain.gain.setTargetAtTime(Math.max(0, Math.min(1, intensity)) * 0.075, this.context.currentTime, 0.22); }
  }
  startGlide(): void { this.setGlide(true); }
  stopGlide(): void { this.setGlide(false); }
  startWind(): void { this.setWind(true); }
  stopWind(): void { this.setWind(false); }
  setMotion(glide: number, wind: number): void { this.setGlide(glide > 0, glide); this.setWind(wind > 0, wind); }

  private tone(freq: number, duration: number, wave: OscillatorType, volume: number, endFreq = freq, delay = 0): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running' || this.mutedValue || this.disposed) return;
    try {
      const t = ctx.currentTime + delay;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = wave; osc.frequency.setValueAtTime(Math.max(20, freq), t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + duration);
      gain.gain.setValueAtTime(0.0001, t); gain.gain.exponentialRampToValueAtTime(volume, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
      osc.connect(gain); gain.connect(this.master!); osc.start(t); osc.stop(t + duration + 0.03);
    } catch { /* browser can suspend/close audio between checks */ }
  }

  private noiseBurst(duration: number, volume: number, lowpass: number, delay = 0): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== 'running' || this.mutedValue || !this.noiseBuffer) return;
    try {
      const t = ctx.currentTime + delay, src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
      src.buffer = this.noiseBuffer; filter.type = 'lowpass'; filter.frequency.value = lowpass;
      gain.gain.setValueAtTime(volume, t); gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
      src.connect(filter); filter.connect(gain); gain.connect(this.master!); src.start(t); src.stop(t + duration + 0.02);
    } catch { /* no-op when browser audio is unavailable */ }
  }

  playFishPickup(): void { this.tone(740, .13, 'sine', .19, 1180); this.tone(1100, .2, 'sine', .15, 1540, .09); }
  playNearMiss(): void { this.noiseBurst(.32, .12, 1500); this.tone(210, .28, 'sine', .10, 620); }
  playHop(): void { this.tone(180, .2, 'triangle', .17, 430); }
  playGliderDeploy(): void { this.noiseBurst(.42, .11, 2400); this.tone(420, .3, 'triangle', .09, 760); }
  playFlightPickup(): void { this.tone(330, .16, 'sine', .15, 500); this.tone(500, .17, 'sine', .15, 760, .11); this.tone(760, .24, 'sine', .17, 1080, .22); }
  playSuperPickup(): void { this.tone(125, .27, 'sawtooth', .12, 390); this.tone(260, .32, 'square', .08, 520, .08); }
  playMagnetPickup(): void { this.tone(520, .15, 'sine', .14, 680); this.tone(680, .2, 'sine', .13, 520, .12); }
  playEndCue(): void { this.tone(440, .22, 'triangle', .14, 440); this.tone(554, .25, 'triangle', .14, 554, .18); this.tone(659, .38, 'triangle', .16, 659, .36); }
  playObstacleSmash(): void { this.noiseBurst(.24, .2, 900); this.tone(95, .3, 'sawtooth', .17, 42); }
  playCrash(): void { this.noiseBurst(.48, .24, 520); this.tone(72, .46, 'sine', .22, 32); }

  /** General event entry point, useful for data-driven game event dispatch. */
  play(cue: AudioCue): void {
    const actions: Record<AudioCue, () => void> = { fish: () => this.playFishPickup(), nearMiss: () => this.playNearMiss(), hop: () => this.playHop(), glider: () => this.playGliderDeploy(), flight: () => this.playFlightPickup(), super: () => this.playSuperPickup(), magnet: () => this.playMagnetPickup(), end: () => this.playEndCue(), smash: () => this.playObstacleSmash(), crash: () => this.playCrash() };
    actions[cue]();
  }

  dispose(): void { this.disposed = true; this.glideOn = false; this.windOn = false; try { void this.context?.close(); } catch { /* best effort */ } this.context = null; }
}

export default AudioEngine;
