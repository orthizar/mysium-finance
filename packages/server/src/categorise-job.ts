import { CATEGORIES, Classifier, counterparty, merchantKey, ruleLabel, salarySources, UNCATEGORISED, type Rule, type Sql, type TxnIn } from "@finance/core";

export const DEFAULT_THRESHOLD = 0.8;

/** Make sure the preset exists (idempotent; names may change between releases). */
export async function seedCategories(sql: Sql) {
  for (const [i, c] of CATEGORIES.entries()) {
    await sql`insert into categories (id, parent_id, name, kind, sort) values (${c.id}, ${c.parent ?? null}, ${c.name}, ${c.kind}, ${i})
              on conflict (id) do update set name = excluded.name, kind = excluded.kind, parent_id = excluded.parent_id, sort = excluded.sort`;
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
  const rows = await sql<{ id: string; amount: string; text: string; details: string[]; category_hint: string | null; category_source: string | null; category_id: string | null; month: string }[]>`
    select id, amount, text, details, category_hint, category_source, category_id, to_char(booking_date, 'YYYY-MM') as month
    from transactions where owner = ${owner}`;
  const rules = await sql<Rule[]>`select field, pattern, category_id from rules where owner = ${owner} order by length(pattern) desc`;
  const accounts = (await sql`select number from accounts where owner = ${owner}`).map((r) => String(r.number));
  const [s] = await sql`select value from settings where owner = ${owner} and key = 'own_names'`;
  const ownNames = ((s?.value as string[] | undefined) ?? (process.env.FINANCE_OWN_NAMES ?? "").split(",")).map((n) => n.trim().normalize("NFC").toUpperCase()).filter(Boolean);
  const [th] = await sql`select value from settings where owner = ${owner} and key = 'auto_threshold'`;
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
    let l = ruleLabel(t, rules, ownNames, accounts);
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

  await sql.begin(async (tx) => {
    for (const t of txns) {
      if (t.source === "user") {
        await tx`update transactions set counterparty = ${t.counterparty}, merchant = ${merchantKey(t.counterparty)} where id = ${t.id}`;
        continue;
      }
      const l = labels.get(t.id);
      await tx`update transactions set counterparty = ${t.counterparty}, merchant = ${merchantKey(t.counterparty)},
                 category_id = ${l?.category ?? UNCATEGORISED}, category_source = ${l?.source ?? null}, category_confidence = ${l?.confidence ?? null}
               where id = ${t.id}`;
    }
    await tx`insert into settings (owner, key, value) values (${owner}, 'classifier_eval', ${tx.json(evaluation)})
             on conflict (owner, key) do update set value = excluded.value`;
  });
  return { total: txns.length, labelled: labels.size, ...evaluation };
}
