/** What GET /v1/jobs answers, and the words for its codes. */
export interface Job {
  id: number;
  kind: string;
  status: "waiting" | "running" | "failed" | "done";
  wait: string | null;
  problem: string | null;
  attempts: number;
  maxAttempts: number;
  nextRun: string | null;
  /** null where the time would tell what others did. */
  updatedAt: string | null;
  document: { id: string; name: string } | null;
}
export interface JobList {
  now: string;
  /** Something runs or is about to: keep refreshing. */
  live: boolean;
  jobs: Job[];
}

const KINDS: Record<string, string> = {
  parse: "Read a document",
  categorise: "Sort bookings into categories",
  receipt: "Read a receipt with the model",
  "suggest-categories": "Suggest categories with the model",
  extract: "Read an unknown layout with the model",
  "fx-sync": "Fetch exchange rates",
};
export const kindText = (kind: string) => KINDS[kind] ?? "Background task";

const WAITS: Record<string, string> = {
  in_line: "Waiting for its turn.",
  retry: "Will be tried again.",
  busy: "The model provider is busy.",
  not_parsed: "Waiting until the document has been read.",
  no_provider: "No model provider is set up on this server.",
  no_vision: "No model that reads pictures is set up on this server.",
  not_enabled: "Reading documents with a model is switched off for this household.",
  no_consent: "Someone whose private data this concerns has not agreed to model reading.",
};
export const waitText = (wait: string) => WAITS[wait] ?? "Waiting.";
/** A wait the household page can end. */
export const needsSettings = (wait: string | null) => wait === "not_enabled" || wait === "no_consent";

const PROBLEMS: Record<string, string> = {
  no_consent: "Consent for reading it with a model was missing.",
  not_parsed: "The document had not been read yet.",
  parse_failed: "The document could not be read.",
  encrypted: "The PDF has a password. Upload a copy without one.",
  no_text: "No readable text was found in the document.",
  too_large: "The document is too long to be read.",
  no_vision: "No model that reads pictures is set up.",
  photo_metadata: "The photo’s hidden details could not be removed, so it was not sent.",
  bad_answer: "The model gave no usable answer.",
  missing_original: "The stored original file is missing.",
  rates_unavailable: "The exchange rate source gave no usable answer.",
};
export const problemText = (problem: string) => PROBLEMS[problem] ?? "Something went wrong. The server log has the details.";

/** "in 30 s", "in 5 min", "in 3 h", measured from the server's clock. */
export function inText(at: string, now: string): string {
  const s = Math.max(1, Math.round((Date.parse(at) - Date.parse(now)) / 1000));
  return s < 60 ? `in ${s} s` : s < 3600 ? `in ${Math.round(s / 60)} min` : `in ${Math.round(s / 3600)} h`;
}

export const retryText = (kind: string, queued: boolean) =>
  `${kindText(kind)}: ${queued ? "queued again." : "not queued, a job for it is already waiting or done."}`;

/** The wait before the next refresh, after `unchanged` answers that said nothing new; null: stop. */
export const nextPoll = (unchanged: number): number | null => (unchanged >= 12 ? null : Math.min(3000 * 2 ** unchanged, 60_000));

export const GROUPS = [
  { status: "running", title: "Running" },
  { status: "waiting", title: "Waiting" },
  { status: "failed", title: "Failed" },
  { status: "done", title: "Done in the last 7 days" },
] as const;
