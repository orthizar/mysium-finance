-- RFC 0012 step 5: a split counts only on a booking in the receipt's own currency. As in 024 but for
-- that join condition; amounts stay in that currency's minor unit.
-- Safe to run twice.
create or replace view receipt_parts with (security_invoker = true) as
  select transaction_id, category_id, total,
    (sum(amount) over w)::bigint as upto,
    (sum(amount) over w - amount)::bigint as before
  from (
    select t.id as transaction_id, coalesce(x."categoryId", t.category_id, 'other.uncategorised') as category_id, sum(x.amount) as amount, r.total
    from receipts r
    join transactions t on t.id = r.transaction_id and t.household_id = r.household_id
      and t.private_to is not distinct from r.private_to and t.currency = r.currency and t.amount = -r.total
    left join categories c on c.id = t.category_id
    cross join lateral jsonb_to_recordset(r.items) as x(amount bigint, "categoryId" text)
    where r.status = 'applied' and coalesce(c.kind, 'expense') = 'expense'
    group by 1, 2, 4
  ) g
  window w as (partition by transaction_id order by category_id rows unbounded preceding);
