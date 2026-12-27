/**
 * Household and account contract (RFC 0001 stage 4), with runtime validation.
 * Pure: safe to import from server and client components. Nothing here reads the token.
 */

export type Role = "admin" | "member";

export interface Member {
  userId: string;
  username: string;
  displayName: string | null;
  role: Role;
  isMe: boolean;
}

export interface Household {
  id: string;
  name: string;
  role: Role;
  members: Member[];
  /** Model inference: the household's opt-in, my own (for my private documents), and the provider the operator configured (null: none). */
  inference: { enabled: boolean; mine: boolean; provider: Provider | null };
}

export interface Provider {
  name: string;
  /** Host (and port) documents are sent to. */
  destination: string;
  model: string;
  visionModel: string | null;
}

export interface Account {
  id: string;
  number: string;
  /** What the account is in; one number can be several accounts. */
  currency: string;
  kind: string;
  private: boolean;
  mine: boolean;
  canMakePrivate: boolean;
  canMakeShared: boolean;
  transactionCount: number;
}

export class ContractError extends Error {}

type Obj = Record<string, unknown>;
const obj = (v: unknown, what: string): Obj => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ContractError(`${what}: not an object`);
  return v as Obj;
};
const str = (o: Obj, k: string): string => {
  const v = o[k];
  if (typeof v !== "string") throw new ContractError(`${k}: expected a string`);
  return v;
};
const bool = (o: Obj, k: string): boolean => {
  const v = o[k];
  if (typeof v !== "boolean") throw new ContractError(`${k}: expected a boolean`);
  return v;
};
const role = (o: Obj, k: string): Role => {
  const v = o[k];
  if (v !== "admin" && v !== "member") throw new ContractError(`${k}: expected admin or member`);
  return v;
};

export function parseMember(v: unknown): Member {
  const o = obj(v, "member");
  const dn = o.displayName;
  if (dn != null && typeof dn !== "string") throw new ContractError("displayName: expected a string or null");
  return {
    userId: str(o, "userId"),
    username: str(o, "username"),
    displayName: dn ?? null,
    role: role(o, "role"),
    isMe: bool(o, "isMe"),
  };
}

function parseInference(v: unknown): Household["inference"] {
  const o = obj(v, "inference");
  const flags = { enabled: bool(o, "enabled"), mine: bool(o, "mine") };
  if (o.provider === null) return { ...flags, provider: null };
  const p = obj(o.provider, "provider");
  const vm = p.visionModel;
  if (vm !== null && typeof vm !== "string") throw new ContractError("visionModel: expected a string or null");
  return { ...flags, provider: { name: str(p, "name"), destination: str(p, "destination"), model: str(p, "model"), visionModel: vm } };
}

export function parseHousehold(v: unknown): Household {
  const o = obj(v, "household");
  if (!Array.isArray(o.members)) throw new ContractError("members: expected a list");
  return { id: str(o, "id"), name: str(o, "name"), role: role(o, "role"), members: o.members.map(parseMember), inference: parseInference(o.inference) };
}

export function parseAccount(v: unknown): Account {
  const o = obj(v, "account");
  const n = o.transactionCount;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) throw new ContractError("transactionCount: expected a count");
  return {
    id: str(o, "id"),
    number: str(o, "number"),
    currency: str(o, "currency"),
    kind: str(o, "kind"),
    private: bool(o, "private"),
    mine: bool(o, "mine"),
    canMakePrivate: bool(o, "canMakePrivate"),
    canMakeShared: bool(o, "canMakeShared"),
    transactionCount: n,
  };
}

export function parseAccounts(v: unknown): Account[] {
  const o = obj(v, "accounts");
  if (!Array.isArray(o.accounts)) throw new ContractError("accounts: expected a list");
  return o.accounts.map(parseAccount);
}

/** `private` is additive: anything but `true` counts as shared. */
export const isPrivate = (row: { private?: unknown }): boolean => row.private === true;

/** "CH9300762011623852957" becomes "CH93 •••• •••• •••• 2957": readable, but not the whole number on screen. */
export function maskNumber(raw: string): string {
  const s = raw.replace(/\s+/g, "");
  if (s.length <= 8) return s;
  const middle = Math.max(1, Math.round((s.length - 8) / 4));
  return [s.slice(0, 4), ...Array<string>(middle).fill("••••"), s.slice(-4)].join(" ");
}

/** Spoken form of a masked number. */
export function numberLabel(raw: string): string {
  const s = raw.replace(/\s+/g, "");
  return s.length <= 8 ? s : `ending ${s.slice(-4).split("").join(" ")}`;
}

