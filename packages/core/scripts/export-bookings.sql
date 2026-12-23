-- The bookings to measure category suggestions with (scripts/measure-categories.ts): one household's,
-- shared or the member's own, and only from documents that may go to a model (the opt-ins, checked by
-- llm_file_allowed). Run it with psql, the ids from `households` and `users`:
--   psql -At -v household=<household id> -v member=<your user id> -f export-bookings.sql > /path/outside/the/repo.jsonl
select json_build_object('amount', amount, 'counterparty', counterparty, 'text', text, 'hint', category_hint, 'category', category_id)
from transactions
where household_id = :'household'
  and (private_to is null or private_to = :'member')
  and llm_file_allowed(household_id, file_id)
  and category_source in ('user', 'rule', 'seed')
order by booking_date, id;
