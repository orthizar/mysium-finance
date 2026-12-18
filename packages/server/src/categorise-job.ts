import { CATEGORIES, Classifier, counterparty, db, merchantKey, orm, ruleLabel, salarySources, schema, UNCATEGORISED, type Rule, type Sql, type TxnIn } from "@finance/core";

const { and, desc, eq, sql: q } = orm;
const { accounts, categories, rules: rulesTable, settings, transactions } = schema;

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
 * Re-categorise every booking of an owner that a person has not labelled.
 * Deterministic layers first; the classifier, trained on everything those layers
 * and the person labelled, fills the rest when it is confident enough.
 * Anything below the threshold stays uncategorised for the review inbox (and,
 * once inference is wired, the LLM).
 */
export async function categoriseOwner(sql: Sql, owner: string) {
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
      month: q<string>`to_char(${transactions.bookingDate}, 'YYYY-MM')`,
    })
    .from(transactions)
    .where(eq(transactions.owner, owner));
  const rules = (await d
    .select({ field: rulesTable.field, pattern: rulesTable.pattern, category_id: rulesTable.categoryId })
    .from(rulesTable)
    .where(eq(rulesTable.owner, owner))
    .orderBy(desc(q`length(${rulesTable.pattern})`))) as Rule[];
  const accountNumbers = (await d.select({ number: accounts.number }).from(accounts).where(eq(accounts.owner, owner))).map((r) => String(r.number));
  const setting = async (key: string) => (await d.select({ value: settings.value }).from(settings).where(and(eq(settings.owner, owner), eq(settings.key, key))))[0];
  const s = await setting("own_names");
  const ownNames = ((s?.value as string[] | undefined) ?? (process.env.FINANCE_OWN_NAMES ?? "").split(",")).map((n) => n.trim().normalize("NFC").toUpperCase()).filter(Boolean);
  const th = await setting("auto_threshold");
  const threshold = Number(th?.value ?? DEFAULT_THRESHOLD);

  const txns = rows.map((r) => {
    const t: TxnIn & { month: string; source: string | null; current: string | null } = {
      id: r.id, amount: Number(r.amount), text: r.text, details: r.details, hint: r.category_hint,
      counterparty: counterparty(r.text, r.details), month: r.month, source: r.category_source, current: r.category_id,
    };
    return t;
  });
  const salary = salarySources(txns.filter((t) => !/TWINT/i.test(t.text)));

  const labels = new Map<string, { category: string; source: string; confidence: number }>();
  const clf = new Classifier();
  const holdout: { t: TxnIn; category: string }[] = [];
  for (const [i, t] of txns.entries()) {
    if (t.source === "user" && t.current) {
      clf.train(t, t.current);
      continue;
    }
    let l = ruleLabel(t, rules, ownNames, accountNumbers);
    if (!l && t.amount > 0 && salary.has(merchantKey(t.counterparty))) l = { category: "income.salary", source: "seed", confidence: 0.9 };
    if (l) {
      labels.set(t.id, l);
      if (l.source !== "transfer") (i % 5 === 0 ? holdout.push({ t, category: l.category }) : clf.train(t, l.category));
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

  await d.transaction(async (tx) => {
    for (const t of txns) {
      if (t.source === "user") {
        await tx.update(transactions).set({ counterparty: t.counterparty, merchant: merchantKey(t.counterparty) }).where(eq(transactions.id, t.id));
        continue;
      }
      const l = labels.get(t.id);
      await tx
        .update(transactions)
        .set({ counterparty: t.counterparty, merchant: merchantKey(t.counterparty), categoryId: l?.category ?? UNCATEGORISED, categorySource: l?.source ?? null, categoryConfidence: l?.confidence ?? null })
        .where(eq(transactions.id, t.id));
    }
    await tx
      .insert(settings)
      .values({ owner, householdId: q`(select id from households where legacy_owner = ${owner})`, key: "classifier_eval", value: evaluation })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value: q`excluded.value` } });
  });
  return { total: txns.length, labelled: labels.size, ...evaluation };
}
