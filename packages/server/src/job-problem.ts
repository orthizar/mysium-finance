/**
 * Why a job failed, as a code. `jobs.error` is free text from anywhere (parsers, the database, a
 * provider), so it can quote a document or a connection string: it never leaves the server. Only the
 * code does, and anything not recognised is "unknown" (the operator has the text in the worker's log).
 */
const PROBLEMS = [
  [/^no opt-in to model inference/, "no_consent"],
  [/^the document is not parsed yet$/, "not_parsed"],
  [/^the document could not be parsed$/, "parse_failed"],
  [/^encrypted PDF/, "encrypted"],
  [/^the document has no readable text$/, "no_text"],
  [/^(more than \d+ pages|the document is too long|too many (bookings|lines)|XML document too large)/, "too_large"],
  [/^no vision model is configured$/, "no_vision"],
  [/^the photo's metadata cannot be removed/, "photo_metadata"],
  [/^(the model (refused|answered)|the answer |no positive total)/, "bad_answer"],
  [/^blob [0-9a-f]+ is not in the store$/, "missing_original"],
  [/^exchange rates: /, "rates_unavailable"],
] as const;

export type JobProblem = (typeof PROBLEMS)[number][1] | "unknown";

export const problemOf = (error: string | null): JobProblem | null => (error === null ? null : (PROBLEMS.find(([p]) => p.test(error))?.[1] ?? "unknown"));
