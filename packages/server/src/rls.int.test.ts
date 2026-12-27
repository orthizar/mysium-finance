import { assertPoliciesApply, assertSafeRole, connect, orm, schema, withCtx, type Scoped, type Sql } from "@finance/core";
import { describe, expect, test } from "bun:test";
import { freshDb, integration, migrateBefore, urlAs, type Db } from "./int-support";
import { parseFile } from "./parse-job";
import { workerRun } from "./scope";
import { hashToken } from "./routes/tokens";

// RFC 0001 stage 3: row-level security is the second wall. Everything here runs as finance_app and
// writes its queries WITHOUT the application's scope.ts conditions: what a forgotten filter would do.
// Synthetic data only.

type Kind = "private" | "household" | "personal" | "categories" | "worker";
/** Every data table and how its policy reads (docs/architecture.md, Row-level security). */
const TABLES: Record<string, Kind> = {
  files: "private", accounts: "private", statements: "private", transactions: "private", trades: "private", holdings: "private", fees: "private",
  rules: "household", budgets: "household", goals: "household", reimbursements: "household", parses: "household",
  prices: "household", price_status: "household",
  settings: "personal", ingest_tokens: "personal", categories: "categories",
  receipts: "private",
  suggestions: "household",
  reparse_carry: "worker", // no member reads or writes it
  booking_sources: "private",
  event_cards: "personal",
  fx_rates: "private",
};
const NAMES = Object.keys(TABLES);

type Ctx = { householdId: string; userId: string; worker?: false } | { householdId: string; userId?: undefined; worker: true };
interface Household {
  h: string;
  users: string[];
  ids: { file: string; account: string; expense: string; incomeUsed: string; incomeFree: string; cat1: string; cat2: string };
}

/** One household with its members: every table holds shared rows and, where the table can, rows private to the first member. */
async function seedHousehold(sql: Sql, key: string, members: string[], presets: string[]): Promise<Household> {
  const [{ id: h }] = (await sql`insert into households (name, legacy_owner) values (${key}, ${key}) returning id`) as unknown as [{ id: string }];
  const users: string[] = [];
  for (const m of members) {
    const [u] = await sql`insert into users (username) values (${`${key}-${m}`}) returning id`;
    users.push(u!.id as string);
    await sql`insert into memberships (household_id, user_id, role) values (${h}, ${u!.id}, ${users.length === 1 ? "admin" : "member"})`;
  }
  const U = users[0]!;
  const file = async (n: string, p: string | null) => (await sql`insert into files (household_id, private_to, uploaded_by, sha256, name, mime, size, kind) values (${h}, ${p}, ${U}, ${key + n}, ${n + ".pdf"}, 'application/pdf', 1, 'statement') returning id`)[0]!.id as string;
  const f1 = await file("f1", null);
  const f2 = await file("f2", U);
  const acct = async (n: string, p: string | null) => (await sql`insert into accounts (household_id, private_to, kind, number) values (${h}, ${p}, 'account', ${key + n}) returning id`)[0]!.id as string;
  const a1 = await acct("a1", null);
  const a2 = await acct("a2", U);
  await sql`insert into parses (household_id, file_id, parser, parser_version, status) values (${h}, ${f1}, 'p', 'v', 'ok')`;
  await sql`insert into statements (household_id, private_to, account_id, file_id, opening, closing, reconciled) values (${h}, ${null}, ${a1}, ${f1}, 0, 100, true)`;
  await sql`insert into statements (household_id, private_to, account_id, file_id, opening, closing, reconciled) values (${h}, ${U}, ${a2}, ${f2}, 0, 100, true)`;
  const txn = async (n: string, amount: number, p: string | null, a: string, f: string) =>
    (await sql`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, text, dedupe_key) values (${h}, ${p}, ${a}, ${f}, '2025-01-01', ${amount}, 'Pizzeria Roma', ${key + n}) returning id`)[0]!.id as string;
  const expense = await txn("t1", -100, null, a1, f1);
  const incomeUsed = await txn("t2", 100, null, a1, f1);
  const incomeFree = await txn("t3", 100, null, a1, f1);
  await txn("t4", -50, U, a2, f2);
  await sql`insert into reimbursements (household_id, expense_id, income_id) values (${h}, ${expense}, ${incomeUsed})`;
  for (const [n, p, f] of [["1", null, f1], ["2", U, f2]] as const) {
    await sql`insert into trades (household_id, private_to, file_id, kind, trade_date, gross, total, dedupe_key) values (${h}, ${p}, ${f}, 'buy', '2025-01-03', 1, 1, ${key + "tr" + n})`;
    await sql`insert into holdings (household_id, private_to, file_id, as_of, isin, name, currency, units, price, value) values (${h}, ${p}, ${f}, '2025-01-31', ${"CH00000000" + n}, 'Muster Fonds', 'CHF', 1, 1, 1)`;
    await sql`insert into fees (household_id, private_to, file_id, kind, fee_date, amount, dedupe_key) values (${h}, ${p}, ${f}, 'custody', '2025-01-31', 5, ${key + "fee" + n})`;
  }
  // Not on f1: an insert below needs a file without a receipt.
  for (const [p, f] of [[null, await file("f3", null)], [U, f2]] as const) await sql`insert into receipts (household_id, private_to, file_id, total, provider, model, prompt_version) values (${h}, ${p}, ${f}, 100, 'p', 'm', 'v')`;
  await sql`insert into suggestions (household_id, file_id, kind, data, provider, model, prompt_version) values (${h}, ${await file("f4", null)}, 'extraction', '{}'::jsonb, 'p', 'm', 'v')`;
  await sql`insert into rules (household_id, field, pattern, category_id) values (${h}, 'merchant', ${key + "roma"}, ${presets[0]})`;
  await sql`insert into budgets (household_id, category_id, monthly_limit) values (${h}, ${presets[0]}, 500)`;
  await sql`insert into goals (household_id, name, target) values (${h}, 'Ferien', 1000)`;
  await sql`insert into reparse_carry (household_id, file_id, data) values (${h}, ${f1}, '{}'::jsonb)`;
  // The bookings above brought their statement sources (a trigger); this member also assigned a card.
  await sql`insert into event_cards (household_id, user_id, source, card, account_id) values (${h}, ${U}, 'wallet', 'Muster Card', ${a1})`;
  await sql`insert into settings (household_id, user_id, key, value) values (${h}, ${null}, 'own_names', '[]'::jsonb)`;
  await sql`insert into settings (household_id, user_id, key, value) values (${h}, ${U}, 'theme', '"dark"'::jsonb)`;
  await sql`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${h}, ${U}, 'iPhone', ${hashToken("tok-" + key)})`;
  await sql`insert into categories (id, household_id, name, kind) values (${key + "-cat"}, ${h}, 'Eigene', 'expense')`;
  await sql`insert into prices (household_id, instrument, as_of, price, source) values (${h}, 'crypto:BTC', '2025-01-31', 1, 'manual')`;
  await sql`insert into price_status (household_id, instrument) values (${h}, 'crypto:BTC')`;
  for (const p of [null, U]) await sql`insert into fx_rates (household_id, private_to, currency, as_of, rate) values (${h}, ${p}, 'EUR', '2025-01-31', 0.9)`;
  return { h, users, ids: { file: f1, account: a1, expense, incomeUsed, incomeFree, cat1: presets[0]!, cat2: presets[1]! } };
}

