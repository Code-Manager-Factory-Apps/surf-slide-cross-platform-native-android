export interface SteeringInputOptions {
  /** Element receiving pointer events. Defaults to the document. */
  element?: HTMLElement | Document;
  /** Horizontal steering in the inclusive range [-1, 1]. */
  onSteer?: (value: number) => void;
  /** True while Flight rise or glider lift is held. */
  onLift?: (held: boolean) => void;
  /** Horizontal pixels needed to reach full steering. Defaults to 150. */
  dragRange?: number;
  /** Set false to avoid installing global keyboard and blur listeners. */
  keyboard?: boolean;
}

/** Touch, mouse and keyboard steering with immediate (zero deadzone) response. */
export class SteeringInput {
  private readonly target: HTMLElement | Document;
  private readonly options: SteeringInputOptions;
  private readonly dragRange: number;
  private readonly keys = new Set<string>();
  private pointerId: number | null = null;
  private pointerStartX = 0;
  private pointerSteerStart = 0;
  private steerValue = 0;
  private liftValue = false;
  private active = true;
  private usingPointer = typeof window !== 'undefined' && 'PointerEvent' in window;

  constructor(options: SteeringInputOptions = {}) {
    this.options = options;
    this.target = options.element ?? (typeof document !== 'undefined' ? document : ({} as Document));
    this.dragRange = Math.max(1, options.dragRange ?? 150);
    if (this.usingPointer) {
      this.target.addEventListener('pointerdown', this.handlePointerDown as EventListener, { passive: true });
      this.target.addEventListener('pointermove', this.handlePointerMove as EventListener, { passive: true });
      this.target.addEventListener('pointerup', this.handlePointerUp as EventListener, { passive: true });
      this.target.addEventListener('pointercancel', this.handlePointerUp as EventListener, { passive: true });
    } else {
      this.target.addEventListener('touchstart', this.handleTouchStart as EventListener, { passive: true });
      this.target.addEventListener('touchmove', this.handleTouchMove as EventListener, { passive: true });
      this.target.addEventListener('touchend', this.handleTouchEnd as EventListener, { passive: true });
      this.target.addEventListener('touchcancel', this.handleTouchEnd as EventListener, { passive: true });
      this.target.addEventListener('mousedown', this.handleMouseDown as EventListener);
      this.target.addEventListener('mousemove', this.handleMouseMove as EventListener);
      this.target.addEventListener('mouseup', this.handleMouseUp as EventListener);
    }
    if (options.keyboard !== false && typeof window !== 'undefined') {
      window.addEventListener('keydown', this.handleKeyDown);
      window.addEventListener('keyup', this.handleKeyUp);
      window.addEventListener('blur', this.reset);
      document.addEventListener('visibilitychange', this.handleVisibility);
    }
  }

  get steering(): number { return this.steerValue; }
  get horizontal(): number { return this.steerValue; }
  get value(): number { return this.steerValue; }
  get liftHeld(): boolean { return this.liftValue; }
  get isLifting(): boolean { return this.liftValue; }

  private emitSteer(value: number): void {
    const next = Math.max(-1, Math.min(1, value));
    if (Math.abs(next - this.steerValue) < 0.0001) return;
    this.steerValue = next;
    this.options.onSteer?.(next);
  }
  private emitLift(value: boolean): void {
    if (this.liftValue === value) return;
    this.liftValue = value;
    this.options.onLift?.(value);
  }

  private beginPointer(id: number, x: number, capture?: (id: number) => void): void {
    if (!this.active) return;
    this.pointerId = id; this.pointerStartX = x; this.pointerSteerStart = this.steerValue;
    if (capture) { try { capture(id); } catch { /* capture unsupported on document targets */ } }
  }
  private movePointer(id: number, x: number): void {
    if (!this.active || this.pointerId !== id) return;
    // Offset steering supports both center-relative drags and tap-and-hold: a
    // stationary hold keeps its current value, while any tiny movement responds.
    this.emitSteer(this.pointerSteerStart + (x - this.pointerStartX) / this.dragRange);
  }
  private endPointer(id: number): void { if (this.pointerId === id) { this.pointerId = null; } }

