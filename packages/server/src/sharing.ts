/**
 * Which documents are private to their uploader by default (health insurer statements and salary
 * certificates), and what a parse does about it (files.sharing, migration 027).
 */
import { db, kindFromName, orm, registry, schema } from "@finance/core";
import { route, type Candidate, type Route } from "./route";
const { and, eq, isNull, ne, or } = orm;
const { files, receipts } = schema;

const PERSONAL = ["insurance", "salary"];
/** By a parser's `kind` or id. */
export const isPersonal = (parser: string): boolean => registry.some((p) => (p.kind === parser || p.id === parser) && PERSONAL.includes(p.docType));

/**
 * Whether the document may be a personal one. A clear winner decides; without one, any claim, the
 * kind from the file name or the uploader's hint is enough: in doubt it stays private.
 */
export const maybePersonal = (kind: string, routed: Route, hint: string | null) =>
  routed.kind ? isPersonal(routed.kind) : isPersonal(kind) || PERSONAL.includes(hint ?? "") || routed.candidates.some((c) => isPersonal(c.parser));

/**
 * Whether a file was private only because nobody could tell: no parser clearly read its content, and
 * something (its name, the hint, a weak claim) spoke for a personal one. The user's own pick of
 * another parser then settles it.
 */
export function heldInDoubt(name: string, hint: string | null, detected: Candidate[]) {
  const content = route(detected, hint);
  return !content.kind && maybePersonal(kindFromName(name), content, hint);
}

/**
 * Settle who sees the file, inside the parse's writing transaction with the file row locked. A
 * personal document becomes private to its uploader and is never released by a parse; a new one that
 * is not personal is released, and so is one held in doubt once the user says what it is (`release`).
 * A new one that could not be read at all (`unread`) stays held, with the switch, until it can be.
 * A choice made with the switch, and files from before, stay as they are. A receipt of the file follows
 * it; its split is taken back when the privacy moves or the file is no receipt any more, so that it
 * neither keeps counting nor gets out of reach. Returns the file's privacy from now on.
 */
export async function applySharing(tx: ReturnType<typeof db>, file: { id: string; householdId: string }, kind: string, personal: boolean, { release = false, unread = false } = {}): Promise<string | null> {
  const mine = and(eq(files.id, file.id), eq(files.householdId, file.householdId));
  const [now] = await tx.select({ privateTo: files.privateTo, sharing: files.sharing, uploadedBy: files.uploadedBy }).from(files).where(mine);
  if (!now) return null;
  // A new upload nothing could be read of may be anything: it waits, private, for a reading or the uploader.
  const decides = !!now.sharing && now.sharing !== "chosen" && !(unread && !personal && now.sharing === "pending");
  const privateTo = !decides ? now.privateTo : personal ? now.uploadedBy : now.sharing === "pending" || release ? null : now.privateTo;
  if (decides) await tx.update(files).set({ privateTo, sharing: "auto" }).where(mine);
  const moved = privateTo !== now.privateTo;
  if (moved || isPersonal(kind)) {
    await tx
      .update(receipts)
      .set({ privateTo, status: "review", transactionId: null, accountId: null })
      .where(and(eq(receipts.fileId, file.id), eq(receipts.householdId, file.householdId)));
  }
  return privateTo;
}

/**
 * Make a file private because an account it concerns is. The privacy is then the account's, not this
 * default's (`sharing` null: no switch, no release). A choice made with the switch stays.
 */
export async function followAccount(tx: ReturnType<typeof db>, file: { id: string; householdId: string }, privateTo: string) {
  await tx
    .update(files)
    .set({ privateTo, sharing: null })
    .where(and(eq(files.id, file.id), eq(files.householdId, file.householdId), isNull(files.privateTo), or(isNull(files.sharing), ne(files.sharing, "chosen"))));
}
