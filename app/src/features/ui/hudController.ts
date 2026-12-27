/**
 * Strictly DOM-safe HUD & Modal Controller for Surf Slide.
 * Uses only textContent, hidden, dataset, style, and attribute updates (zero innerHTML).
 */

export type GameScreen = 'menu' | 'playing' | 'paused' | 'results';

export type PowerUpKind = 'flight' | 'super' | 'magnet';

export type CalloutTone = 'info' | 'bonus' | 'powerup' | 'best';

export interface ActivePowerUpState {
  kind: PowerUpKind;
  remainingSeconds: number;
  durationSeconds: number;
}

export interface StandingsView {
  playerDistance: number;
  bestGhostDistance: number | null;
  secondGhostDistance: number | null;
}

export interface MenuStatsView {
  bestScore: number;
  bestDistance: number;
  ghostCount: number;
  bestGhostDistance?: number | null;
  secondGhostDistance?: number | null;
}

export interface LiveHudView {
  score: number;
  distance: number;
  fish: number;
  bestScore: number;
  speed?: number;
  powerUp?: ActivePowerUpState | null;
  standings?: StandingsView;
}

export interface RunResultsView {
  score: number;
  distance: number;
  fish: number;
  nearMisses: number;
  bestScore: number;
  isNewBest: boolean;
  standings?: StandingsView;
}

export interface HudCallbacks {
  onPlay?: () => void;
  onResume?: () => void;
  onRestart?: () => void;
  onMenu?: () => void;
  onPause?: () => void;
  onToggleMute?: () => void;
}

const RING_RADIUS = 26;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const POWERUP_LABELS: Record<PowerUpKind, string> = {
  flight: 'FLIGHT',
  super: 'SUPER',
  magnet: 'MAGNET',
};

function getEl<T extends HTMLElement | SVGElement>(id: string): T | null {
  if (typeof document === 'undefined') return null;
  return document.getElementById(id) as T | null;
}

function formatDeltaMeters(playerDist: number, ghostDist: number | null): string {
  if (ghostDist === null || !Number.isFinite(ghostDist)) {
    return '--';
  }
  const delta = Math.round(playerDist) - Math.round(ghostDist);
  if (delta > 0) return `+${delta}m`;
  if (delta < 0) return `${delta}m`;
  return '0m';
}

function formatWhole(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString('en-US');
}

export class HudController {
  private readonly hudEl = getEl<HTMLElement>('hud');
  private readonly scoreEl = getEl<HTMLElement>('score-value');
  private readonly distanceEl = getEl<HTMLElement>('distance-value');
  private readonly fishEl = getEl<HTMLElement>('fish-value');
  private readonly bestEl = getEl<HTMLElement>('best-value');

  private readonly standingYouEl = getEl<HTMLElement>('standing-you');
  private readonly standingBestEl = getEl<HTMLElement>('standing-best');
  private readonly standingSecondEl = getEl<HTMLElement>('standing-second');

  private readonly powerupHudEl = getEl<HTMLElement>('powerup-hud');
  private readonly powerupRingEl = getEl<SVGCircleElement>('powerup-ring-progress');
  private readonly powerupNameEl = getEl<HTMLElement>('powerup-name');
  private readonly powerupTimerEl = getEl<HTMLElement>('powerup-timer');

  private readonly calloutEl = getEl<HTMLElement>('hud-callout');
  private readonly steerHintEl = getEl<HTMLElement>('steer-hint');

  private readonly menuOverlayEl = getEl<HTMLElement>('menu-overlay');
  private readonly menuBestScoreEl = getEl<HTMLElement>('menu-best-score');
  private readonly menuBestDistanceEl = getEl<HTMLElement>('menu-best-distance');
  private readonly menuGhostStatusEl = getEl<HTMLElement>('menu-ghost-status');

  private readonly pauseOverlayEl = getEl<HTMLElement>('pause-overlay');