/** An insert into `t` for household `h`, private to `p` (the user_id of the personal tables), with unique keys. */
function insertInto(q: Scoped, t: string, h: string, p: string | null, ids: Household["ids"]) {
  const k = crypto.randomUUID().replaceAll("-", "").slice(0, 24);
  switch (t) {
    case "files": return q`insert into files (household_id, private_to, uploaded_by, sha256, name, mime, size, kind) values (${h}, ${p}, ${p}, ${k}, 'a.pdf', 'application/pdf', 1, 'statement')`;
    case "accounts": return q`insert into accounts (household_id, private_to, kind, number) values (${h}, ${p}, 'account', ${k})`;
    case "statements": return q`insert into statements (household_id, private_to, account_id, file_id, opening, closing, reconciled) values (${h}, ${p}, ${ids.account}, ${ids.file}, 0, 1, true)`;
    case "transactions": return q`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, text, dedupe_key) values (${h}, ${p}, ${ids.account}, ${ids.file}, '2025-02-01', 1, 'x', ${k})`;
    case "trades": return q`insert into trades (household_id, private_to, file_id, kind, trade_date, gross, total, dedupe_key) values (${h}, ${p}, ${ids.file}, 'buy', '2025-01-03', 1, 1, ${k})`;
    case "holdings": return q`insert into holdings (household_id, private_to, file_id, as_of, isin, name, currency, units, price, value) values (${h}, ${p}, ${ids.file}, '2025-02-28', ${"CH" + k.slice(0, 10)}, 'x', 'CHF', 1, 1, 1)`;
    case "fees": return q`insert into fees (household_id, private_to, file_id, kind, fee_date, amount, dedupe_key) values (${h}, ${p}, ${ids.file}, 'custody', '2025-02-28', 1, ${k})`;
    case "rules": return q`insert into rules (household_id, field, pattern, category_id) values (${h}, 'merchant', ${k}, ${ids.cat1})`;
    case "budgets": return q`insert into budgets (household_id, category_id, monthly_limit) values (${h}, ${ids.cat2}, 1)`;
    case "receipts": return q`insert into receipts (household_id, private_to, file_id, total, provider, model, prompt_version) values (${h}, ${p}, ${ids.file}, 1, 'p', 'm', 'v')`;
    case "suggestions": return q`insert into suggestions (household_id, file_id, kind, data, provider, model, prompt_version) values (${h}, ${ids.file}, 'extraction', '{}'::jsonb, 'p', 'm', 'v')`;
    case "booking_sources": return q`insert into booking_sources (household_id, private_to, kind, amount, date) values (${h}, ${p}, 'wallet', -1, '2025-01-01')`;
    case "fx_rates": return q`insert into fx_rates (household_id, private_to, currency, as_of, rate) values (${h}, ${p}, 'EUR', date '2000-01-01' + (random() * 100000)::int, 0.9)`;
    case "event_cards": return q`insert into event_cards (household_id, user_id, source, card, account_id) values (${h}, ${p}, 'wallet', ${k}, ${ids.account})`;
    case "reparse_carry": return q`insert into reparse_carry (household_id, file_id, data) values (${h}, ${ids.file}, '{}'::jsonb)`;
    case "goals": return q`insert into goals (household_id, name, target) values (${h}, 'x', 1)`;
    case "reimbursements": return q`insert into reimbursements (household_id, expense_id, income_id) values (${h}, ${ids.expense}, ${ids.incomeFree})`;
    case "parses": return q`insert into parses (household_id, file_id, parser, parser_version, status) values (${h}, ${ids.file}, 'p', 'v', 'ok')`;
    case "settings": return q`insert into settings (household_id, user_id, key, value) values (${h}, ${p}, ${k}, '1'::jsonb)`;
    case "ingest_tokens": return q`insert into ingest_tokens (household_id, user_id, name, token_hash) values (${h}, ${p}, 'x', ${k})`;
    case "prices": return q`insert into prices (household_id, instrument, as_of, price, source) values (${h}, ${k}, '2025-01-01', 1, 'manual')`;
    case "price_status": return q`insert into price_status (household_id, instrument) values (${h}, ${k})`;
    case "categories": return q`insert into categories (id, household_id, name, kind) values (${k}, ${h}, 'x', 'expense')`;
  }
  throw new Error(`no insert for ${t}`);
}

/** The household management functions of migration 010 (security definer, callable by finance_app only). */
export const HOUSEHOLD_FUNCTIONS = ["list_household_members", "add_household_member", "remove_household_member", "set_household_member_role", "files_private_to_only"];
/** The inference opt-in functions of migration 020. */
const INFERENCE_FUNCTIONS = ["set_household_llm", "set_member_llm", "llm_file_allowed"];

