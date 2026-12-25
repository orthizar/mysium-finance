/** Which categories to offer as large choices for a booking in the review inbox. */
export interface Past {
  amount: string;
  category_id: string | null;
}

/**
 * Up to three: the model's suggestion first, then the categories used most for bookings of the same
 * direction (money in or out).
 */
export function choices(amount: string, past: Past[], allowed: ReadonlySet<string>, suggested?: string): string[] {
  const out = Number(amount) < 0;
  const count = new Map<string, number>();
  for (const p of past) {
    if (p.category_id && p.category_id !== "other.uncategorised" && allowed.has(p.category_id) && Number(p.amount) < 0 === out) count.set(p.category_id, (count.get(p.category_id) ?? 0) + 1);
  }
  const often = [...count].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  return [...new Set([...(suggested && allowed.has(suggested) ? [suggested] : []), ...often])].slice(0, 3);
}

/** Whether choosing `category` also creates a merchant rule. A model's answer never does. */
export const makesRule = (category: string, suggested: string | undefined, always: boolean, merchant: string | null) => always && !!merchant && category !== suggested;
