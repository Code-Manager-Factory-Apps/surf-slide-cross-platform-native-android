export interface JumpState {
  height: number;
  velocity: number;
  airTime: number;
  jumpUsed: boolean;
}

export const JUMP_VELOCITY = 6.5;
export const JUMP_GRAVITY = 19.6;
export const HAZARD_CLEARANCE_HEIGHT = 0.55;

export function steerFromDrag(start: number, deltaX: number, range: number): number {
  return Math.max(-1, Math.min(1, start + deltaX / Math.max(1, range)));
}

export function steerFromKey(current: number, direction: 'left' | 'right', amount = 0.11): number {
  return Math.max(-1, Math.min(1, current + (direction === 'left' ? -1 : 1) * amount));
}

export function createJumpState(): JumpState {
  return { height: 0, velocity: 0, airTime: 0, jumpUsed: false };
}

/** A manual hop may be added once during ramp lift, but not during gliding. */
export function requestJump(state: JumpState, running: boolean, paused: boolean, gliding = false): boolean {
  if (!running || paused || gliding || state.jumpUsed) return false;
  state.jumpUsed = true;
  state.velocity += JUMP_VELOCITY;
  return true;
}

/** Advances vertical motion and releases the next jump only on landing. */
export function stepJump(state: JumpState, dt: number, gliding = false): boolean {
  if (state.height <= 0 && state.velocity <= 0 && !gliding) {
    state.height = 0;
    state.velocity = 0;
    state.jumpUsed = false;
    return false;
  }
  state.airTime += dt;
  state.velocity -= JUMP_GRAVITY * dt;
  if (gliding) state.velocity = Math.max(state.velocity, -2);
  state.height = Math.max(0, state.height + state.velocity * dt);
  const landed = state.height === 0 && state.velocity <= 0 && !gliding;
  if (landed) {
    state.velocity = 0;
    state.jumpUsed = false;
  }
  return landed;
}

export function clearsHazards(state: Pick<JumpState, 'height'>): boolean {
  return state.height >= HAZARD_CLEARANCE_HEIGHT;
}

export function hazardOutcome(state: Pick<JumpState, 'height'>, lateral: number, superActive: boolean): 'smash' | 'near-miss' | 'clear' | 'crash' {
  if (superActive) return 'smash';
  if (Math.abs(lateral) > 0.68) return 'near-miss';
  return clearsHazards(state) ? 'clear' : 'crash';
}