/** The functions of migration 013 the app may call (security definer, not PUBLIC). */
const DELETION_FUNCTIONS = ["file_has_foreign_private_rows", "blob_referenced", "blob_hashes", "files_supporting"];

/** The tables schema.ts declares with a household_id column (a table added without a policy fails the coverage test). */
const declaredWithHousehold = () =>
  Object.values(schema)
    .filter((v) => typeof v === "object" && v !== null && "householdId" in v)
    .map((v) => orm.getTableName(v as never) as string);

class Undo extends Error {}
/** Run `fn` in a context and roll everything back; resolves to its result or the Postgres error code it raised. */
async function attempt<T>(app: Sql, ctx: Ctx, fn: (tx: Scoped) => Promise<T>): Promise<{ ok: T } | { code: string }> {
  let out: { ok: T } | undefined;
  try {
    await withCtx(app, ctx, async (tx) => {
      out = { ok: await fn(tx) };
      throw new Undo();
    });
  } catch (e) {
    if (!(e instanceof Undo)) return { code: (e as { code?: string }).code ?? String(e) };
  }
  return out!;
}
/** Run `fn` in a transaction WITHOUT withCtx, with the settings given as raw set_config calls (what a broken caller might do). */
async function rawCtx<T>(app: Sql, settings: Record<string, string>, fn: (tx: Scoped) => Promise<T>): Promise<T> {
  return app.begin(async (tx) => {
    for (const [k, v] of Object.entries(settings)) await tx`select set_config(${k}, ${v}, true)`;
    return fn(tx as unknown as Scoped);
  }) as Promise<T>;
}

/** The rows the superuser says a context may see in `t`, from the rule in the RFC (not from the policy text). */
async function expectedCount(sql: Sql, t: string, c: Ctx | undefined): Promise<number> {
  if (!c) return 0;
  const kind = TABLES[t]!;
  if (kind === "worker" && !c.worker) return 0;
  const from = sql(t);
  const q = c.worker
    ? sql`select count(*)::int n from ${from} where household_id = ${c.householdId}${kind === "categories" ? sql` or household_id is null` : sql``}`
    : kind === "private"
      ? sql`select count(*)::int n from ${from} where household_id = ${c.householdId} and (private_to is null or private_to = ${c.userId!})`
      : kind === "personal"
        ? sql`select count(*)::int n from ${from} where household_id = ${c.householdId} and (user_id is null or user_id = ${c.userId!})`
        : kind === "categories"
          ? sql`select count(*)::int n from ${from} where household_id = ${c.householdId} or household_id is null`
          : sql`select count(*)::int n from ${from} where household_id = ${c.householdId}`;
  return (await q)[0]!.n as number;
}

/**
 * Everything the second wall must hold, as a list of violations (empty = holds). Used by the tests
 * below and, on databases with a policy deliberately broken, to prove the tests can fail.
 */
