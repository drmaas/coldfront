/** SPDX-License-Identifier: GPL-3.0-only */

import type { Camera } from "./radarCamera";

/** Shared default for Weather and Air quality maps. */
export const DEFAULT_MAP_CAMERA: Camera = { zoom: 6, pan: { x: 0, y: 0 } };

/** Camera after a place/ZIP change: zoom 6, centered on the pin. */
export function resetMapCamera(): Camera {
  return { zoom: DEFAULT_MAP_CAMERA.zoom, pan: { ...DEFAULT_MAP_CAMERA.pan } };
}

export function camerasEqual(a: Camera, b: Camera): boolean {
  return a.zoom === b.zoom && a.pan.x === b.pan.x && a.pan.y === b.pan.y;
}
