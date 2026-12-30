/**
 * Every Revolut crypto export keeps its own rows, so that deleting or unticking one leaves the
 * others whole. What overlaps is counted once here, when read, over the files the caller sees.
 */

interface Row {
  fileId: string;
  uploadedAt: Date | string;
  /** `kind|date|isin|units|total|currency|<local time>#n`, for a fee followed by `|account|kind|seq`. */
  dedupeKey: string;
}

const QUARTER = 15 * 60_000;
/** From UTC-12 to UTC+14: the same moment printed by two clocks is at most this far apart. */
const ZONES = 26 * 60 * 60_000;

function read(key: string): { what: string; at: number } {
  const [kind, , isin, units, total, currency, ref, ...rest] = key.split("|");
  // Without a time (not a key this parser writes) a row only matches itself.
  const at = Date.parse(`${ref?.split("#")[0]}Z`);
  return Number.isNaN(at) ? { what: key, at: 0 } : { what: [kind, isin, units, total, currency, ...rest.slice(0, 2)].join("|"), at };
}

/**
 * The rows that count. The time is printed in the downloader's zone, so a row of another file is
 * the same one when coin, quantity and money agree and the times differ by whole quarter hours
 * within 26 hours. Rows of one file are never merged: identical trades there are two trades.
 */
export function countedOnce<R extends Row>(rows: R[]): R[] {
  const files = new Map<string, R[]>();
  for (const r of [...rows].sort((a, b) => +new Date(a.uploadedAt) - +new Date(b.uploadedAt) || a.fileId.localeCompare(b.fileId) || a.dedupeKey.localeCompare(b.dedupeKey))) {
    const list = files.get(r.fileId);
    if (list) list.push(r);
    else files.set(r.fileId, [r]);
  }
  const known = new Map<string, { at: number; file: string }[]>();
  const out: R[] = [];
  for (const [file, list] of files) {
    let open = list.map((row) => ({ row, ...read(row.dedupeKey) }));
    // The same clock first, then the nearest: a shifted row must not take an exact one's place.
    for (const same of [true, false]) {
      open = open.filter((r) => {
        const near = (known.get(r.what) ?? [])
          .filter((k) => k.file !== file && (same ? k.at === r.at : Math.abs(k.at - r.at) <= ZONES && (k.at - r.at) % QUARTER === 0))
          .sort((a, b) => Math.abs(a.at - r.at) - Math.abs(b.at - r.at))[0];
        // Taken by this file: no second row of it can meet the same one.
        if (near) near.file = file;
        return !near;
      });
    }
    for (const r of open) {
      known.set(r.what, [...(known.get(r.what) ?? []), { at: r.at, file }]);
      out.push(r.row);
    }
  }
  return out;
}