async function violations(db: Db, A: Household, B: Household): Promise<string[]> {
  const { sql, app } = db;
  const out: string[] = [];
  const [ann, ben] = A.users as [string, string];
  const cleo = B.users[0]!;
  const ctxs: [string, Ctx | undefined][] = [
    ["unset", undefined],
    ["B/cleo", { householdId: B.h, userId: cleo }],
    ["A/ann", { householdId: A.h, userId: ann }],
    ["A/ben", { householdId: A.h, userId: ben }],
    ["worker A", { householdId: A.h, worker: true }],
    ["worker B", { householdId: B.h, worker: true }],
  ];
  for (const t of NAMES) {
    // Reads, with no application filter at all.
    for (const [label, c] of ctxs) {
      const got = c ? await attempt(app, c, async (tx) => (await tx`select count(*)::int n from ${tx(t)}`)[0]!.n as number) : { ok: (await app`select count(*)::int n from ${app(t)}`)[0]!.n as number };
      const want = await expectedCount(sql, t, c);
      if ("code" in got || got.ok !== want) out.push(`${t} read as ${label}: got ${JSON.stringify(got)}, want ${want}`);
    }
    // Writes on the other household's rows (B's context against A's rows, and the reverse), the filter removed.
    for (const [label, c, foreign, own] of [["B/cleo", { householdId: B.h, userId: cleo } as Ctx, A, B], ["worker B", { householdId: B.h, worker: true } as Ctx, A, B]] as const) {
      const ins = await attempt(app, c, (tx) => insertInto(tx, t, foreign.h, c.userId ?? null, own.ids));
      if (!("code" in ins) || ins.code !== "42501") out.push(`${t} insert into the other household as ${label}: ${JSON.stringify(ins)}`);
      const upd = await attempt(app, c, async (tx) => (await tx`update ${tx(t)} set household_id = household_id where household_id = ${foreign.h}`).count);
      if (!("ok" in upd) || upd.ok !== 0) out.push(`${t} update of the other household as ${label}: ${JSON.stringify(upd)}`);
      const del = await attempt(app, c, async (tx) => (await tx`delete from ${tx(t)} where household_id = ${foreign.h}`).count);
      if (!("ok" in del) || del.ok !== 0) out.push(`${t} delete of the other household as ${label}: ${JSON.stringify(del)}`);
      // Moving an own row to the other household is refused too.
      const mv = await attempt(app, c, async (tx) => (await tx`update ${tx(t)} set household_id = ${foreign.h} where household_id = ${own.h}`).count).catch(() => ({ code: "x" }));
      if ("ok" in mv && mv.ok !== 0) out.push(`${t} move into the other household as ${label}: ${JSON.stringify(mv)}`);
    }
    // No context: no insert.
    const ins0 = await app.begin(async (tx) => insertInto(tx as unknown as Scoped, t, A.h, null, A.ids)).then(() => "inserted", (e: { code?: string }) => e.code);
    if (ins0 !== "42501") out.push(`${t} insert with no context: ${ins0}`);
    // Positive control: the own household can write shared rows (the policies are not simply denying everything), except the read-only parts.
    const own = await attempt(app, { householdId: A.h, userId: ann }, (tx) => insertInto(tx, t, A.h, TABLES[t] === "personal" ? ann : null, A.ids));
    if (TABLES[t] === "worker") {
      if (!("code" in own) || own.code !== "42501") out.push(`${t} insert as a member: ${JSON.stringify(own)}`);
      const worker = await attempt(app, { householdId: A.h, worker: true }, (tx) => insertInto(tx, t, A.h, null, A.ids));
      if ("code" in worker) out.push(`${t} insert as the worker: ${worker.code}`);
    } else if ("code" in own) out.push(`${t} insert into the own household as A/ann: ${own.code}`);
    // Private rows: the other member can neither read, change, delete nor create a row private to ann.
    if (TABLES[t] === "private" || TABLES[t] === "personal") {
      const col = TABLES[t] === "private" ? "private_to" : "user_id";
      const seen = await attempt(app, { householdId: A.h, userId: ben }, async (tx) => (await tx`select count(*)::int n from ${tx(t)} where ${tx(col)} = ${ann}`)[0]!.n as number);
      if (!("ok" in seen) || seen.ok !== 0) out.push(`${t}: ben sees ann's private rows: ${JSON.stringify(seen)}`);
      const upd = await attempt(app, { householdId: A.h, userId: ben }, async (tx) => (await tx`update ${tx(t)} set household_id = household_id where ${tx(col)} = ${ann}`).count);
      if (!("ok" in upd) || upd.ok !== 0) out.push(`${t}: ben changes ann's private rows: ${JSON.stringify(upd)}`);
      const del = await attempt(app, { householdId: A.h, userId: ben }, async (tx) => (await tx`delete from ${tx(t)} where ${tx(col)} = ${ann}`).count);
      if (!("ok" in del) || del.ok !== 0) out.push(`${t}: ben deletes ann's private rows: ${JSON.stringify(del)}`);
      const forged = await attempt(app, { householdId: A.h, userId: ben }, (tx) => insertInto(tx, t, A.h, ann, A.ids));
      if (!("code" in forged) || forged.code !== "42501") out.push(`${t}: ben creates a row private to ann: ${JSON.stringify(forged)}`);
      // The household's members share the shared rows: ann sees her private ones too.
      const annSees = await attempt(app, { householdId: A.h, userId: ann }, async (tx) => (await tx`select count(*)::int n from ${tx(t)} where ${tx(col)} = ${ann}`)[0]!.n as number);
      if (!("ok" in annSees) || annSees.ok === 0) out.push(`${t}: ann does not see her own private rows: ${JSON.stringify(annSees)}`);
    }
  }
  // The category preset is read-only to the app.
  const preset = { householdId: A.h, userId: ann } as Ctx;
  const ci = await attempt(app, preset, (tx) => tx`insert into categories (id, household_id, name, kind) values ('mine-null', null, 'x', 'expense')`);
  if (!("code" in ci) || ci.code !== "42501") out.push(`categories: the app inserts a preset row: ${JSON.stringify(ci)}`);
  const cu = await attempt(app, preset, async (tx) => (await tx`update categories set name = 'hacked' where household_id is null`).count);
  if (!("ok" in cu) || cu.ok !== 0) out.push(`categories: the app updates the preset: ${JSON.stringify(cu)}`);
  const cd = await attempt(app, preset, async (tx) => (await tx`delete from categories where household_id is null`).count);
  if (!("ok" in cd) || cd.ok !== 0) out.push(`categories: the app deletes the preset: ${JSON.stringify(cd)}`);
  // The worker flag does not widen a member's context: with a user set, the worker policy (user must be null) does not apply.
  const mixed = await rawCtx(app, { "app.household_id": A.h, "app.user_id": ben, "app.worker": "on" }, async (tx) => (await tx`select count(*)::int n from files where private_to is not null`)[0]!.n as number);
  if (mixed !== 0) out.push(`worker flag with a user set sees private rows: ${mixed}`);
  // The worker flag with no household sees nothing.
  const noHousehold = await rawCtx(app, { "app.worker": "on" }, async (tx) => (await tx`select (select count(*)::int from files) + (select count(*)::int from transactions) as n`)[0]!.n as number);
  if (noHousehold !== 0) out.push(`worker flag with no household sees rows: ${noHousehold}`);
  // The worker policy REQUIRES app.worker = 'on': a household with no user and no worker flag is not the worker, so it sees that
  // household's shared rows only, never a private one.
  for (const t of NAMES) {
    const kind = TABLES[t]!;
    const want = kind === "worker" ? 0 : (
      await (kind === "private"
        ? sql`select count(*)::int n from ${sql(t)} where household_id = ${A.h} and private_to is null`
        : kind === "personal"
          ? sql`select count(*)::int n from ${sql(t)} where household_id = ${A.h} and user_id is null`
          : kind === "categories"
            ? sql`select count(*)::int n from ${sql(t)} where household_id = ${A.h} or household_id is null`
            : sql`select count(*)::int n from ${sql(t)} where household_id = ${A.h}`)
    )[0]!.n as number;
    const got = await rawCtx(app, { "app.household_id": A.h }, async (tx) => (await tx`select count(*)::int n from ${tx(t)}`)[0]!.n as number);
    if (got !== want) out.push(`${t} household-only context (no user, no worker flag): got ${got}, want ${want}`);
    if (kind === "private" || kind === "personal") {
      const col = kind === "private" ? "private_to" : "user_id";
      const priv = await rawCtx(app, { "app.household_id": A.h }, async (tx) => (await tx`select count(*)::int n from ${tx(t)} where ${tx(col)} is not null`)[0]!.n as number);
      if (priv !== 0) out.push(`${t} household-only context sees ${priv} private rows`);
    }
  }
  // Execute privileges: the helpers behind sign-in are not callable by finance_app or PUBLIC; only the two entry points are.
  const fns = await sql`
    select p.proname, has_function_privilege('finance_app', p.oid, 'execute') app, has_function_privilege('public', p.oid, 'execute') pub
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`;
  const callable = new Set(["resolve_identity", "find_ingest_token", "find_event_token", "app_household", "app_user", "forget_held", "price_households_due", "fx_needs", "fx_rate_on", ...HOUSEHOLD_FUNCTIONS, ...DELETION_FUNCTIONS, ...INFERENCE_FUNCTIONS]);
  for (const f of fns) if ((f.app || f.pub) && !callable.has(f.proname as string)) out.push(`function ${f.proname} is executable by ${f.pub ? "PUBLIC" : "finance_app"}`);
  for (const n of callable) if (!fns.some((f) => f.proname === n && f.app)) out.push(`function ${n} is not executable by finance_app`);
  for (const n of ["resolve_identity", "find_ingest_token", "find_event_token", "forget_held", "price_households_due", "fx_needs", ...HOUSEHOLD_FUNCTIONS, ...DELETION_FUNCTIONS, ...INFERENCE_FUNCTIONS]) if (fns.some((f) => f.proname === n && f.pub)) out.push(`function ${n} is executable by PUBLIC`);
  return out;
}

