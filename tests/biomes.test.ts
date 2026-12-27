import { describe, expect, it } from 'vitest';
import { BIOMES, biomeForStage, stageForDistance, stageForDistanceState } from '../src/features/stages/biomes';

describe('stage biome progression', () => {
  it('cycles biomes every 500 m while stage numbers keep increasing', () => {
    expect(stageForDistance(0)).toBe(1);
    expect(biomeForStage(stageForDistance(0)).name).toBe('Daybreak Ice');
    expect(stageForDistance(500)).toBe(2);
    expect(biomeForStage(stageForDistance(500)).name).toBe('Glacier Pass');
    expect(stageForDistance(5000)).toBe(11);
    expect(biomeForStage(stageForDistance(5000))).toEqual(BIOMES[4]);
  });

  it('only reports a transition once the stage changes', () => {
    expect(stageForDistanceState(499.9, 1)).toEqual({ stage: 1, changed: false });
    expect(stageForDistanceState(500, 1)).toEqual({ stage: 2, changed: true });
    expect(stageForDistanceState(501, 2)).toEqual({ stage: 2, changed: false });
  });
});
