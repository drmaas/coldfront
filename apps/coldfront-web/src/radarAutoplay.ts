export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

interface MotionQuery {
  matches: boolean;
}

/** Radar always starts paused; users press Play when they want a loop. */
export function initialRadarPlaying(): boolean {
  return false;
}

/**
 * Reduced motion forces pause and never auto-starts. Otherwise keep the user's
 * Play/Pause choice (`playing` unchanged).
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