integration("row-level security (finance_app, no application filters)", (db) => {
  let A: Household;
  let B: Household;
  test("seed two households", async () => {
    const presets = (await db().sql`select id from categories where household_id is null order by id limit 3`).map((r) => r.id as string);
    A = await seedHousehold(db().sql, "ha", ["ann", "ben"], presets);
    B = await seedHousehold(db().sql, "hb", ["cleo"], presets);
    for (const t of NAMES) expect((await db().sql`select count(*)::int n from ${db().sql(t)}`)[0]!.n).toBeGreaterThan(0);
  });

  test("a) an unset context reads zero rows from every data table and cannot insert", async () => {
    for (const t of NAMES) {
      expect((await db().app`select count(*)::int n from ${db().app(t)}`)[0]!.n).toBe(0);
      const e = await db().app.begin(async (tx) => insertInto(tx as unknown as Scoped, t, A.h, null, A.ids)).then(() => "inserted", (e: { code?: string }) => e.code);
      expect(e).toBe("42501");
    }
    // An empty or malformed household setting is no context either.
    expect(await rawCtx(db().app, { "app.household_id": "", "app.user_id": "" }, async (tx) => (await tx`select count(*)::int n from files`)[0]!.n)).toBe(0);
  });

  test("b-d) the second household, the second member and the worker, with the application filter removed", async () => {
    expect(await violations(db(), A, B)).toEqual([]);
  });

  test("the test would fail when a policy is dropped (mutation check on throwaway copies)", { timeout: 180_000 }, async () => {
    const mutations: [string, (sql: Sql) => Promise<unknown>, RegExp][] = [
      ["no household policy on transactions", (s) => s`drop policy household on transactions`, /^transactions /],
      ["household policy without the private half on files", (s) => s`alter policy household on files using (household_id = app_household()) with check (household_id = app_household())`, /^files/],
      ["worker policy without the household condition on accounts", (s) => s`alter policy worker on accounts using (app_user() is null and current_setting('app.worker', true) = 'on') with check (app_user() is null and current_setting('app.worker', true) = 'on')`, /^accounts/],
      ["the worker policy without the app.worker check on files", (s) => s`alter policy worker on files using (household_id = app_household() and app_user() is null) with check (household_id = app_household() and app_user() is null)`, /^files household-only/],
      ["a sign-in helper executable by PUBLIC", (s) => s`grant execute on function finance_new_household(uuid, text) to public`, /^function finance_new_household is executable by PUBLIC/],
      ["RLS disabled on goals", (s) => s`alter table goals disable row level security`, /^goals/],
      ["a policy for everybody on ingest_tokens", (s) => s`create policy leak on ingest_tokens for all to finance_app using (true) with check (true)`, /^ingest_tokens/],
      ["the preset writable", (s) => s`create policy leak on categories for all to finance_app using (household_id is null) with check (household_id is null)`, /^categories/],
    ];
    for (const [name, mutate, expected] of mutations) {
      const copy = await freshDb();
      try {
        const presets = (await copy.sql`select id from categories where household_id is null order by id limit 3`).map((r) => r.id as string);
        const a = await seedHousehold(copy.sql, "ha", ["ann", "ben"], presets);
        const b = await seedHousehold(copy.sql, "hb", ["cleo"], presets);
        expect(await violations(copy, a, b)).toEqual([]); // the healthy copy passes
        await mutate(copy.owner);
        const v = await violations(copy, a, b);
        expect({ name, caught: v.some((x) => expected.test(x)) }).toEqual({ name, caught: true });
      } finally {
        await copy.drop();
      }
    }
  });

  test("e) a pooled connection never carries a household into the next request", async () => {
    const one = connect(db().appUrl, undefined, 1);
    try {
      const seenAs = async (ctx: Ctx | undefined) => {
        const q = async (tx: Sql | Scoped) => ({ files: (await tx`select count(*)::int n from files`)[0]!.n as number, h: ((await tx`select current_setting('app.household_id', true) as v`)[0]!.v ?? "") as string });
        return ctx ? withCtx(one, ctx, q) : q(one);
      };
      const ctxA: Ctx = { householdId: A.h, userId: A.users[0]! };
      const ctxB: Ctx = { householdId: B.h, userId: B.users[0]! };
      const want = { A: await expectedCount(db().sql, "files", ctxA), B: await expectedCount(db().sql, "files", ctxB) };
      const calls: Promise<unknown>[] = [];
      for (let i = 0; i < 60; i++) {
        const which = i % 3;
        calls.push(
          seenAs(which === 0 ? ctxA : which === 1 ? ctxB : undefined).then((r) => {
            if (which === 0) expect(r).toEqual({ files: want.A, h: A.h });
            else if (which === 1) expect(r).toEqual({ files: want.B, h: B.h });
            else expect(r).toEqual({ files: 0, h: "" }); // the pool's single connection came back clean
          }),
        );
      }
      await Promise.all(calls);
      // A transaction that fails leaves nothing behind either.
      await expect(withCtx(one, ctxA, async (tx) => { await tx`select 1/0`; })).rejects.toThrow();
      expect(await seenAs(undefined)).toEqual({ files: 0, h: "" });
    } finally {
      await one.end({ timeout: 5 });
    }
  });

  test("a long extraction holds no connection: with a pool of one, a request completes while a parse is still extracting", { timeout: 30_000 }, async () => {
    const one = connect(db().appUrl, undefined, 1);
    try {
      const state = { extracting: false };
      const slow = async () => {
        state.extracting = true;
        await Bun.sleep(2000); // OCR can take minutes; nothing may be held meanwhile
        state.extracting = false;
        return { pdf: { pages: [{ width: 1, height: 1 }], words: [{ page: 1, text: "x", x0: 0, y0: 0, x1: 1, y1: 1 }] }, ocr: false } as never;
      };
      const [{ id: fileId }] = (await db().sql`insert into files (household_id, sha256, name, mime, size, kind) values (${A.h}, 'slowfile', 'slow.pdf', 'application/pdf', 1, 'statement') returning id`) as unknown as [{ id: string }];
      const parse = parseFile(workerRun(one, A.h), fileId, slow, (() => undefined) as never);
      while (!state.extracting) await Bun.sleep(20);
      const t0 = performance.now();
      const seen = await withCtx(one, { householdId: B.h, userId: B.users[0]! }, async (tx) => (await tx`select count(*)::int n from files`)[0]!.n as number);
      const want = await expectedCount(db().sql, "files", { householdId: B.h, userId: B.users[0]! });
      expect({ whileExtracting: state.extracting, fast: performance.now() - t0 < 1000, seen }).toEqual({ whileExtracting: true, fast: true, seen: want });
      await parse;
      // The write happened in its own transaction afterwards (a review parse: no parser for the stub document).
      expect((await db().sql`select status from parses where file_id = ${fileId} and current`)[0]!.status).toBe("review");
    } finally {
      await one.end({ timeout: 5 });
    }
  });

  test("withCtx takes a uuid only, and the worker takes no person", async () => {
    await expect(withCtx(db().app, { householdId: "x'; drop table files; --", userId: A.users[0]! }, async () => 1)).rejects.toThrow("not a uuid");
    await expect(withCtx(db().app, { householdId: A.h, userId: "nope" }, async () => 1)).rejects.toThrow("not a uuid");
    await expect(withCtx(db().app, { householdId: A.h, userId: A.users[0], worker: true } as never, async () => 1)).rejects.toThrow("not a person");
    // Dollar quotes, quotes and semicolons in an identity never reach SQL text: the context is parameters only.
    expect((await db().sql`select count(*)::int n from files`)[0]!.n).toBeGreaterThan(0);
  });

  test("f) the startup guard refuses a superuser and a BYPASSRLS role and accepts finance_app", async () => {
    await expect(assertSafeRole(db().sql)).rejects.toThrow(/superuser or has BYPASSRLS/);
    await db().sql`drop role if exists rls_bypass_probe`;
    await db().sql`create role rls_bypass_probe login bypassrls password 'probe-only'`;
    const probe = connect(urlAs(db().url, "finance_app").replace(/\/\/[^@]*@/, "//rls_bypass_probe:probe-only@"));
    try {
      await expect(assertSafeRole(probe)).rejects.toThrow(/refusing to start: database role "rls_bypass_probe"/);
      await expect(assertPoliciesApply(probe)).rejects.toThrow(/no row-level security policy applies/);
    } finally {
      await probe.end({ timeout: 5 });
      await db().sql`drop role rls_bypass_probe`;
    }
    await expect(assertSafeRole(db().app)).resolves.toBeUndefined();
    await expect(assertPoliciesApply(db().app)).resolves.toBeUndefined();
    // finance_owner is no bypass role either (FORCE binds it), but no policy of the app reaches it.
    await expect(assertSafeRole(db().owner)).resolves.toBeUndefined();
    await expect(assertPoliciesApply(db().owner)).rejects.toThrow(/no row-level security policy applies/);
  });

  test("f) the backend and worker start-up (openDatabase) refuse a superuser, an unmigrated database and a role no policy reaches, and start on finance_app", async () => {
    const { openDatabase } = await import("./database");
    const keep = process.env.DATABASE_URL;
    const as = (url: string) => (process.env.DATABASE_URL = url);
    try {
      as(db().url); // the superuser
      await expect(openDatabase()).rejects.toThrow(/superuser or has BYPASSRLS/);
      as(db().ownerUrl); // not a bypass role, but no policy of the app applies to it
      await expect(openDatabase()).rejects.toThrow(/no row-level security policy applies/);
      as(db().appUrl);
      const sql = await openDatabase();
      await expect(assertSafeRole(sql)).resolves.toBeUndefined();
      await sql.end({ timeout: 5 });
      // A migration this build ships is missing from the ledger: one line, naming it and the fix.
      await db().sql`delete from schema_migrations where name = '009_households_rls.sql'`;
      try {
        await expect(openDatabase()).rejects.toThrow(/refusing to start: the database is not fully migrated \(missing 009_households_rls\.sql\)\. Run the migrate service first/);
      } finally {
        await db().sql`insert into schema_migrations (name) values ('009_households_rls.sql')`;
      }
      // The database a 0.3 install has (nothing of 009: finance_app cannot even read the ledger).
      const old = await freshDb({ migrate: false });
      try {
        await migrateBefore(old.sql, "009");
        as(old.appUrl);
        await expect(openDatabase()).rejects.toThrow(/refusing to start: cannot read schema_migrations/);
      } finally {
        await old.drop();
      }
    } finally {
      keep === undefined ? delete process.env.DATABASE_URL : (process.env.DATABASE_URL = keep);
    }
  });

  test("g) finance_app cannot change the schema, read what it has no grant on, or see identities it should not", async () => {
    const app = db().app;
    const code = async (p: PromiseLike<unknown>) => ((await Promise.resolve(p).then(() => "ok", (e: { code?: string }) => e.code)) as string);
    expect(await code(app`create table leak (x int)`)).toBe("42501");
    expect(await code(app`alter table files add column leak int`)).toBe("42501");
    expect(await code(app`drop table files`)).toBe("42501");
    expect(await code(app`alter table files disable row level security`)).toBe("42501");
    expect(await code(app`drop policy household on files`)).toBe("42501");
    expect(await code(app`truncate files`)).toBe("42501");
    expect(await code(app`create function leak() returns int language sql as 'select 1'`)).toBe("42501");
    expect(await code(app`set role finance_owner`)).toBe("42501");
    // Temporary tables, objects in the schema, large objects and privileged role attributes are all out of reach.
    expect(await code(app`create temp table leak (x int)`)).toBe("42501");
    expect(await code(app`create schema leak`)).toBe("42501");
    expect(await code(app`select lo_creat(-1)`)).toBe("42501");
    expect(await code(app`alter role finance_app superuser`)).toBe("42501");
    expect(await code(app`alter role finance_app bypassrls`)).toBe("42501");
    expect(await code(app`alter role finance_app createrole`)).toBe("42501");
    expect(await code(app`create role leak`)).toBe("42501");
    expect(await code(app`create extension pgcrypto`)).toBe("42501");
    const [priv] = await app`select has_database_privilege(current_user, current_database(), 'temporary') temp, has_database_privilege(current_user, current_database(), 'create') db_create, has_schema_privilege(current_user, 'public', 'create') schema_create`;
    expect({ ...priv }).toEqual({ temp: false, db_create: false, schema_create: false });
    // It CAN override its own session defaults (statement_timeout and friends): those are an operational safety net, not a boundary.
    expect(await code(app`alter role finance_app set statement_timeout = '120s'`)).toBe("ok");
    expect(await code(app`select count(*) from schema_migrations`)).toBe("ok"); // read-only: the startup check
    expect(await code(app`insert into schema_migrations (name) values ('x')`)).toBe("42501");
    expect(await code(app`delete from schema_migrations`)).toBe("42501");
    expect(await code(app`insert into users (username) values ('x')`)).toBe("42501");
    expect(await code(app`update memberships set role = 'admin'`)).toBe("42501");
    expect(await code(app`delete from households`)).toBe("42501");
    expect(await code(app`select finance_new_household(gen_random_uuid(), 'x')`)).toBe("42501"); // internal helper: not granted
    expect(await code(app`select * from finance_household_of(gen_random_uuid())`)).toBe("42501");
    // No context: identities are invisible too.
    for (const t of ["users", "households", "memberships"]) expect((await app`select count(*)::int n from ${app(t)}`)[0]!.n).toBe(0);
    // With a context: a user sees themself, their memberships and the households those name; nobody else.
    const ann = A.users[0]!;
    const seen = await withCtx(app, { householdId: A.h, userId: ann }, async (tx) => ({
      users: (await tx`select id from users`).map((r) => r.id),
      memberships: (await tx`select user_id, household_id from memberships`).map((r) => `${r.user_id}@${r.household_id}`),
      households: (await tx`select id from households`).map((r) => r.id),
    }));
    expect(seen).toEqual({ users: [ann], memberships: [`${ann}@${A.h}`], households: [A.h] });
    // The worker has no person: no identities.
    const w = await withCtx(app, { householdId: A.h, worker: true }, async (tx) => (await tx`select (select count(*)::int from users) + (select count(*)::int from memberships) + (select count(*)::int from households) as n`)[0]!.n);
    expect(w).toBe(0);
    // finance_app is no superuser, owns nothing and cannot bypass.
    const [r] = await app`select rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, (select count(*)::int from pg_class where relowner = (select oid from pg_roles where rolname = current_user)) owned from pg_roles where rolname = current_user`;
    expect({ ...r }).toEqual({ rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, owned: 0 });
  });

  test("h) find_ingest_token works without a context and returns only that token's user and household", async () => {
    const app = db().app;
    const find = async (hash: string) => (await app`select token_id, user_id, household_id from find_ingest_token(${hash})`).map((r) => ({ ...r }));
    const [t] = await db().sql`select id from ingest_tokens where household_id = ${A.h}`;
    expect(await find(hashToken("tok-ha"))).toEqual([{ token_id: t!.id, user_id: A.users[0], household_id: A.h }]);
    expect(await find(hashToken("tok-hb"))).toEqual([{ token_id: expect.any(String), user_id: B.users[0], household_id: B.h }]);
    expect(await find(hashToken("unknown"))).toEqual([]);
    expect(await find("")).toEqual([]);
    // Revoked, or the person left the household: dead.
    await db().sql`update ingest_tokens set revoked_at = now() where household_id = ${B.h}`;
    expect(await find(hashToken("tok-hb"))).toEqual([]);
    await db().sql`update ingest_tokens set revoked_at = null where household_id = ${B.h}`;
    expect(await find(hashToken("tok-hb"))).toHaveLength(1);
    await db().sql`delete from memberships where household_id = ${B.h}`;
    expect(await find(hashToken("tok-hb"))).toEqual([]);
    await db().sql`insert into memberships (household_id, user_id, role) values (${B.h}, ${B.users[0]}, 'admin')`;
    // The table itself stays unreadable without a context, and the function takes nothing but a hash.
    expect((await app`select count(*)::int n from ingest_tokens`)[0]!.n).toBe(0);
    expect(await find("' or true --")).toEqual([]);
  });

  test("the identity, household and deletion functions are the only security definer functions, owned by finance_owner with a pinned search_path", async () => {
    const fns = await db().sql`
      select p.proname, pg_get_userbyid(p.proowner) owner, p.proconfig, has_function_privilege('public', p.oid, 'execute') public_exec, has_function_privilege('finance_app', p.oid, 'execute') app_exec
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef order by 1`;
    expect(fns.map((f) => f.proname)).toEqual(["add_household_member", "blob_hashes", "blob_referenced", "booking_source_gone", "booking_source_of_line", "booking_source_of_receipt", "booking_source_privacy", "file_has_foreign_private_rows", "files_private_to_only", "files_supporting", "find_event_token", "find_ingest_token", "forget_held", "fx_needs", "list_household_members", "llm_file_allowed", "price_households_due", "remove_household_member", "requeue_held", "resolve_identity", "set_household_llm", "set_household_member_role", "set_member_llm"]);
    for (const f of fns) {
      expect(f.owner).toBe("finance_owner");
      expect(f.proconfig).toEqual(["search_path=pg_catalog, public, pg_temp"]);
      expect(f.public_exec).toBe(false);
      expect(f.app_exec).toBe(f.proname !== "requeue_held" && !f.proname.startsWith("booking_source_")); // trigger functions: nobody calls them
    }
    // The helpers they call are not callable by the app, and every view reads as its caller (security_invoker).
    expect((await db().sql`select count(*)::int n from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('v', 'm') and not coalesce(c.reloptions @> array['security_invoker=true'], false)`)[0]!.n).toBe(0);
  });

  test("j) every table with a household is covered: RLS enabled and forced, and a policy", async () => {
    const { sql } = db();
    const ALLOW = new Set(["jobs", "schema_migrations"]); // jobs hold ids, not finances; the migration ledger is the owner's
    const tables = await sql`
      select c.relname, c.relrowsecurity rls, c.relforcerowsecurity forced,
        (select count(*)::int from pg_policy p where p.polrelid = c.oid) policies,
        exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'household_id' and not a.attisdropped) has_household,
        (has_table_privilege('finance_app', c.oid, 'insert') or has_table_privilege('finance_app', c.oid, 'update') or has_table_privilege('finance_app', c.oid, 'delete')) app_dml,
        has_table_privilege('finance_app', c.oid, 'truncate') app_truncate
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') order by 1`;
    const bad: string[] = [];
    for (const t of tables) {
      if (ALLOW.has(t.relname)) continue;
      if (!t.rls || !t.forced || t.policies < 1) bad.push(`${t.relname}: rls=${t.rls} forced=${t.forced} policies=${t.policies}`);
      if (t.app_truncate) bad.push(`${t.relname}: finance_app may TRUNCATE`);
    }
    expect(bad).toEqual([]);
    // Every table the schema declares with a household_id is in the list (a new table cannot slip past this test).
    const declared = declaredWithHousehold();
    expect(declared.filter((n) => !ALLOW.has(n)).sort()).toEqual(tables.filter((t) => t.has_household && !ALLOW.has(t.relname)).map((t) => t.relname).sort());
    for (const n of NAMES) expect(declared).toContain(n);
    // Anything finance_app can write is either under RLS or the job queue.
    expect(tables.filter((t) => t.app_dml && !t.rls).map((t) => t.relname)).toEqual(["jobs"]);
    // Sequences: only what the queue needs.
    const seqs = await sql`select c.relname, has_sequence_privilege('finance_app', c.oid, 'usage') u from pg_class c where c.relkind = 'S' and c.relnamespace = 'public'::regnamespace`;
    expect(seqs.map((s) => s.relname)).toEqual(["jobs_id_seq"]);
  });

  test("migration 009 applies twice, and without the roles it still enables and forces RLS and creates no policy", { timeout: 60_000 }, async () => {
    // Twice: re-running the file is a no-op.
    const file = await Bun.file(new URL("../../core/src/db/migrations/009_households_rls.sql", import.meta.url)).text();
    await db().owner.begin(async (tx) => { await tx.unsafe(file); });
    const file10 = await Bun.file(new URL("../../core/src/db/migrations/010_household_management.sql", import.meta.url)).text();
    await db().owner.begin(async (tx) => { await tx.unsafe(file10); });
    await db().owner.begin(async (tx) => { await tx.unsafe(file10); });
    // 009 revokes every grant and names only its own tables, so a re-run of it takes 018, 024 and 025 with it (docs/architecture.md).
    const file18 = await Bun.file(new URL("../../core/src/db/migrations/018_reparse_keeps_user_data.sql", import.meta.url)).text();
    await db().owner.begin(async (tx) => { await tx.unsafe(file18); });
    // 009 revokes every grant and gives back only its own tables': later migrations that grant run again after it.
    for (const later of ["023_prices.sql", "024_receipts.sql", "025_suggestions.sql", "026_booking_sources.sql", "029_fx_rates.sql"]) {
      const again = await Bun.file(new URL(`../../core/src/db/migrations/${later}`, import.meta.url)).text();
      await db().owner.begin(async (tx) => { await tx.unsafe(again); });
    }
    expect(await violations(db(), A, B)).toEqual([]);
    // Leftovers of an earlier run that died between the renames below.
    for (const r of ["finance_app", "finance_owner"]) {
      if ((await db().sql`select 1 from pg_roles where rolname = ${r + "_hidden"}`).length) {
        if ((await db().sql`select 1 from pg_roles where rolname = ${r}`).length) await db().sql`drop role ${db().sql(r + "_hidden")}`;
        else await db().sql`alter role ${db().sql(r + "_hidden")} rename to ${db().sql(r)}`;
      }
    }
    // No roles: a cluster whose roles do not exist yet (its own database under a role-less migration by the superuser).
    const bare = await freshDb({ migrate: false });
    try {
      const { migrate } = await import("@finance/core");
      // The roles exist in this cluster, so hide them from the migration by renaming for the duration of the run.
      await bare.sql`select pg_advisory_lock(424244)`;
      try {
        await bare.sql`alter role finance_app rename to finance_app_hidden`;
        await bare.sql`alter role finance_owner rename to finance_owner_hidden`;
        await migrate(bare.sql);
      } finally {
        await bare.sql`alter role finance_app_hidden rename to finance_app`;
        await bare.sql`alter role finance_owner_hidden rename to finance_owner`;
        await bare.sql`select pg_advisory_unlock(424244)`;
      }
      const [r] = await bare.sql`select count(*) filter (where relrowsecurity and relforcerowsecurity)::int on_, (select count(*)::int from pg_policy) policies from pg_class where relnamespace = 'public'::regnamespace and relname = 'files'`;
      expect({ ...r }).toEqual({ on_: 1, policies: 0 });
    } finally {
      await bare.drop();
    }
  });
});

describe("the policy test helpers", () => {
  test("the table list covers exactly the data tables of schema.ts that carry a household", async () => {
    const declared = declaredWithHousehold();
    expect(NAMES.slice().sort()).toEqual(declared.filter((n) => n !== "jobs" && n !== "memberships").sort());
  });
});
