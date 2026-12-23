/** Values that are safe in fixtures: the anonymiser and the generator use nothing else. */

/**
 * The IBANs fixtures may hold: the same list as IBAN_ALLOWLIST in .github/workflows/pr-checks.yml
 * (a test keeps them equal). The first two have valid check digits, the last is a placeholder.
 */
export const SYNTHETIC_IBANS = ["CH9300762011623852957", "CH5604835012345678009", "CH0000000000000000000"] as const;

export const PERSONS = ["MUSTER ANNA", "BEISPIEL BEAT", "VORLAGE CARLA", "PROBE DANIEL"];

export const MERCHANTS = [
  "Pizzeria Roma",
  "Muster Markt",
  "Beispiel Apotheke",
  "Vorlage Buchhandlung",
  "Musterstrasse",
  "Probe Bäckerei",
  "Muster AG",
  "Beispiel Garage",
  "Vorlage Kiosk",
  "Musterwil",
];

/** "CH93 0076 …": groups of four, as statements print it. */
export const spacedIban = (iban: string) => iban.replace(/(.{4})(?=.)/g, "$1 ");

/** A small seeded generator (mulberry32): the same seed gives the same document. Not for secrets. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  /** An integer in [min, max]. */
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return { next, int, pick: <T>(xs: readonly T[]) => xs[int(0, xs.length - 1)]! };
}

/** Rappen to "1'234.50". */
export function francs(r: number, separator = "'"): string {
  const a = Math.abs(r);
  const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+$)/g, separator);
  return `${r < 0 ? "-" : ""}${whole}.${String(a % 100).padStart(2, "0")}`;
}