  private handlePointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    this.beginPointer(event.pointerId, event.clientX, event.currentTarget instanceof HTMLElement ? id => event.currentTarget instanceof HTMLElement && event.currentTarget.setPointerCapture(id) : undefined);
  };
  private handlePointerMove = (event: PointerEvent): void => { this.movePointer(event.pointerId, event.clientX); };
  private handlePointerUp = (event: PointerEvent): void => { this.endPointer(event.pointerId); };

  private touchId: number | null = null;
  private handleTouchStart = (event: TouchEvent): void => { const t = event.changedTouches[0]; if (t) { this.touchId = t.identifier; this.beginPointer(t.identifier, t.clientX); } };
  private handleTouchMove = (event: TouchEvent): void => { if (this.touchId === null) return; for (const t of Array.from(event.changedTouches)) if (t.identifier === this.touchId) this.movePointer(t.identifier, t.clientX); };
  private handleTouchEnd = (event: TouchEvent): void => { if (this.touchId === null) return; for (const t of Array.from(event.changedTouches)) if (t.identifier === this.touchId) { this.endPointer(t.identifier); this.touchId = null; } };
  private mouseDown = false;
  private handleMouseDown = (event: MouseEvent): void => { if (event.button === 0) { this.mouseDown = true; this.beginPointer(-1, event.clientX); } };
  private handleMouseMove = (event: MouseEvent): void => { if (this.mouseDown) this.movePointer(-1, event.clientX); };
  private handleMouseUp = (): void => { this.mouseDown = false; this.endPointer(-1); };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.active || event.repeat && this.keys.has(event.code)) return;
    const code = event.code, key = event.key.toLowerCase();
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'Space'].includes(code) || ['a', 'd', 'w'].includes(key)) event.preventDefault();
    if (code === 'ArrowLeft' || key === 'a') this.keys.add('left');
    if (code === 'ArrowRight' || key === 'd') this.keys.add('right');
    if (code === 'Space' || code === 'ArrowUp' || key === 'w') this.keys.add('lift');
    this.updateKeys();
  };
  private handleKeyUp = (event: KeyboardEvent): void => {
    const code = event.code, key = event.key.toLowerCase();
    if (code === 'ArrowLeft' || key === 'a') this.keys.delete('left');
    if (code === 'ArrowRight' || key === 'd') this.keys.delete('right');
    if (code === 'Space' || code === 'ArrowUp' || key === 'w') this.keys.delete('lift');
    this.updateKeys();
  };
  private updateKeys(): void {
    const horizontal = (this.keys.has('right') ? 1 : 0) - (this.keys.has('left') ? 1 : 0);
    if (horizontal !== 0) this.emitSteer(horizontal);
    this.emitLift(this.keys.has('lift'));
  }
  private handleVisibility = (): void => { if (document.visibilityState === 'hidden') this.reset(); };

  /** Explicitly clear held input on pause, scene changes, or window blur. */
  reset = (): void => {
    this.pointerId = null; this.touchId = null; this.mouseDown = false; this.keys.clear();
    this.emitSteer(0); this.emitLift(false);
  };
  setEnabled(enabled: boolean): void { this.active = enabled; if (!enabled) this.reset(); }
  dispose(): void {
    this.reset();
    if (this.usingPointer) {
      this.target.removeEventListener('pointerdown', this.handlePointerDown as EventListener);
      this.target.removeEventListener('pointermove', this.handlePointerMove as EventListener);
      this.target.removeEventListener('pointerup', this.handlePointerUp as EventListener);
      this.target.removeEventListener('pointercancel', this.handlePointerUp as EventListener);
    } else {
      this.target.removeEventListener('touchstart', this.handleTouchStart as EventListener);
      this.target.removeEventListener('touchmove', this.handleTouchMove as EventListener);
      this.target.removeEventListener('touchend', this.handleTouchEnd as EventListener);
      this.target.removeEventListener('touchcancel', this.handleTouchEnd as EventListener);
      this.target.removeEventListener('mousedown', this.handleMouseDown as EventListener);
      this.target.removeEventListener('mousemove', this.handleMouseMove as EventListener);
      this.target.removeEventListener('mouseup', this.handleMouseUp as EventListener);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.handleKeyDown); window.removeEventListener('keyup', this.handleKeyUp); window.removeEventListener('blur', this.reset);
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
  }
}

export default SteeringInput;
