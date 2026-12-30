import { CATEGORIES, Classifier, counterparty, db, merchantKey, orm, ruleLabel, salarySources, schema, UNCATEGORISED, type Rule, type Runner, type Scoped, type Sql, type TxnIn } from "@finance/core";
import { householdOf, type Run } from "./scope";

const { and, desc, eq, isNull, sql: q } = orm;
const { accounts, bookingSources, categories, rules: rulesTable, settings, transactions } = schema;

export const DEFAULT_THRESHOLD = 0.8;

/** Make sure the preset exists (idempotent; names may change between releases). */
export async function seedCategories(sql: Sql) {
  const d = db(sql);
  for (const [i, c] of CATEGORIES.entries()) {
    await d
      .insert(categories)
      .values({ id: c.id, parentId: c.parent ?? null, name: c.name, kind: c.kind, sort: i })
      .onConflictDoUpdate({ target: categories.id, set: { name: q`excluded.name`, kind: q`excluded.kind`, parentId: q`excluded.parent_id`, sort: q`excluded.sort` } });
  }
}

/**
 * Re-categorise every booking of a household that a person has not labelled. The worker acts for
 * the household, not for a person, so private bookings are included: each booking's category is
 * its own, and nothing but the household's rules and the classifier's evaluation is shared.
 * Deterministic layers first; the classifier, trained on everything those layers
 * and the person labelled, fills the rest when it is confident enough.
 * Anything below the threshold stays uncategorised for the review inbox (and,
 * once inference is wired, the LLM).
 */
