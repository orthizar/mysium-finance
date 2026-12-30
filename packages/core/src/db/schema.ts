// The database schema as Drizzle declares it. Migrations 001-026 (db/migrations/*.sql) are the
// applied history and stay the source of truth for what runs; this file mirrors their result
// exactly, and `bun run db:generate <name>` turns a change here into the next migration.
// Constraint names below are the ones Postgres gave the hand-written SQL, so a generated
// migration refers to the real objects.
//
// Money is integer Rappen: every amount is `bigint({ mode: "bigint" })`, never a float.
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgRole,
  pgTable,
  pgView,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** The application role. Created by ops (compose init script), never by a migration. */
export const financeApp = pgRole("finance_app").existing();

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const rappen = (name: string) => bigint(name, { mode: "bigint" });

// 007_households and 008_households_scoping (RFC 0001 stages 1-2: `household_id` and `private_to` are the only
// scoping; the `owner` columns are unused and dropped in a later release)
export const users = pgTable(
  "users",
  {
    id: uuid().primaryKey().defaultRandom(),
    oidcIssuer: text("oidc_issuer"), // null only for rows migrated from `owner`, until claimed
    oidcSubject: text("oidc_subject"),
    username: text().notNull(), // last seen preferred_username; display and claim only, never a key
    displayName: text("display_name"),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  },
  (t) => [unique("users_oidc_issuer_oidc_subject_key").on(t.oidcIssuer, t.oidcSubject)],
);

export const households = pgTable(
  "households",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    createdAt: createdAt(),
    /** Transitional: the `owner` string this household's rows carried; dropped together with `owner`. */
    legacyOwner: text("legacy_owner"),
    /** 020: the household's opt-in to model inference (RFC 0006); written by set_household_llm only. */
    llmEnabled: boolean("llm_enabled").notNull().default(false),
  },
  (t) => [unique("households_legacy_owner_key").on(t.legacyOwner)],
);

