// The model jobs of issue #24 (RFC 0006). Each sends one document's content and stores a suggestion
// that waits for a person: it creates no booking and sets no category.
import {
  askCategories, askStatement, BadAnswer, CATEGORY_BATCH, CATEGORY_PROMPT_VERSION, db, EXTRACT_PROMPT_VERSION, extractDocument, orm, schema, UNCATEGORISED,
  type Db, type Extracted,
} from "@finance/core";
import { NotOptedIn, type LlmHandler } from "./llm";
import { parseState } from "./receipts";
import type { Run } from "./scope";
import { blobs } from "./store";

const { and, desc, eq, isNull, ne, or, sql } = orm;
const { files, parses, suggestions, transactions } = schema;

/** A booking no layer and no person has given a category. */
export const uncategorised = () =>
  and(or(isNull(transactions.categoryId), eq(transactions.categoryId, UNCATEGORISED)), or(isNull(transactions.categorySource), ne(transactions.categorySource, "user")));

/** The booking has no suggestion of the current prompt yet. */
export const unsuggested = () => sql`not exists (select 1 from ${suggestions} where ${suggestions.transactionId} = ${transactions.id} and ${suggestions.promptVersion} = ${CATEGORY_PROMPT_VERSION})`;

/**
 * A PDF no parser handles: parsed, waiting, no parser produced a single check, and nothing booked.
 * A parser that read it and failed its checks is not this: its own reading is in review.
 */
export async function unknownLayout(d: Db, householdId: string, fileId: string): Promise<boolean> {
  const [row] = await d
    .select({ id: files.id })
    .from(files)
    .innerJoin(parses, and(eq(parses.fileId, files.id), eq(parses.householdId, householdId), eq(parses.current, true)))
    .where(
      and(
        eq(files.id, fileId),
        eq(files.householdId, householdId),
        eq(files.mime, "application/pdf"),
        ne(files.kind, "receipt"),
        sql`${files.state} in ('unrecognised', 'review')`,
        eq(parses.status, "review"),
        sql`coalesce(jsonb_array_length(${parses.checks}), 0) = 0`,
        sql`not exists (select 1 from ${transactions} where ${transactions.fileId} = ${files.id})`,
      ),
    );
  return !!row;
}

/** Waiting for the parse costs nothing; a parse that will not come ends the job. */
async function parsed(run: Run, householdId: string, fileId: string) {
  const state = await run((tx) => parseState(db(tx), householdId, fileId));
  if (state === "pending") throw new NotOptedIn("the document is not parsed yet");
  if (state === "failed") throw new BadAnswer("the document could not be parsed");
}

const fileOf = async (run: Run, fileId: string) =>
  (await run((tx) => db(tx).select({ householdId: files.householdId, sha256: files.sha256, mime: files.mime }).from(files).where(eq(files.id, fileId))))[0];

/** `enabled` is the measured switch (`categorySuggestionsOn`): off, a queued job sends nothing. */
export const suggestCategories = (enabled: boolean): LlmHandler => async (run, job, inference) => {
  const fileId = job.payload.fileId as string;
  const file = enabled ? await fileOf(run, fileId) : undefined;
  if (!file) return;
  await parsed(run, file.householdId, fileId);
  const open = await run((tx) =>
    db(tx)
      .select({ id: transactions.id, amount: transactions.amount, text: transactions.text, counterparty: transactions.counterparty, hint: transactions.categoryHint })
      .from(transactions)
      .where(and(eq(transactions.householdId, file.householdId), eq(transactions.fileId, fileId), uncategorised(), unsuggested()))
      .orderBy(desc(transactions.bookingDate), transactions.id)
      .limit(CATEGORY_BATCH),
  );
  if (!open.length) return;
  const { categories, model } = await askCategories(inference, open.map((t) => ({ amount: Number(t.amount), text: t.text, counterparty: t.counterparty ?? "", hint: t.hint })));
  await run(async (tx) => {
    const d = db(tx);
    for (const [i, category] of categories.entries()) {
      const [still] = await d.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.id, open[i]!.id), eq(transactions.householdId, file.householdId), uncategorised())).for("update");
      if (!still) continue;
      // A booking with no answer is remembered too, so it is not asked again.
      const row = { data: { category: category ?? null }, provider: inference.id, model, promptVersion: CATEGORY_PROMPT_VERSION };
      await d
        .insert(suggestions)
        .values({ ...row, householdId: file.householdId, fileId, transactionId: still.id, kind: "category" })
        .onConflictDoUpdate({ target: suggestions.transactionId, set: row });
    }
  });
};

const readAndExtract = async (file: { sha256: string; mime: string }): Promise<Extracted> => extractDocument(await blobs().get(file), file.mime);

/** `extract` is replaceable for tests only. */
export const suggestExtraction = (extract = readAndExtract): LlmHandler => async (run, job, inference) => {
  const fileId = job.payload.fileId as string;
  const file = await fileOf(run, fileId);
  if (!file) return;
  await parsed(run, file.householdId, fileId);
  const eligible = () => run((tx) => unknownLayout(db(tx), file.householdId, fileId));
  if (!(await eligible())) return;
  let ex: Extracted;
  try {
    ex = await extract(file);
  } catch (e) {
    if ((e as Error).name !== "PasswordException") throw e;
    throw new BadAnswer("encrypted PDF; not sent");
  }
  if (!ex.pdf.words.length) throw new BadAnswer(ex.note ?? "the document has no readable text");
  const { model, ...read } = await askStatement(inference, ex.pdf);
  if (!(await eligible())) return;
  const row = { data: { ...read, ocr: ex.ocr }, provider: inference.id, model, promptVersion: EXTRACT_PROMPT_VERSION };
  await run((tx) =>
    db(tx)
      .insert(suggestions)
      .values({ ...row, householdId: file.householdId, fileId, kind: "extraction" })
      .onConflictDoUpdate({ target: suggestions.fileId, targetWhere: sql`${suggestions.kind} = 'extraction'`, set: { ...row, createdAt: sql`now()` } }),
  );
};