  private readonly resultsOverlayEl = getEl<HTMLElement>('results-overlay');
  private readonly resultsNewBestEl = getEl<HTMLElement>('results-new-best');
  private readonly resultsScoreEl = getEl<HTMLElement>('results-score');
  private readonly resultsDistanceEl = getEl<HTMLElement>('results-distance');
  private readonly resultsFishEl = getEl<HTMLElement>('results-fish');
  private readonly resultsNearMissesEl = getEl<HTMLElement>('results-near-misses');
  private readonly resultsBestEl = getEl<HTMLElement>('results-best');
  private readonly resultsStandingsEl = getEl<HTMLElement>('results-standings');

  private readonly btnPlay = getEl<HTMLButtonElement>('btn-play');
  private readonly btnMenuMute = getEl<HTMLButtonElement>('btn-menu-mute');
  private readonly btnHudMute = getEl<HTMLButtonElement>('btn-mute');
  private readonly muteIconEl = getEl<HTMLElement>('mute-icon');
  private readonly btnPause = getEl<HTMLButtonElement>('btn-pause');
  private readonly btnResume = getEl<HTMLButtonElement>('btn-resume');
  private readonly btnRestartPause = getEl<HTMLButtonElement>('btn-restart-pause');
  private readonly btnPauseMute = getEl<HTMLButtonElement>('btn-pause-mute');
  private readonly btnQuitMenu = getEl<HTMLButtonElement>('btn-quit-menu');
  private readonly btnRideAgain = getEl<HTMLButtonElement>('btn-ride-again');
  private readonly btnResultsMenu = getEl<HTMLButtonElement>('btn-results-menu');

  private calloutTimerId: number | null = null;
  private steerHintTimerId: number | null = null;
  private currentScreen: GameScreen = 'menu';
  private listeners: Array<{ el: HTMLElement; handler: () => void }> = [];

  constructor(callbacks?: HudCallbacks) {
    if (this.powerupRingEl) {
      this.powerupRingEl.style.strokeDasharray = `${RING_CIRCUMFERENCE.toFixed(2)}`;
      this.powerupRingEl.style.strokeDashoffset = '0';
    }
    if (callbacks) {
      this.bindCallbacks(callbacks);
    }
  }

  public getScreen(): GameScreen {
    return this.currentScreen;
  }

  public setScreen(screen: GameScreen): void {
    this.currentScreen = screen;

    if (this.menuOverlayEl) this.menuOverlayEl.hidden = screen !== 'menu';
    if (this.hudEl) this.hudEl.hidden = screen !== 'playing' && screen !== 'paused';
    if (this.pauseOverlayEl) this.pauseOverlayEl.hidden = screen !== 'paused';
    // Results overlay stays open indefinitely until the player taps Ride Again or Menu.
    if (this.resultsOverlayEl) this.resultsOverlayEl.hidden = screen !== 'results';

    if (screen !== 'playing') {
      this.clearCallout();
      this.hideSteerHint();
    }
  }

  public bindCallbacks(callbacks: HudCallbacks): void {
    this.unbindCallbacks();

    const bind = (el: HTMLElement | null, fn?: () => void): void => {
      if (!el || !fn) return;
      const handler = (): void => fn();
      el.addEventListener('click', handler);
      this.listeners.push({ el, handler });
    };

    bind(this.btnPlay, callbacks.onPlay);
    bind(this.btnRideAgain, callbacks.onPlay ?? callbacks.onRestart);
    bind(this.btnRestartPause, callbacks.onRestart ?? callbacks.onPlay);
    bind(this.btnResume, callbacks.onResume);
    bind(this.btnPause, callbacks.onPause);
    bind(this.btnQuitMenu, callbacks.onMenu);
    bind(this.btnResultsMenu, callbacks.onMenu);
    bind(this.btnMenuMute, callbacks.onToggleMute);
    bind(this.btnHudMute, callbacks.onToggleMute);
    bind(this.btnPauseMute, callbacks.onToggleMute);
  }

  public unbindCallbacks(): void {
    for (const { el, handler } of this.listeners) {
      el.removeEventListener('click', handler);
    }
    this.listeners = [];
  }

