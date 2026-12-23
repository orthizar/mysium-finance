/** Which parser a document goes to (RFC 0004): every registered parser is asked, the best clear answer wins. */
import { registry, type DocInput } from "@finance/core";

/** Fixed global defaults (RFC 0004): the confidence a parser needs, and its lead over the next one. */
export const THRESHOLD = 0.8;
export const MARGIN = 0.1;

export const HINTS = ["statement", "receipt", "tax", "insurance", "salary", "other"] as const;
export type DocTypeHint = (typeof HINTS)[number];
export const asHint = (v: unknown): DocTypeHint | undefined => HINTS.find((h) => h === v);

export interface Candidate {
  parser: string; // id
  confidence: number;
  reason: string;
}

export interface Route {
  /** The `kind` of the winner, when one parser is clearly right. */
  kind?: string;
  /** The ids of the parsers that claim the document equally: nobody is picked. */
  ambiguous?: string[];
  candidates: Candidate[];
}

export const detectAll = (doc: DocInput): Candidate[] =>
  registry
    .flatMap((p) => {
      const d = p.detect(doc);
      return d ? [{ parser: p.id, ...d }] : [];
    })
    .sort((a, b) => b.confidence - a.confidence);

const docTypeOf = (id: string) => registry.find((p) => p.id === id)?.docType;
/** The user's hint only breaks a tie between confident parsers; it never lifts a weak one. */
const fits = (hint: string | null, id: string) => (hint === "statement" ? ["statement", "card"].includes(docTypeOf(id)!) : docTypeOf(id) === hint);

/** `candidates` sorted by confidence, highest first. Neither `kind` nor `ambiguous` means no parser is confident enough. */
export function route(candidates: Candidate[], hint: string | null = null): Route {
  const top = candidates[0];
  if (!top || top.confidence < THRESHOLD) return { candidates };
  // Floating point: 0.9 - 0.8 must count as within 0.1.
  let close = candidates.filter((c) => top.confidence - c.confidence <= MARGIN + 1e-9);
  const hinted = close.filter((c) => fits(hint, c.parser));
  if (close.length > 1 && hinted.length === 1) close = hinted;
  if (close.length > 1) return { ambiguous: close.map((c) => c.parser), candidates };
  return { kind: registry.find((p) => p.id === close[0]!.parser)!.kind, candidates };
}

/** The parser id of a kind, or null when no plug-in has it. */
export const docTypeFor = (kind: string): string | null => registry.find((p) => p.kind === kind)?.id ?? null;
