export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

interface MotionQuery {
  matches: boolean;
}

/** Radar loop starts paused regardless of reduced-motion preference. */
export function initialRadarPlaying(): boolean {
  return false;
}

/**
 * When reduced motion turns on, pause. When it turns off, keep the current
 * play/pause choice — never auto-start the loop.
 */
export function playingAfterMotionChange(playing: boolean, query: MotionQuery | null): boolean {
  if (query?.matches) return false;
  return playing;
}

/** The OS reduce-motion setting, or null where matchMedia is unavailable. */
export function reducedMotionQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(REDUCED_MOTION_QUERY);
}