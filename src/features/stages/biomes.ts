export interface Biome {
  name: string;
  sky: number;
  fog: number;
  fogFar: number;
  rail: number;
  railGlow: number;
  fill: number;
  scenery: number;
  flavour: string;
}

export const BIOMES: readonly Biome[] = [
  { name: 'Daybreak Ice', sky: 0x9bdcf5, fog: 0x9bdcf5, fogFar: 260, rail: 0xe6f9ff, railGlow: 0x00c8ff, fill: 0xe5faff, scenery: 0xffffff, flavour: 'snow drifts' },
  { name: 'Glacier Pass', sky: 0x12566a, fog: 0x287a82, fogFar: 225, rail: 0x8cf5ec, railGlow: 0x00e2cf, fill: 0x86d8d1, scenery: 0x9ee6d7, flavour: 'crystalline spires' },
  { name: 'Sunset Drift', sky: 0xf18a7a, fog: 0xf1b4ae, fogFar: 240, rail: 0xffe0b5, railGlow: 0xff9a55, fill: 0xffc49b, scenery: 0xffc2bd, flavour: 'sunset haze' },
  { name: 'Polar Night', sky: 0x10183f, fog: 0x252955, fogFar: 210, rail: 0xf1f6ff, railGlow: 0x93d9ff, fill: 0xa6c8ff, scenery: 0xaabbea, flavour: 'stars and moonlit ice' },
  { name: 'Aurora Run', sky: 0x183054, fog: 0x754078, fogFar: 235, rail: 0xb9ffd9, railGlow: 0xe45eff, fill: 0x8ce9c6, scenery: 0xcaa7ef, flavour: 'aurora ribbons' },
  { name: 'Frozen Harbour', sky: 0x385b83, fog: 0x7183a0, fogFar: 250, rail: 0xffd18c, railGlow: 0xffa347, fill: 0xf4c893, scenery: 0xb6d5f0, flavour: 'harbour lights' },
] as const;

export function stageForDistance(distance: number, interval = 500): number {
  return Math.floor(Math.max(0, distance) / interval) + 1;
}

export function biomeForStage(stage: number): Biome {
  return BIOMES[(Math.max(1, Math.floor(stage)) - 1) % BIOMES.length]!;
}

export function stageForDistanceState(distance: number, currentStage: number, interval = 500): { stage: number; changed: boolean } {
  const stage = stageForDistance(distance, interval);
  return { stage, changed: stage !== currentStage };
}
