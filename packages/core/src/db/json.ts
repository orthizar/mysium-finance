/**
 * Drizzle returns money columns as `bigint` (integer Rappen); `JSON.stringify` throws on those and
 * the API has always sent them as decimal strings (as raw postgres.js returns `int8`). Call this on
 * a query result before `c.json(...)` to keep the response format exactly as it was.
 */
export function bigintsToStrings<T>(value: T): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(bigintsToStrings);
  if (value instanceof Date || value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, bigintsToStrings(v)]));
}