  public updateMenuStats(stats: MenuStatsView): void {
    if (this.menuBestScoreEl) {
      this.menuBestScoreEl.textContent = formatWhole(stats.bestScore);
    }
    if (this.menuBestDistanceEl) {
      this.menuBestDistanceEl.textContent = `${Math.max(0, Math.round(stats.bestDistance))}m`;
    }
    if (this.menuGhostStatusEl) {
      if (stats.ghostCount <= 0) {
        this.menuGhostStatusEl.textContent = 'No ghost runs yet — set your first pace!';
      } else if (stats.ghostCount === 1) {
        const bestDist = Math.round(stats.bestGhostDistance ?? stats.bestDistance);
        this.menuGhostStatusEl.textContent = `1 ghost active: BEST (${bestDist}m)`;
      } else {
        const bestDist = Math.round(stats.bestGhostDistance ?? stats.bestDistance);
        const secondDist = Math.round(stats.secondGhostDistance ?? 0);
        this.menuGhostStatusEl.textContent =
          `2 ghosts active: BEST (${bestDist}m) · 2ND BEST (${secondDist}m)`;
      }
    }
  }

  public updateHud(view: LiveHudView): void {
    if (this.scoreEl) {
      this.scoreEl.textContent = formatWhole(view.score);
    }
    if (this.distanceEl) {
      this.distanceEl.textContent = `${Math.max(0, Math.round(view.distance))}m`;
    }
    if (this.fishEl) {
      this.fishEl.textContent = formatWhole(view.fish);
    }
    if (this.bestEl) {
      this.bestEl.textContent = formatWhole(view.bestScore);
    }
    if (this.hudEl && view.speed !== undefined) {
      this.hudEl.dataset.speed = `${Math.round(view.speed)}`;
    }
    if (view.standings) {
      this.updateStandings(view.standings);
    }
    if (view.powerUp !== undefined) {
      this.updatePowerUp(view.powerUp);
    }
  }

  public updateStandings(standings: StandingsView): void {
    const playerMeters = Math.max(0, Math.round(standings.playerDistance));
    if (this.standingYouEl) {
      this.standingYouEl.textContent = `YOU ${playerMeters}m`;
    }
    if (this.standingBestEl) {
      const delta = formatDeltaMeters(standings.playerDistance, standings.bestGhostDistance);
      this.standingBestEl.textContent = `BEST ${delta}`;
    }
    if (this.standingSecondEl) {
      const delta = formatDeltaMeters(standings.playerDistance, standings.secondGhostDistance);
      this.standingSecondEl.textContent = `2ND BEST ${delta}`;
    }
  }

  public updatePowerUp(active: ActivePowerUpState | null): void {
    if (!this.powerupHudEl) return;

    if (!active || active.remainingSeconds <= 0 || active.durationSeconds <= 0) {
      this.powerupHudEl.hidden = true;
      this.powerupHudEl.removeAttribute('data-powerup');
      return;
    }

    this.powerupHudEl.hidden = false;
    this.powerupHudEl.dataset.powerup = active.kind;

    if (this.powerupNameEl) {
      this.powerupNameEl.textContent = POWERUP_LABELS[active.kind];
    }
    if (this.powerupTimerEl) {
      this.powerupTimerEl.textContent = `${active.remainingSeconds.toFixed(1)}s`;
    }
    if (this.powerupRingEl) {
      const ratio = Math.max(0, Math.min(1, active.remainingSeconds / active.durationSeconds));
      const offset = RING_CIRCUMFERENCE * (1 - ratio);
      this.powerupRingEl.style.strokeDashoffset = `${offset.toFixed(2)}`;
    }
  }

  public showCallout(message: string, tone: CalloutTone = 'info', durationMs = 1500): void {
    if (!this.calloutEl) return;

    if (this.calloutTimerId !== null) {
      window.clearTimeout(this.calloutTimerId);
      this.calloutTimerId = null;
    }

    this.calloutEl.textContent = message;
    this.calloutEl.dataset.tone = tone;
    this.calloutEl.hidden = false;

    if (durationMs > 0) {
      this.calloutTimerId = window.setTimeout(() => {
        this.clearCallout();
      }, durationMs);
    }
  }