export const KIND_LABEL: Record<string, string> = { account: "Bank account", card: "Credit card" };
export const kindLabel = (k: string): string => KIND_LABEL[k] ?? k.charAt(0).toUpperCase() + k.slice(1);

/** An account as lists write it: its name, else its kind and last four characters; with its currency when not CHF. */
export const accountName = (a: { kind: string; number: string; name: string | null; currency?: string }) =>
  (a.name || `${kindLabel(a.kind)} ${a.number.replace(/\s+/g, "").slice(-4)}`) + (a.currency && a.currency !== "CHF" ? ` ${a.currency}` : "");

export type PrivacyAction = "make-private" | "make-shared" | null;
/** Which privacy toggle to offer. The server decides; the page only shows what the flags allow. */
export function privacyAction(a: Pick<Account, "private" | "canMakePrivate" | "canMakeShared">): PrivacyAction {
  if (!a.private && a.canMakePrivate) return "make-private";
  if (a.private && a.canMakeShared) return "make-shared";
  return null;
}

export interface MemberActions {
  canChangeRole: boolean;
  canRemove: boolean;
  canLeave: boolean;
  /** Why an action is missing, in plain words, or null. */
  note: string | null;
}

/** What the signed-in person may do to one member. Mirrors the server rules; the server still enforces them. */
export function memberActions(h: Pick<Household, "role" | "members">, m: Member): MemberActions {
  const admins = h.members.filter((x) => x.role === "admin").length;
  const lastAdmin = m.role === "admin" && admins <= 1;
  if (m.isMe) {
    return {
      canChangeRole: false,
      canRemove: false,
      canLeave: !lastAdmin,
      note: lastAdmin ? "You are the only admin. Make someone else an admin before you leave." : null,
    };
  }
  const iAmAdmin = h.role === "admin";
  return { canChangeRole: iAmAdmin && !lastAdmin, canRemove: iAmAdmin && !lastAdmin, canLeave: false, note: null };
}

export type Op = "add" | "role" | "remove" | "leave" | "privacy" | "inference";

/** Stable error codes the backend sends next to `error`. */
export const CODES = ["unknown_user", "other_household", "already_member", "ambiguous_user", "last_admin", "not_admin", "not_found", "no_change", "invalid", "not_configured"] as const;
export type ErrorCode = (typeof CODES)[number];
export const asCode = (v: unknown): ErrorCode | undefined => CODES.find((c) => c === v);

/** Shown after the 401 message as a link. */
export const SIGN_IN_AGAIN = "Sign in again.";

/** Plain-English message for a failed call (`status` null means the network failed). Codes first, then status. Server text is never shown. */
export function errorMessage(op: Op, status: number | null, code?: string): string {
  if (status === null) return "Could not reach the server. Check your connection and try again.";
  if (status === 401) return "Your session has ended.";
  switch (asCode(code)) {
    case "unknown_user":
      return "No one with that username has signed in yet. Ask them to sign in once, then try again.";
    case "other_household":
      return "That person already belongs to another household that has data. They need to leave it first.";
    case "already_member":
      return "That person is already a member of your household.";
    case "ambiguous_user":
      return "More than one person has that username; ask the administrator.";
    case "last_admin":
      return "A household needs at least one admin. Make someone else an admin first.";
    case "not_admin":
      return op === "privacy" ? "You are not allowed to change this account." : "Only an admin can do that.";
    case "not_found":
      return op === "privacy" ? "This account is no longer available to you. Reload the page." : "That member is no longer in the household. Reload the page.";
    case "no_change":
      return "Nothing changed: it already had that setting. Reload the page.";
    case "not_configured":
      return "No model provider is set up on this server any more. Reload the page.";
    case "invalid":
      return op === "add" ? "Enter the exact username, as it appears when they sign in." : "That request was not accepted. Reload the page and try again.";
  }
  if (status === 403) return op === "privacy" ? "You are not allowed to change this account." : "Only an admin can do that.";
  if (status === 400) return op === "add" ? "Enter the exact username, as it appears when they sign in." : "That request was not accepted. Reload the page and try again.";
  if (status === 404) return op === "add" ? "No one with that username has signed in yet. Ask them to sign in once, then try again." : op === "privacy" ? "This account is no longer available to you. Reload the page." : "That member is no longer in the household. Reload the page.";
  if (status === 409) return op === "add" ? "That person cannot be added: they are already in your household, or in another one that has data." : op === "privacy" ? "Nothing changed: it already had that setting. Reload the page." : "A household needs at least one admin. Make someone else an admin first.";
  return `Something went wrong (error ${status}). Try again.`;
}
