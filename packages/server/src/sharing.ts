/**
 * Which documents are private to their uploader by default (health insurer statements and salary
 * certificates), and what a parse does about it (files.sharing, migration 027).
 */
import { db, orm, registry, schema } from "@finance/core";
import type { Route } from "./route";
const { and, eq } = orm;
const { files } = schema;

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
 * Settle who sees the file, inside the parse's writing transaction with the file row locked. A
 * personal document becomes private to its uploader and is never released by a parse; a new one that
 * is not personal is released. A choice made with the switch, and files from before, stay as they are.
 * Returns the file's privacy from now on.
 */
export async function applySharing(tx: ReturnType<typeof db>, file: { id: string; householdId: string }, personal: boolean): Promise<string | null> {
  const mine = and(eq(files.id, file.id), eq(files.householdId, file.householdId));
  const [now] = await tx.select({ privateTo: files.privateTo, sharing: files.sharing, uploadedBy: files.uploadedBy }).from(files).where(mine);
  if (!now || !now.sharing || now.sharing === "chosen") return now?.privateTo ?? null;
  const privateTo = personal ? now.uploadedBy : now.sharing === "pending" ? null : now.privateTo;
  await tx.update(files).set({ privateTo, sharing: "auto" }).where(mine);
  return privateTo;
}
