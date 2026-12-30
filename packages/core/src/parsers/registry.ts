/**
 * Every parser, imported explicitly (no filesystem scanning: works in a bundle and keeps the list
 * reviewable). Order matters only for a file name two parsers both claim: the first wins.
 */
import { parser as camt053 } from "./camt053";
import { parser as ech0196 } from "./ch/ech0196";
import { parser as lohnausweis } from "./ch/lohnausweis";
import { parser as pillar3a } from "./ch/pillar3a";
import { parser as clientis } from "./clientis/kontoauszug";
import type { DocInput, Parser } from "./contract";
import { parser as csv } from "./csv";
import { parser as cre } from "./postfinance/cre";
import { parser as dep } from "./postfinance/dep";
import { parser as kk } from "./postfinance/kk";
import { parser as kkInterest } from "./postfinance/kk_interest";
import { parser as rep } from "./postfinance/rep";
import { parser as tax } from "./postfinance/tax";
import { parser as swica } from "./swica/leistungsabrechnung";
import { parser as visana } from "./visana/leistungsabrechnung";
import { parser as raiffeisen } from "./raiffeisen/kontoauszug";
import { parser as valiant } from "./valiant/kontoauszug";
import { parser as revolutCrypto } from "./revolut/crypto";
import { parser as revolutCryptoCsv } from "./revolut/crypto_csv";
import { parser as sqDividends } from "./swissquote/dividends";
import { parser as sqInterest } from "./swissquote/interest";
import { parser as sqPortfolio } from "./swissquote/portfolio";
import { parser as yuh } from "./yuh/statement";

const list: Parser[] = [];
export const registry: readonly Parser[] = list;

export function register(p: Parser): void {
  if (list.some((o) => o.id === p.id || o.kind === p.kind)) throw new Error(`parser ${p.id}: id or kind already registered`);
  list.push(p);
}

// ech0196 first: it detects by content, which wins a tie with a file name.
for (const p of [ech0196, rep, kk, kkInterest, dep, tax, cre, lohnausweis, pillar3a, visana, swica, clientis, valiant, raiffeisen, yuh, sqDividends, sqInterest, sqPortfolio, revolutCrypto, revolutCryptoCsv, camt053, csv]) register(p);

export const byKind = (kind: string): Parser | undefined => list.find((p) => p.kind === kind);

/** The most confident parser for a document. */
export function detect(doc: DocInput): { parser: Parser; confidence: number; reason: string } | undefined {
  let best: { parser: Parser; confidence: number; reason: string } | undefined;
  for (const parser of list) {
    const d = parser.detect(doc);
    if (d && d.confidence > (best?.confidence ?? 0)) best = { parser, ...d };
  }
  return best;
}
