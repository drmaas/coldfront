/**
 * Re-export the shared AirNow observation parser from `domain.ts`.
 * The applet uses the Rust twin in `coldfront-core`; the contract locks both.
 */

export { parseAirNowObservations, type AirNowCurrent } from "./domain";
