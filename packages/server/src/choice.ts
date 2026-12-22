/** What the user decided about a document in the review inbox (RFC 0004), and how a parse job respects it. */
import { db, orm, registry, schema } from "@finance/core";
import type { Candidate } from "./route";
const { and, eq } = orm;
const { files } = schema;

/** The parser the user picked ("this is a …") is stored in files.detection under this reason. */
export const BY_USER = "user";

export const chosen = (parser: string): Candidate => ({ parser, confidence: 1, reason: BY_USER });

/** The picked parser, if the file has one and it is still registered. */
export function userParser(detection: unknown) {
  const c = Array.isArray(detection) ? (detection as Candidate[]).find((d) => d?.reason === BY_USER) : undefined;
  return c && registry.find((p) => p.id === c.parser);
}

/**
 * Lock the file row before a parse job writes. False when, since the job read the file, the user has
 * kept it as a document or picked another parser (or it is gone): the job then writes nothing.
 */
export async function stillWanted(tx: ReturnType<typeof db>, file: { id: string; householdId: string; detection: unknown }) {
  const [now] = await tx
    .select({ state: files.state, detection: files.detection })
    .from(files)
    .where(and(eq(files.id, file.id), eq(files.householdId, file.householdId)))
    .for("update");
  return !!now && now.state !== "archived" && userParser(now.detection)?.id === userParser(file.detection)?.id;
}