  public showToast(message: string, tone: CalloutTone = 'info', durationMs = 1500): void {
    this.showCallout(message, tone, durationMs);
  }

  public clearCallout(): void {
    if (this.calloutTimerId !== null) {
      window.clearTimeout(this.calloutTimerId);
      this.calloutTimerId = null;
    }
    if (this.calloutEl) {
      this.calloutEl.hidden = true;
      this.calloutEl.textContent = '';
      this.calloutEl.removeAttribute('data-tone');
    }
  }

  public showSteerHint(durationMs = 3600): void {
    if (!this.steerHintEl) return;

    if (this.steerHintTimerId !== null) {
      window.clearTimeout(this.steerHintTimerId);
      this.steerHintTimerId = null;
    }

    this.steerHintEl.hidden = false;
    if (durationMs > 0) {
      this.steerHintTimerId = window.setTimeout(() => {
        this.hideSteerHint();
      }, durationMs);
    }
  }

  public hideSteerHint(): void {
    if (this.steerHintTimerId !== null) {
      window.clearTimeout(this.steerHintTimerId);
      this.steerHintTimerId = null;
    }
    if (this.steerHintEl) {
      this.steerHintEl.hidden = true;
    }
  }

  public setMuted(muted: boolean): void {
    const label = muted ? 'Sound: OFF' : 'Sound: ON';
    const pressed = muted ? 'true' : 'false';

    if (this.muteIconEl) {
      this.muteIconEl.textContent = muted ? '🔇' : '🔊';
    }
    if (this.btnHudMute) {
      this.btnHudMute.setAttribute('aria-pressed', pressed);
    }
    if (this.btnMenuMute) {
      this.btnMenuMute.textContent = label;
      this.btnMenuMute.setAttribute('aria-pressed', pressed);
    }
    if (this.btnPauseMute) {
      this.btnPauseMute.textContent = label;
      this.btnPauseMute.setAttribute('aria-pressed', pressed);
    }
  }

  public showResults(results: RunResultsView): void {
    if (this.resultsScoreEl) {
      this.resultsScoreEl.textContent = formatWhole(results.score);
    }
    if (this.resultsDistanceEl) {
      this.resultsDistanceEl.textContent = `${Math.max(0, Math.round(results.distance))}m`;
    }
    if (this.resultsFishEl) {
      this.resultsFishEl.textContent = formatWhole(results.fish);
    }
    if (this.resultsNearMissesEl) {
      this.resultsNearMissesEl.textContent = formatWhole(results.nearMisses);
    }
    if (this.resultsBestEl) {
      this.resultsBestEl.textContent = formatWhole(results.bestScore);
    }
    if (this.resultsNewBestEl) {
      this.resultsNewBestEl.hidden = !results.isNewBest;
    }
    if (this.resultsStandingsEl) {
      const s = results.standings;
      if (!s) {
        this.resultsStandingsEl.textContent = `YOU ${Math.max(0, Math.round(results.distance))}m`;
      } else {
        const you = `YOU ${Math.max(0, Math.round(s.playerDistance))}m`;
        const best = s.bestGhostDistance !== null
          ? `BEST ${Math.round(s.bestGhostDistance)}m (${formatDeltaMeters(s.playerDistance, s.bestGhostDistance)})`
          : 'BEST --';
        const second = s.secondGhostDistance !== null
          ? `2ND BEST ${Math.round(s.secondGhostDistance)}m (${formatDeltaMeters(s.playerDistance, s.secondGhostDistance)})`
          : '2ND BEST --';
        this.resultsStandingsEl.textContent = `${you} · ${best} · ${second}`;
      }
    }

    this.setScreen('results');
  }

  public destroy(): void {
    this.clearCallout();
    this.hideSteerHint();
    this.unbindCallbacks();
  }
}
