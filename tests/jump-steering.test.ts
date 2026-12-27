import { describe, expect, it } from 'vitest';
import {
  clearsHazards,
  createJumpState,
  hazardOutcome,
  requestJump,
  steerFromDrag,
  steerFromKey,
  stepJump,
} from '../src/features/input/jumpPhysics';

describe('steering direction', () => {
  it('moves with a horizontal drag while preserving the offset and range', () => {
    expect(steerFromDrag(0, 60, 150)).toBeCloseTo(0.4);
    expect(steerFromDrag(0.25, 0, 150)).toBe(0.25);
    expect(steerFromDrag(-0.95, 300, 150)).toBe(1);
  });

  it('moves left and right for one key tap and repeated held-key steps', () => {
    expect(steerFromKey(0, 'right')).toBeCloseTo(0.11);
    expect(steerFromKey(0.11, 'right')).toBeCloseTo(0.22);
    expect(steerFromKey(0, 'left')).toBeCloseTo(-0.11);
    expect(steerFromKey(-0.11, 'left')).toBeCloseTo(-0.22);
  });
});

describe('manual jump', () => {
  it('makes a short hop, clears a hazard, lands, and permits the next jump', () => {
    const jump = createJumpState();
    expect(requestJump(jump, true, false)).toBe(true);
    let elapsed = 0;
    let clearedHazard = false;
    let hazardAtPeak: string | undefined;
    let landed = false;
    while (elapsed < 1 && !landed) {
      landed = stepJump(jump, 1 / 120);
      if (clearsHazards(jump)) {
        clearedHazard = true;
        hazardAtPeak = hazardOutcome(jump, 0, false);
      }
      elapsed += 1 / 120;
    }
    expect(clearedHazard).toBe(true);
    expect(hazardAtPeak).toBe('clear');
    expect(elapsed).toBeGreaterThan(0.5);
    expect(elapsed).toBeLessThan(0.8);
    expect(jump.height).toBe(0);
    expect(hazardOutcome(jump, 0, false)).toBe('crash');
    expect(requestJump(jump, true, false)).toBe(true);
  });

  it('allows one jump during ramp lift, rejects gliding and double jumps until landing', () => {
    const jump = createJumpState();
    jump.velocity = 8.5; // Existing ramp lift.
    stepJump(jump, 0.1);
    expect(requestJump(jump, true, false)).toBe(true);
    expect(requestJump(jump, true, false)).toBe(false);
    for (let i = 0; i < 180 && jump.height > 0; i++) stepJump(jump, 1 / 120);
    expect(jump.height).toBe(0);
    expect(requestJump(jump, true, false)).toBe(true);

    const glider = createJumpState();
    stepJump(glider, 0.1, true);
    expect(requestJump(glider, true, false, true)).toBe(false);
  });

  it('ignores input when paused or outside a run', () => {
    const jump = createJumpState();
    expect(requestJump(jump, false, false)).toBe(false);
    expect(requestJump(jump, true, true)).toBe(false);
    expect(jump.velocity).toBe(0);
  });

  it('keeps existing smash and near-miss hazard outcomes', () => {
    const jump = createJumpState();
    expect(hazardOutcome(jump, 0, true)).toBe('smash');
    expect(hazardOutcome(jump, 0.8, false)).toBe('near-miss');
  });
});