export const memberships = pgTable(
  "memberships",
  {
    householdId: uuid("household_id").notNull(),
    userId: uuid("user_id").notNull(),
    role: text().notNull(),
    /** 020: the member's own opt-in, for their private documents; written by set_member_llm only. */
    llmEnabled: boolean("llm_enabled").notNull().default(false),
  },
  (t) => [
    primaryKey({ name: "memberships_pkey", columns: [t.householdId, t.userId] }),
    foreignKey({ name: "memberships_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }).onDelete("cascade"),
    foreignKey({ name: "memberships_user_id_fkey", columns: [t.userId], foreignColumns: [users.id] }).onDelete("cascade"),
    check("memberships_role_check", sql`${t.role} in ('admin', 'member')`),
  ],
);

// 001_init
export const files = pgTable(
  "files",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    sha256: text().notNull(),
    name: text().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    kind: text().notNull(),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
    uploadedBy: uuid("uploaded_by"), // null for files stored before 008
    // 012 (RFC 0004): how the document came in, what detection said and where it stands
    source: text().notNull().default("web"),
    hint: text(),
    docType: text("doc_type"), // the parser id ("postfinance.rep"), or null
    detection: jsonb(), // [{ parser, confidence, reason }]
    state: text().notNull().default("queued"),
    csvMapping: text("csv_mapping"), // the mapping the uploader picked for a CSV; null means automatic
    allTime: boolean("all_time").notNull().default(false), // 034: the uploader says a crypto export is complete
    // 015: depots a member assigned to this file's fees, {fee dedupe_key: depot number}.
    feeDepots: jsonb("fee_depots").notNull().default(sql`'{}'`),
    // 022_scan_confirm (RFC 0009)
    ocrConfirmed: text("ocr_confirmed"),
    // 027: who decided private_to. null: a file from before, or not uploaded by a person; "pending":
    // hidden until read; "auto": decided by what was read; "chosen": the uploader's own switch.
    sharing: text(),
  },
  (t) => [
    foreignKey({ name: "files_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "files_uploaded_by_fkey", columns: [t.uploadedBy], foreignColumns: [users.id] }),
    foreignKey({ name: "files_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),unique("files_household_id_sha256_key").on(t.householdId, t.sha256),
    check("files_sharing_check", sql`${t.sharing} in ('pending', 'auto', 'chosen')`),
    check("files_source_check", sql`${t.source} in ('web', 'share', 'zip')`),
    check("files_state_check", sql`${t.state} in ('queued', 'parsed', 'review', 'unrecognised', 'held', 'archived')`),
  ],
);

export const parses = pgTable(
  "parses",
  {
    id: uuid().primaryKey().defaultRandom(),
    fileId: uuid("file_id").notNull(),
    parser: text().notNull(),
    parserVersion: text("parser_version").notNull(), // integer in 001, text since 005
    status: text().notNull(),
    checks: jsonb().notNull().default(sql`'[]'`),
    pages: jsonb().notNull().default(sql`'[]'`),
    summary: jsonb().notNull().default(sql`'{}'`),
    error: text(),
    current: boolean().notNull().default(true),
    createdAt: createdAt(),
    householdId: uuid("household_id").notNull(),
    /** 020: the parse recorded every account it read. False on older parses, which are not sent to a model. */
    consentKeys: boolean("consent_keys").notNull().default(false),
  },
  (t) => [
    foreignKey({ name: "parses_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "parses_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    check("parses_status_check", sql`${t.status} in ('ok', 'review', 'failed')`),
    index("parses_file").on(t.fileId).where(sql`${t.current}`),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    kind: text().notNull(),
    number: text().notNull(),
    name: text(),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
    /** 029 (RFC 0012): one account per number and currency; `private_to` is a property of the number. */
    currency: text().notNull().default("CHF"),
  },
  (t) => [
    foreignKey({ name: "accounts_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "accounts_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    check("accounts_kind_check", sql`${t.kind} in ('account', 'card')`),
    unique("accounts_household_id_number_currency_key").on(t.householdId, t.number, t.currency),
  ],
);

export const statements = pgTable(
  "statements",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    accountId: uuid("account_id").notNull(),
    fileId: uuid("file_id").notNull(),
    periodStart: date("period_start", { mode: "string" }),
    periodEnd: date("period_end", { mode: "string" }),
    opening: rappen("opening").notNull(),
    closing: rappen("closing").notNull(),
    reconciled: boolean().notNull(),
    viaOcr: boolean("via_ocr").notNull().default(false), // 022_scan_confirm
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
  },
  (t) => [
    foreignKey({ name: "statements_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "statements_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    foreignKey({ name: "statements_account_id_fkey", columns: [t.accountId], foreignColumns: [accounts.id] }),
    foreignKey({ name: "statements_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
  ],
);

// 003_categories (defined before transactions, which references it)
export const categories = pgTable(
  "categories",
  {
    id: text().primaryKey(),
    owner: text(), // unused since 008 (null = the HABE preset, see household_id)
    parentId: text("parent_id"),
    name: text().notNull(),
    kind: text().notNull(),
    sort: integer().notNull().default(0),
    householdId: uuid("household_id"), // null = the HABE preset
  },
  (t) => [
    foreignKey({ name: "categories_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "categories_parent_id_fkey", columns: [t.parentId], foreignColumns: [t.id] }),
    check("categories_kind_check", sql`${t.kind} in ('expense', 'income', 'transfer', 'savings')`),
  ],
);

export const transactions = pgTable(
  "transactions",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    accountId: uuid("account_id").notNull(),
    fileId: uuid("file_id"), // 026: null = unconfirmed, created by a phone event
    bookingDate: date("booking_date", { mode: "string" }).notNull(),
    valueDate: date("value_date", { mode: "string" }),
    purchaseDate: date("purchase_date", { mode: "string" }),
    amount: rappen("amount").notNull(),
    currency: text().notNull().default("CHF"),
    text: text().notNull(),
    details: text().array().notNull().default(sql`'{}'`),
    counterparty: text(),
    categoryHint: text("category_hint"),
    fx: jsonb(),
    boxes: jsonb().notNull().default(sql`'[]'`),
    dedupeKey: text("dedupe_key").notNull(),
    // 003_categories
    merchant: text(),
    categoryId: text("category_id"),
    categorySource: text("category_source"),
    categoryConfidence: real("category_confidence"),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
    /** 026: why the row is listed but not counted; null = counted. */
    held: text().$type<"duplicate" | "uncovered" | "foreign">(),
  },
  (t) => [
    foreignKey({ name: "transactions_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "transactions_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    foreignKey({ name: "transactions_account_id_fkey", columns: [t.accountId], foreignColumns: [accounts.id] }),
    foreignKey({ name: "transactions_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    foreignKey({ name: "transactions_category_id_fkey", columns: [t.categoryId], foreignColumns: [categories.id] }),
    check(
      "transactions_category_source_check",
      sql`${t.categorySource} in ('transfer', 'user', 'rule', 'seed', 'model', 'llm')`,
    ),
    check("transactions_held_check", sql`${t.held} in ('duplicate', 'uncovered', 'foreign')`),
    unique("transactions_household_id_dedupe_key_key").on(t.householdId, t.dedupeKey),
    index("transactions_date").on(t.householdId, t.bookingDate.desc().nullsFirst()),
    index("transactions_category").on(t.householdId, t.categoryId),
  ],
);

/** The job queue. Raw postgres.js claims from it (FOR UPDATE SKIP LOCKED). */
export const jobs = pgTable(
  "jobs",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    kind: text().notNull(),
    payload: jsonb().notNull(),
    requires: text().notNull().default("cpu"),
    status: text().notNull().default("queued"),
    attempts: integer().notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    error: text(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    householdId: uuid("household_id"), // nullable by design (RFC 0001): a job may be system-wide
    /** 020: rate-limit or overload answers in a row, for the backoff. */
    busyCount: integer("busy_count").notNull().default(0),
  },
  (t) => [
    foreignKey({ name: "jobs_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    check("jobs_requires_check", sql`${t.requires} in ('cpu', 'llm')`),
    check("jobs_status_check", sql`${t.status} in ('queued', 'running', 'done', 'failed')`),
    index("jobs_claim").on(t.requires, t.runAfter).where(sql`${t.status} = 'queued'`),
  ],
);

/** Written by the migration runner (db/index.ts), not by queries. */
export const schemaMigrations = pgTable("schema_migrations", {
  name: text().primaryKey(),
  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
});

// 002_investments
// trades, holdings and fees: rows without a depot number have no unique key, parse-job.ts compares them under a lock.
export const trades = pgTable(
  "trades",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    fileId: uuid("file_id").notNull(),
    kind: text().notNull(),
    tradeDate: date("trade_date", { mode: "string" }).notNull(),
    isin: text(),
    name: text(),
    units: numeric({ precision: 30, scale: 10 }),
    price: numeric({ precision: 28, scale: 10 }),
    currency: text().notNull().default("CHF"), // of price and amounts (034); converted when read (trades_chf)
    gross: rappen("gross").notNull(),
    commission: rappen("commission").notNull().default(sql`0`),
    tax: rappen("tax").notNull().default(sql`0`),
    total: rappen("total").notNull(),
    box: jsonb(),
    dedupeKey: text("dedupe_key").notNull(),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
    account: text(), // depot number when the document prints one
  },
  (t) => [
    foreignKey({ name: "trades_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "trades_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    foreignKey({ name: "trades_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    check("trades_kind_check", sql`${t.kind} in ('buy', 'sell', 'reinvest', 'distribution', 'fee')`),
    uniqueIndex("trades_depot_key").on(t.householdId, t.dedupeKey, t.account).where(sql`${t.account} is not null and ${t.account} <> 'Revolut Crypto'`),
    index("trades_dedupe").on(t.householdId, t.dedupeKey),
    index("trades_isin").on(t.householdId, t.isin, t.tradeDate),
  ],
);

export const holdings = pgTable(
  "holdings",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    fileId: uuid("file_id").notNull(),
    asOf: date("as_of", { mode: "string" }).notNull(),
    isin: text().notNull(),
    name: text().notNull(),
    currency: text().notNull(),
    units: numeric({ precision: 30, scale: 10 }).notNull(),
    price: numeric({ precision: 28, scale: 10 }), // null, with value, only for source 'export' (034)
    value: rappen("value"),
    box: jsonb(),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
    account: text(), // depot number when the document prints one
    source: text().notNull().default("statement"), // 'tax': an e-tax statement, counted instead of a bank's row; 'export': quantities from a crypto export
  },
  (t) => [
    check("holdings_source_check", sql`${t.source} in ('statement', 'tax', 'export')`),
    check("holdings_value_check", sql`${t.source} = 'export' or (${t.price} is not null and ${t.value} is not null)`),
    foreignKey({ name: "holdings_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "holdings_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    foreignKey({ name: "holdings_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    uniqueIndex("holdings_depot_key").on(t.householdId, t.asOf, t.isin, t.account, t.source).where(sql`${t.account} is not null and ${t.source} <> 'export'`),
    index("holdings_position").on(t.householdId, t.asOf, t.isin),
  ],
);

// 003_categories
export const rules = pgTable(
  "rules",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    field: text().notNull(),
    pattern: text().notNull(),
    categoryId: text("category_id").notNull(),
    createdAt: createdAt(),
    householdId: uuid("household_id").notNull(),
  },
  (t) => [
    foreignKey({ name: "rules_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "rules_category_id_fkey", columns: [t.categoryId], foreignColumns: [categories.id] }),
    check("rules_field_check", sql`${t.field} in ('merchant', 'counterparty', 'text', 'hint')`),
    unique("rules_household_id_field_pattern_key").on(t.householdId, t.field, t.pattern),
  ],
);

export const budgets = pgTable(
  "budgets",
  {
    owner: text(), // unused since 008, dropped in a later release
    categoryId: text("category_id").notNull(),
    monthlyLimit: rappen("monthly_limit").notNull(),
    householdId: uuid("household_id").notNull(),
  },
  (t) => [
    foreignKey({ name: "budgets_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    primaryKey({ name: "budgets_pkey", columns: [t.householdId, t.categoryId] }),
    foreignKey({ name: "budgets_category_id_fkey", columns: [t.categoryId], foreignColumns: [categories.id] }),
    check("budgets_monthly_limit_check", sql`${t.monthlyLimit} > 0`),
  ],
);

export const goals = pgTable(
  "goals",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    name: text().notNull(),
    target: rappen("target").notNull(),
    saved: rappen("saved").notNull().default(sql`0`),
    due: date({ mode: "string" }),
    createdAt: createdAt(),
    householdId: uuid("household_id").notNull(),
  },
  (t) => [
    foreignKey({ name: "goals_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),check("goals_target_check", sql`${t.target} > 0`)],
);

export const reimbursements = pgTable(
  "reimbursements",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    expenseId: uuid("expense_id").notNull(),
    incomeId: uuid("income_id").notNull(),
    householdId: uuid("household_id").notNull(),
  },
  (t) => [
    foreignKey({ name: "reimbursements_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "reimbursements_expense_id_fkey", columns: [t.expenseId], foreignColumns: [transactions.id] }).onDelete("cascade"),
    foreignKey({ name: "reimbursements_income_id_fkey", columns: [t.incomeId], foreignColumns: [transactions.id] }).onDelete("cascade"),
    unique("reimbursements_income_id_key").on(t.incomeId),
  ],
);

// 018_reparse_keeps_user_data: user input set aside while (or since) a re-parse replaced its booking
export const reparseCarry = pgTable(
  "reparse_carry",
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid("household_id").notNull(),
    fileId: uuid("file_id").notNull(),
    otherFileId: uuid("other_file_id"), // a payback link's second file
    data: jsonb().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: "reparse_carry_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "reparse_carry_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    foreignKey({ name: "reparse_carry_other_file_id_fkey", columns: [t.otherFileId], foreignColumns: [files.id] }).onDelete("cascade"),
    index("reparse_carry_household").on(t.householdId),
  ],
);

export const settings = pgTable(
  "settings",
  {
    owner: text(), // unused since 008, dropped in a later release
    key: text().notNull(),
    value: jsonb().notNull(),
    householdId: uuid("household_id").notNull(),
    userId: uuid("user_id"),
  },
  (t) => [
    foreignKey({ name: "settings_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "settings_user_id_fkey", columns: [t.userId], foreignColumns: [users.id] }),uniqueIndex("settings_household_key").on(t.householdId, t.key).where(sql`${t.userId} is null`),
    uniqueIndex("settings_household_user_key").on(t.householdId, t.userId, t.key).where(sql`${t.userId} is not null`),],
);

// 024_receipts: what a model read from a receipt photo, and the split a person made of it
export const receipts = pgTable(
  "receipts",
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
    fileId: uuid("file_id").notNull(),
    transactionId: uuid("transaction_id"),
    accountId: uuid("account_id"),
    status: text().$type<"review" | "applied">().notNull().default("review"),
    merchant: text().notNull().default(""),
    receiptDate: date("receipt_date", { mode: "string" }),
    currency: text().notNull().default("CHF"),
    total: rappen("total").notNull(),
    items: jsonb().$type<ReceiptItem[]>().notNull().default(sql`'[]'`),
    provider: text().notNull(),
    model: text().notNull(),
    promptVersion: text("prompt_version").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "receipts_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "receipts_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    foreignKey({ name: "receipts_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    foreignKey({ name: "receipts_account_id_fkey", columns: [t.accountId], foreignColumns: [accounts.id] }).onDelete("set null"),
    foreignKey({ name: "receipts_transaction_id_fkey", columns: [t.transactionId], foreignColumns: [transactions.id] }).onDelete("set null"),
    check("receipts_status_check", sql`${t.status} in ('review', 'applied')`),
    unique("receipts_file_id_key").on(t.fileId),
    uniqueIndex("receipts_transaction_key").on(t.transactionId).where(sql`${t.status} = 'applied'`),
    index("receipts_household").on(t.householdId),
  ],
);

/** One line of a receipt. `amount` is integer Rappen; `categoryId` null means "the booking's category". */
export interface ReceiptItem {
  name: string;
  amount: number;
  categoryId: string | null;
}

/** 024: the splits that count, per booking and category (a security_invoker view: RLS applies). */
export const receiptParts = pgView("receipt_parts", {
  transactionId: uuid("transaction_id").notNull(),
  categoryId: text("category_id").notNull(),
  total: rappen("total").notNull(),
  upto: rappen("upto").notNull(),
  before: rappen("before").notNull(),
}).existing();

/** 030: every booking's value in francs, null without a rate (a security_invoker view: RLS applies). Every total reads it. */
export const transactionsChf = pgView("transactions_chf", {
  id: uuid().notNull(),
  amountChf: rappen("amount_chf"),
}).existing();

/** 034: a trade's and a fee's figures in francs, null without a rate, as transactions_chf does for bookings. */
export const tradesChf = pgView("trades_chf", {
  id: uuid().notNull(),
  grossChf: rappen("gross_chf"),
  commissionChf: rappen("commission_chf"),
  totalChf: rappen("total_chf"),
}).existing();

export const feesChf = pgView("fees_chf", {
  id: uuid().notNull(),
  amountChf: rappen("amount_chf"),
}).existing();

// 025_suggestions: what a model suggests, held for review; never read into bookings or totals
export const suggestions = pgTable(
  "suggestions",
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid("household_id").notNull(),
    fileId: uuid("file_id").notNull(),
    transactionId: uuid("transaction_id"),
    kind: text().$type<"category" | "extraction">().notNull(),
    data: jsonb().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    promptVersion: text("prompt_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "suggestions_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "suggestions_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    foreignKey({ name: "suggestions_transaction_id_fkey", columns: [t.transactionId], foreignColumns: [transactions.id] }).onDelete("cascade"),
    check("suggestions_kind_check", sql`${t.kind} in ('category', 'extraction')`),
    check("suggestions_target_check", sql`(${t.kind} = 'category') = (${t.transactionId} is not null)`),
    unique("suggestions_transaction_key").on(t.transactionId),
    uniqueIndex("suggestions_extraction_key").on(t.fileId).where(sql`${t.kind} = 'extraction'`),
    index("suggestions_household").on(t.householdId),
  ],
);

// 004_ingest_tokens
export const ingestTokens = pgTable(
  "ingest_tokens",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    name: text().notNull(),
    tokenHash: text("token_hash").notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    householdId: uuid("household_id").notNull(),
    userId: uuid("user_id"),
    /** 026: what the token may do. */
    scope: text().$type<"upload" | "events">().notNull().default("upload"),
  },
  (t) => [
    check("ingest_tokens_scope_check", sql`${t.scope} in ('upload', 'events')`),
    foreignKey({ name: "ingest_tokens_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "ingest_tokens_user_id_fkey", columns: [t.userId], foreignColumns: [users.id] }),unique("ingest_tokens_token_hash_key").on(t.tokenHash), index("ingest_tokens_household").on(t.householdId)],
);

// 006_fees
export const fees = pgTable(
  "fees",
  {
    id: uuid().primaryKey().defaultRandom(),
    owner: text(), // unused since 008, dropped in a later release
    fileId: uuid("file_id").notNull(),
    kind: text().notNull(),
    feeDate: date("fee_date", { mode: "string" }).notNull(),
    isin: text(),
    account: text(),
    currency: text().notNull().default("CHF"),
    amount: rappen("amount").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"), // the file's (an evidence document of a private account)
  },
  (t) => [
    foreignKey({ name: "fees_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    foreignKey({ name: "fees_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "fees_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    check("fees_kind_check", sql`${t.kind} in ('commission', 'custody')`),
    check("fees_amount_check", sql`${t.amount} > 0`),
    uniqueIndex("fees_depot_key").on(t.householdId, t.dedupeKey).where(sql`${t.account} is not null and ${t.account} <> 'Revolut Crypto'`), // the key holds the number
    index("fees_dedupe").on(t.householdId, t.dedupeKey),
    index("fees_household_date").on(t.householdId, t.feeDate),
  ],
);

// 023_prices (RFC 0007): unit prices in CHF (exact decimals) and the followed coins.
export const prices = pgTable(
  "prices",
  {
    householdId: uuid("household_id").notNull(),
    instrument: text().notNull(), // 'isin:CH…' or 'crypto:BTC'
    asOf: date("as_of", { mode: "string" }).notNull(),
    price: numeric({ precision: 28, scale: 10 }).notNull(),
    source: text().notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "prices_pkey", columns: [t.householdId, t.instrument, t.asOf, t.source] }),
    foreignKey({ name: "prices_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }).onDelete("cascade"),
    check("prices_price_check", sql`${t.price} > 0`),
    check("prices_source_check", sql`${t.source} in ('manual', 'csv', 'kraken')`),
  ],
);

export const priceStatus = pgTable(
  "price_status",
  {
    householdId: uuid("household_id").notNull(),
    instrument: text().notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastError: text("last_error"),
  },
  (t) => [
    primaryKey({ name: "price_status_pkey", columns: [t.householdId, t.instrument] }),
    foreignKey({ name: "price_status_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }).onDelete("cascade"),
  ],
);

// 030_fx_rates (RFC 0012): CHF per one unit of a foreign currency, as exact decimals. A member's own
// rates, and the synced history of the whole instance. The view `transactions_chf` applies them.
export const fxRates = pgTable(
  "fx_rates",
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
    currency: text().notNull(),
    asOf: date("as_of", { mode: "string" }).notNull(),
    rate: numeric({ precision: 20, scale: 10 }).notNull(),
  },
  (t) => [
    foreignKey({ name: "fx_rates_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "fx_rates_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    check("fx_rates_currency_check", sql`${t.currency} <> 'CHF'`),
    check("fx_rates_rate_check", sql`${t.rate} > 0`),
    unique("fx_rates_day_key").on(t.householdId, t.currency, t.asOf, t.privateTo).nullsNotDistinct(),
  ],
);

/** One row per currency and calendar day; `publishedOn` is the day the source published the rate (earlier over weekends and holidays). */
export const fxHistory = pgTable(
  "fx_history",
  {
    currency: text().notNull(),
    date: date({ mode: "string" }).notNull(),
    rate: numeric({ precision: 20, scale: 10 }).notNull(),
    publishedOn: date("published_on", { mode: "string" }).notNull(),
    provider: text().notNull(),
  },
  (t) => [
    primaryKey({ name: "fx_history_pkey", columns: [t.currency, t.date] }),
    check("fx_history_rate_check", sql`${t.rate} > 0`),
    check("fx_history_published_check", sql`${t.publishedOn} <= ${t.date}`),
  ],
);

// 026_booking_sources (RFC 0010): every sighting of a payment
export type SourceKind = "statement" | "camt053" | "csv" | "receipt" | "confirmation" | "wallet" | "notification";

export const bookingSources = pgTable(
  "booking_sources",
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid("household_id").notNull(),
    privateTo: uuid("private_to"),
    transactionId: uuid("transaction_id"), // null while an event waits
    fileId: uuid("file_id"),
    kind: text().$type<SourceKind>().notNull(),
    amount: rappen("amount").notNull(),
    currency: text().notNull().default("CHF"),
    date: date({ mode: "string" }).notNull(),
    purchaseDate: date("purchase_date", { mode: "string" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    merchant: text().notNull().default(""),
    userId: uuid("user_id"),
    tokenId: uuid("token_id"),
    card: text(),
    accountId: uuid("account_id"),
    idempotencyKey: text("idempotency_key"),
    chosenKey: text("chosen_key"),
    separate: boolean().notNull().default(false),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    kept: jsonb().$type<KeptInput>(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: "booking_sources_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "booking_sources_private_to_fkey", columns: [t.privateTo], foreignColumns: [users.id] }),
    foreignKey({ name: "booking_sources_transaction_id_fkey", columns: [t.transactionId], foreignColumns: [transactions.id] }).onDelete("set null"),
    foreignKey({ name: "booking_sources_file_id_fkey", columns: [t.fileId], foreignColumns: [files.id] }).onDelete("cascade"),
    foreignKey({ name: "booking_sources_user_id_fkey", columns: [t.userId], foreignColumns: [users.id] }),
    foreignKey({ name: "booking_sources_token_id_fkey", columns: [t.tokenId], foreignColumns: [ingestTokens.id] }).onDelete("set null"),
    foreignKey({ name: "booking_sources_account_id_fkey", columns: [t.accountId], foreignColumns: [accounts.id] }).onDelete("set null"),
    check("booking_sources_kind_check", sql`${t.kind} in ('statement', 'camt053', 'csv', 'receipt', 'confirmation', 'wallet', 'notification')`),
    unique("booking_sources_idempotency_key").on(t.householdId, t.userId, t.idempotencyKey),
    index("booking_sources_household").on(t.householdId),
    index("booking_sources_transaction").on(t.transactionId),
    index("booking_sources_file").on(t.fileId),
    uniqueIndex("booking_sources_event_key").on(t.transactionId).where(sql`${t.kind} in ('wallet', 'notification')`),
  ],
);

/** What a person had entered on a booking that went away. */
export interface KeptInput {
  category?: string;
  incomes?: string[];
  expense?: string;
  receipt?: string;
}

export const eventCards = pgTable(
  "event_cards",
  {
    householdId: uuid("household_id").notNull(),
    userId: uuid("user_id").notNull(),
    source: text().notNull(),
    card: text().notNull(),
    accountId: uuid("account_id").notNull(),
  },
  (t) => [
    foreignKey({ name: "event_cards_household_id_fkey", columns: [t.householdId], foreignColumns: [households.id] }),
    foreignKey({ name: "event_cards_user_id_fkey", columns: [t.userId], foreignColumns: [users.id] }),
    foreignKey({ name: "event_cards_account_id_fkey", columns: [t.accountId], foreignColumns: [accounts.id] }).onDelete("cascade"),
    primaryKey({ name: "event_cards_pkey", columns: [t.householdId, t.userId, t.source, t.card] }),
  ],
);
