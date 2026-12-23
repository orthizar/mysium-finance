import type { Context } from "hono";

/** The stable error codes of the household API (RFC 0001 stage 4): the web app switches on `code`, `error` is a short plain message. */
const CODES = {
  invalid: [400, "invalid request"],
  not_admin: [403, "only an admin can do this"],
  not_found: [404, "not found"],
  unknown_user: [404, "no such user"],
  already_member: [409, "already a member"],
  other_household: [409, "user belongs to another household"],
  last_admin: [409, "a household needs at least one admin"],
  no_change: [409, "no change"],
  others_private: [409, "the document holds or is linked to another member's private bookings"],
  not_configured: [409, "no inference provider is configured"],
  ambiguous_user: [409, "more than one user has that username"],
} as const;
export type ErrorCode = keyof typeof CODES;

/** `{ error, code }` with the status of the code. Never carries an id, a name or anything of another member. */
export const fail = (c: Context, code: ErrorCode) => c.json({ error: CODES[code][1], code }, CODES[code][0]);

/** The code a household definer function raised (SQLSTATE FH***, message = code), or undefined for any other error. */
export const raised = (e: unknown): ErrorCode | undefined => {
  const x = e as { code?: string; message?: string };
  return typeof x?.code === "string" && /^FH\d{3}$/.test(x.code) && x.message && x.message in CODES ? (x.message as ErrorCode) : undefined;
};
