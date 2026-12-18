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
}

export interface Account {
  id: string;
  number: string;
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

export function parseHousehold(v: unknown): Household {
  const o = obj(v, "household");
  if (!Array.isArray(o.members)) throw new ContractError("members: expected a list");
  return { id: str(o, "id"), name: str(o, "name"), role: role(o, "role"), members: o.members.map(parseMember) };
}

export function parseAccount(v: unknown): Account {
  const o = obj(v, "account");
  const n = o.transactionCount;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) throw new ContractError("transactionCount: expected a count");
  return {
    id: str(o, "id"),
    number: str(o, "number"),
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

export const KIND_LABEL: Record<string, string> = { giro: "Current account", card: "Card", depot: "Depot", savings: "Savings" };
export const kindLabel = (k: string): string => KIND_LABEL[k] ?? k.charAt(0).toUpperCase() + k.slice(1);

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

export type Op = "add" | "role" | "remove" | "leave" | "privacy";

/** Plain-English message for a failed call (`status` null means the network failed). */
export function errorMessage(op: Op, status: number | null, serverError?: string): string {
  if (status === null) return "Could not reach the server. Check your connection and try again.";
  if (status === 401) return "You are signed out. Reload the page and sign in again.";
  if (status === 403) return op === "privacy" ? "You are not allowed to change this account." : "Only an admin can do that.";
  if (op === "add") {
    if (status === 404) return "No one with that username has signed in yet. Ask them to sign in once, then try again.";
    if (status === 400) return "Enter the exact username, as it appears when they sign in.";
    if (status === 409) {
      const e = (serverError ?? "").toLowerCase();
      if (e.includes("another household")) return "That person already belongs to another household that has data. They need to leave it first.";
      if (e.includes("already")) return "That person is already a member of your household.";
      return "That person cannot be added: they are already in your household, or in another one that has data.";
    }
  }
  if (status === 404) return op === "privacy" ? "This account is no longer available to you. Reload the page." : "That member is no longer in the household. Reload the page.";
  if (status === 409) return op === "privacy" ? "The account already has that setting. Reload the page." : "A household needs at least one admin. Make someone else an admin first.";
  return `Something went wrong (error ${status}). Try again.`;
}
