/** Calibrated values shared by the game simulation and presentation. */
export const SPEED = {
  MIN: 22.95,
  MAX: 40.8,
  INITIAL: 22.95,
  ACCELERATION: 0.12,
} as const;

export const PLAYER = {
  HOP_VELOCITY: 8.5,
  GRAVITY: 19.6,
  AIR_CONTROL: 0.72,
} as const;

export const POWERUPS = {
  FLIGHT: { id: 'flight', duration: 5.5, label: 'Flight' },
  SUPER: { id: 'super', duration: 6, label: 'Super' },
  MAGNET: { id: 'magnet', duration: 7, label: 'Fish Magnet' },
} as const;

export const SCORE = {
  FISH: 100,
  NEAR_MISS: 250,
  DISTANCE_INTERVAL: 10,
  DISTANCE_POINTS: 10,
} as const;

export const TRACK = {
  WIDTH: 12,
  SEGMENT_LENGTH: 48,
  RAMP_LENGTH: 26,
  GAP_LENGTH: 18,
  FORK_LENGTH: 64,
} as const;

export const CAMERA = {
  FOLLOW_DISTANCE: 13,
  FOLLOW_HEIGHT: 7,
  LOOK_AHEAD: 12,
  FOLLOW_SMOOTHING: 4.5,
} as const;

export const STAGE = { DISTANCE_INTERVAL: 500, TRANSITION_SECONDS: 2, ANNOUNCEMENT_SECONDS: 2.5 } as const;

export const GHOST_STYLES = [
  {
    id: 'best',
    label: 'BEST',
    body: '#008f9c',
    accent: '#00b8c4',
    rim: '#00fff0',
    opacity: 0.8,
    rimOpacity: 0.88,
  },
  {
    id: 'second-best',
    label: '2ND BEST',
    body: '#6f22e6',
    accent: '#9945ff',
    rim: '#f2a6ff',
    opacity: 0.78,
    rimOpacity: 0.88,
  },
] as const;

export const STORAGE_KEYS = {
  ROOT: 'cmf:t1:surf-slide:v1',
  PROTOTYPE_STATS: 'surf_slide_v2_stats',
  PROTOTYPE_GHOSTS: 'surf_slide_v2_ghosts',
} as const;