export async function categoriseHousehold(run: Run, householdId: string) {
  // One short read transaction; training the classifier then holds no connection; one short write transaction.
  const { rows, rules, acctRows, s, th } = await run(async (sql) => {
  const d = db(sql);
  const rows = await d
    .select({
      id: transactions.id,
      amount: transactions.amount,
      text: transactions.text,
      details: transactions.details,
      category_hint: transactions.categoryHint,
      category_source: transactions.categorySource,
      category_id: transactions.categoryId,
      private_to: transactions.privateTo,
      // RFC 0010: the phone's merchant name beats the statement text, where everybody who sees the booking may see it.
      phone_name: q<string | null>`(select s.merchant from ${bookingSources} s where s.transaction_id = ${transactions}.id and s.kind in ('wallet', 'notification') and s.merchant <> '' and (s.private_to is null or s.private_to = ${transactions}.private_to) order by s.kind = 'wallet' desc, s.notice = 'card' desc limit 1)`,
      month: q<string>`to_char(${transactions.bookingDate}, 'YYYY-MM')`,
    })
    .from(transactions)
    .where(householdOf(transactions, householdId));
  const rules = (await d
    .select({ field: rulesTable.field, pattern: rulesTable.pattern, category_id: rulesTable.categoryId })
    .from(rulesTable)
    .where(householdOf(rulesTable, householdId))
    .orderBy(desc(q`length(${rulesTable.pattern})`))) as Rule[];
  const acctRows = await d.select({ number: accounts.number, privateTo: accounts.privateTo }).from(accounts).where(householdOf(accounts, householdId));
  const setting = async (key: string) => (await d.select({ value: settings.value }).from(settings).where(and(householdOf(settings, householdId), isNull(settings.userId), eq(settings.key, key))))[0];
  return { rows, rules, acctRows, s: await setting("own_names"), th: await setting("auto_threshold") };
  });
  const accountNumbers = acctRows.map((r) => String(r.number));
  const sharedAccountNumbers = acctRows.filter((r) => r.privateTo === null).map((r) => String(r.number));
  const ownNames = ((s?.value as string[] | undefined) ?? (process.env.FINANCE_OWN_NAMES ?? "").split(",")).map((n) => n.trim().normalize("NFC").toUpperCase()).filter(Boolean);
  const threshold = Number(th?.value ?? DEFAULT_THRESHOLD);

  const txns = rows.map((r) => {
    const t: TxnIn & { month: string; source: string | null; current: string | null; shared: boolean } = {
      id: r.id, amount: Number(r.amount), text: r.text, details: r.details, hint: r.category_hint,
      counterparty: r.phone_name ?? counterparty(r.text, r.details), month: r.month, source: r.category_source, current: r.category_id, shared: r.private_to === null,
    };
    return t;
  });
  // A shared booking is labelled from shared data only (shared accounts, shared payroll); a private booking may use the whole household.
  const salaryAll = salarySources(txns.filter((t) => !/TWINT/i.test(t.text)));
  const salaryShared = salarySources(txns.filter((t) => t.shared && !/TWINT/i.test(t.text)));

  const labels = new Map<string, { category: string; source: string; confidence: number }>();
  const clf = new Classifier();
  const holdout: { t: TxnIn; category: string }[] = [];
  // The classifier is shared by the household, so only shared bookings train it and are held out to
  // evaluate it; private bookings still get labels from the rules and the classifier.
  let k = 0;
  for (const t of txns) {
    const i = t.shared ? k++ : -1;
    if (t.source === "user" && t.current) {
      if (t.shared) clf.train(t, t.current);
      continue;
    }
    const l = ruleLabel(t, rules, ownNames, t.shared ? sharedAccountNumbers : accountNumbers, t.shared ? salaryShared : salaryAll);
    if (l) {
      labels.set(t.id, l);
      if (l.source !== "transfer" && t.shared) (i % 5 === 0 ? holdout.push({ t, category: l.category }) : clf.train(t, l.category));
    }
  }

  // Measured, not assumed: accuracy on a held-out fifth of the rule labels,
  // counting only predictions the threshold would have applied.
  let applied = 0, correct = 0;
  for (const h of holdout) {
    const p = clf.predict(h.t);
    if (p && p.confidence >= threshold) {
      applied++;
      if (p.category === h.category) correct++;
    }
  }
  for (const h of holdout) clf.train(h.t, h.category);
  const evaluation = { holdout: holdout.length, applied, precision: applied ? correct / applied : null, threshold, at: new Date().toISOString() };

  for (const t of txns) {
    if (t.source === "user" || labels.has(t.id)) continue;
    const p = clf.predict(t);
    if (p && p.confidence >= threshold) labels.set(t.id, { category: p.category, source: "model", confidence: p.confidence });
  }

  await run((sql) => db(sql).transaction(async (tx) => {
    for (const t of txns) {
      if (t.source === "user") {
        await tx.update(transactions).set({ counterparty: t.counterparty, merchant: merchantKey(t.counterparty) }).where(and(eq(transactions.id, t.id), householdOf(transactions, householdId)));
        continue;
      }
      const l = labels.get(t.id);
      await tx
        .update(transactions)
        .set({ counterparty: t.counterparty, merchant: merchantKey(t.counterparty), categoryId: l?.category ?? UNCATEGORISED, categorySource: l?.source ?? null, categoryConfidence: l?.confidence ?? null })
        .where(and(eq(transactions.id, t.id), householdOf(transactions, householdId)));
    }
    await tx
      .insert(settings)
      .values({ householdId, key: "classifier_eval", value: evaluation })
      .onConflictDoUpdate({ target: [settings.householdId, settings.key], targetWhere: isNull(settings.userId), set: { value: q`excluded.value` } });
  }));
  return { total: txns.length, labelled: labels.size, ...evaluation };
}

/** What a queued categorise job carries: `householdId`, or the `owner` string an older backend queued. */
export interface CategorisePayload {
  householdId?: string;
  owner?: string;
}

/**
 * The household a categorise job is for: the job's own `household_id` column, which migrations 007,
 * 008 and 009 backfill from the payload (`owner` of an older backend, resolved through the household's
 * `legacy_owner`), else the payload's `householdId`. Neither is a failed job, never a guess. The
 * worker runs the job in this household's context, so no lookup by name happens at run time.
 */
export function householdOfJob(job: { householdId: string | null; payload: CategorisePayload }): string {
  const id = job.householdId ?? job.payload.householdId;
  if (!id) throw new Error("categorise job names no known household");
  return id;
}

/** Queue a categorise for a household unless one is already waiting: it covers every file parsed before it runs. */
export async function enqueueCategorise(sql: Runner, householdId: string) {
  await sql`insert into jobs (kind, payload, household_id) select 'categorise', ${sql.json({ householdId })}, ${householdId}::uuid
            where not exists (select 1 from jobs where kind = 'categorise' and status = 'queued' and payload->>'householdId' = ${householdId})`;
}
