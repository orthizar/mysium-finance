-- RFC 0001 stage 4: household management (members, roles, private accounts). finance_app cannot read other
-- users or write memberships (009), so everything that crosses that wall is a security definer function:
-- owned by finance_owner, `set search_path = pg_catalog, public, pg_temp`, every name schema-qualified,
-- EXECUTE revoked from PUBLIC and granted to finance_app only.
--
-- Rules every function below follows:
--  * The household is NEVER an argument: it is app_household(), the request's context. The caller is
--    app_user(). A context where the caller is not a member of that household is refused.
--  * The admin check is inside the function, not in the caller (the server's role check is a convenience).
--  * Membership changes are serialised by one advisory lock, so two concurrent calls cannot both pass
--    the last-admin check.
--  * Errors carry a custom SQLSTATE (FH400 invalid, FH403 forbidden, FH404 not found, FH409 conflict) and
--    a fixed code as the message (not_admin, unknown_user, other_household, already_member, last_admin,
--    not_found, ambiguous_user, invalid): never an id, a username or a household name.
-- Safe to run twice (create or replace, guarded policies).

-- 1. The members of the caller's household, with the names the identity tables hold.
create or replace function list_household_members()
  returns table (user_id uuid, username text, display_name text, role text)
  language plpgsql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
#variable_conflict use_column
begin
  if public.app_household() is null or public.app_user() is null
     or not exists (select 1 from public.memberships m where m.household_id = public.app_household() and m.user_id = public.app_user()) then
    raise exception 'not_admin' using errcode = 'FH403';
  end if;
  return query
    select u.id, u.username, u.display_name, m.role
    from public.memberships m join public.users u on u.id = m.user_id
    where m.household_id = public.app_household()
    order by m.role, u.username, u.id;
end $$;

-- 2. Add an existing user (exact NFC username, case-sensitive, trimmed) to the caller's household.
-- A user who belongs to another household is moved only when that household is EMPTY (no files,
-- accounts, rules, budgets, goals, settings, categories, tokens, jobs) and they are its only member:
-- that household is then deleted. Anything else is refused and nothing changes.
create or replace function add_household_member(p_username text, p_role text default 'member')
  returns table (user_id uuid, username text, display_name text, role text)
  language plpgsql security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
#variable_conflict use_column
declare
  h uuid := public.app_household();
  me uuid := public.app_user();
  nm text;
  n int;
  target uuid;
  other uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('household-membership', 0));
  if h is null or me is null or not exists (select 1 from public.memberships m where m.household_id = h and m.user_id = me and m.role = 'admin') then
    raise exception 'not_admin' using errcode = 'FH403';
  end if;
  if p_role is null or p_role not in ('admin', 'member') then raise exception 'invalid' using errcode = 'FH400'; end if;
  nm := normalize(btrim(coalesce(p_username, ''), E' \t\r\n'), nfc);
  if nm = '' or pg_catalog.length(nm) > 200 then raise exception 'invalid' using errcode = 'FH400'; end if;
  select count(*)::int, (array_agg(u.id order by u.created_at, u.id))[1] into n, target
    from public.users u where normalize(u.username, nfc) = nm;
  if n = 0 then raise exception 'unknown_user' using errcode = 'FH404'; end if;
  if n > 1 then raise exception 'ambiguous_user' using errcode = 'FH409'; end if;
  if exists (select 1 from public.memberships m where m.household_id = h and m.user_id = target) then
    raise exception 'already_member' using errcode = 'FH409';
  end if;
  -- First check every other household of the target, then change anything.
  for other in select m.household_id from public.memberships m where m.user_id = target loop
    if exists (select 1 from public.memberships x where x.household_id = other and x.user_id <> target)
       or exists (select 1 from public.files x where x.household_id = other)
       or exists (select 1 from public.accounts x where x.household_id = other)
       or exists (select 1 from public.rules x where x.household_id = other)
       or exists (select 1 from public.budgets x where x.household_id = other)
       or exists (select 1 from public.goals x where x.household_id = other)
       or exists (select 1 from public.settings x where x.household_id = other)
       or exists (select 1 from public.categories x where x.household_id = other)
       or exists (select 1 from public.ingest_tokens x where x.household_id = other)
       or exists (select 1 from public.jobs x where x.household_id = other) then
      raise exception 'other_household' using errcode = 'FH409';
    end if;
  end loop;
  for other in select m.household_id from public.memberships m where m.user_id = target loop
    delete from public.memberships x where x.household_id = other and x.user_id = target;
    delete from public.households x where x.id = other;
  end loop;
  insert into public.memberships (household_id, user_id, role) values (h, target, p_role);
  return query select u.id, u.username, u.display_name, p_role from public.users u where u.id = target;
end $$;

-- 3. Remove a member (an admin), or leave (anyone, themself). The last admin cannot go. Their ingest
-- tokens are revoked (they would otherwise revive if the person is added again). Their private rows
-- stay where they are, private_to unchanged: unreadable by everyone else, deleted by nobody. A person
-- left without a household gets a new one at their next request (resolve_identity below).
create or replace function remove_household_member(p_user uuid)
  returns void
  language plpgsql security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
#variable_conflict use_column
declare
  h uuid := public.app_household();
  me uuid := public.app_user();
  mine text;
  theirs text;
begin
  perform pg_advisory_xact_lock(hashtextextended('household-membership', 0));
  select m.role into mine from public.memberships m where m.household_id = h and m.user_id = me;
  if mine is null or (p_user is distinct from me and mine <> 'admin') then raise exception 'not_admin' using errcode = 'FH403'; end if;
  select m.role into theirs from public.memberships m where m.household_id = h and m.user_id = p_user;
  if theirs is null then raise exception 'not_found' using errcode = 'FH404'; end if;
  if theirs = 'admin' and (select count(*) from public.memberships m where m.household_id = h and m.role = 'admin') <= 1 then
    raise exception 'last_admin' using errcode = 'FH409';
  end if;
  update public.ingest_tokens t set revoked_at = now() where t.household_id = h and t.user_id = p_user and t.revoked_at is null;
  delete from public.memberships m where m.household_id = h and m.user_id = p_user;
end $$;

-- 4. Promote or demote a member (an admin); the last admin cannot be demoted.
create or replace function set_household_member_role(p_user uuid, p_role text)
  returns table (user_id uuid, username text, display_name text, role text)
  language plpgsql security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
#variable_conflict use_column
declare
  h uuid := public.app_household();
  me uuid := public.app_user();
  theirs text;
begin
  perform pg_advisory_xact_lock(hashtextextended('household-membership', 0));
  if h is null or me is null or not exists (select 1 from public.memberships m where m.household_id = h and m.user_id = me and m.role = 'admin') then
    raise exception 'not_admin' using errcode = 'FH403';
  end if;
  if p_role is null or p_role not in ('admin', 'member') then raise exception 'invalid' using errcode = 'FH400'; end if;
  select m.role into theirs from public.memberships m where m.household_id = h and m.user_id = p_user;
  if theirs is null then raise exception 'not_found' using errcode = 'FH404'; end if;
  if theirs = 'admin' and p_role = 'member' and (select count(*) from public.memberships m where m.household_id = h and m.role = 'admin') <= 1 then
    raise exception 'last_admin' using errcode = 'FH409';
  end if;
  update public.memberships m set role = p_role where m.household_id = h and m.user_id = p_user;
  return query select u.id, u.username, u.display_name, p_role from public.users u where u.id = p_user;
end $$;

-- 5. Of these files (ids the caller already holds), the ones whose rows all sit in accounts private to
-- p_owner. A member cannot see another member's private accounts, so they cannot decide this alone: a
-- file that also feeds somebody else's private account must not become private to them. Reads the
-- caller's own household only, returns only ids from the argument.
create or replace function files_private_to_only(p_files uuid[], p_owner uuid)
  returns setof uuid
  language plpgsql stable security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
#variable_conflict use_column
begin
  if public.app_household() is null or public.app_user() is null
     or not exists (select 1 from public.memberships m where m.household_id = public.app_household() and m.user_id = public.app_user()) then
    raise exception 'not_admin' using errcode = 'FH403';
  end if;
  return query
    with feeds as (
      select s.file_id, s.account_id from public.statements s where s.household_id = public.app_household() and s.file_id = any (p_files)
      union
      select t.file_id, t.account_id from public.transactions t where t.household_id = public.app_household() and t.file_id = any (p_files)
    )
    select f.file_id from (select distinct x.file_id from feeds x) f
    where not exists (
      select 1 from feeds x join public.accounts a on a.id = x.account_id
      where x.file_id = f.file_id and a.household_id = public.app_household() and a.private_to is distinct from p_owner);
end $$;

-- 6. Sign-in for a person with no membership (they left, or were removed): the household of the user,
-- or a new one named after them with the user as admin, exactly as for a first sign-in. A per-user
-- advisory lock and a second look make concurrent first requests create one household.
create or replace function finance_ensure_household(p_user uuid) returns uuid language plpgsql
  set search_path = pg_catalog, public, pg_temp
  as $$
declare h uuid;
begin
  h := public.finance_household_of(p_user);
  if h is not null then return h; end if;
  perform pg_advisory_xact_lock(hashtextextended('household-of|' || p_user::text, 0));
  h := public.finance_household_of(p_user); -- read committed: sees a household a concurrent request just committed
  if h is null then
    perform public.finance_new_household(p_user, (select u.username from public.users u where u.id = p_user));
    h := public.finance_household_of(p_user);
  end if;
  return h;
end $$;

-- resolve_identity as in 009, with finance_ensure_household where it looked the household up.
create or replace function resolve_identity(p_iss text, p_sub text, p_username text, p_name text, p_issuer text)
  returns table (user_id uuid, household_id uuid, mismatch boolean) language plpgsql security definer
  set search_path = pg_catalog, public, pg_temp
  as $$
declare
  u uuid;
  mm boolean := false;
  same_iss boolean := p_issuer is not null and p_iss is not null and regexp_replace(p_iss, '/$', '') = regexp_replace(p_issuer, '/$', '');
begin
  if p_username is null or p_username = '' then raise exception 'username required'; end if;
  if p_iss is null or p_sub is null then
    perform pg_advisory_xact_lock(hashtextextended('identity|' || p_username, 0));
    select id into u from public.users where normalize(username, nfc) = p_username order by created_at, id limit 1;
    if u is null then
      insert into public.users (username) values (p_username) returning id into u;
      perform public.finance_new_household(u, p_username);
    end if;
    return query select u, public.finance_ensure_household(u), false;
    return;
  end if;
  update public.users set username = p_username, display_name = coalesce(p_name, display_name), last_seen_at = now()
    where oidc_issuer = p_iss and oidc_subject = p_sub returning id into u;
  if u is not null then
    return query select u, public.finance_ensure_household(u), false;
    return;
  end if;
  if p_issuer is not null and not same_iss then
    mm := exists (select 1 from public.users x where x.oidc_issuer is null and normalize(x.username, nfc) = p_username);
  end if;
  if same_iss then
    update public.users set oidc_issuer = p_iss, oidc_subject = p_sub, username = p_username,
        display_name = coalesce(p_name, display_name), last_seen_at = now()
      where id = (select x.id from public.users x where x.oidc_issuer is null and normalize(x.username, nfc) = p_username order by x.created_at, x.id limit 1)
        and oidc_issuer is null
      returning id into u;
    if u is not null then
      return query select u, public.finance_ensure_household(u), false;
      return;
    end if;
  end if;
  insert into public.users (oidc_issuer, oidc_subject, username, display_name, last_seen_at)
    values (p_iss, p_sub, p_username, p_name, now()) returning id into u;
  perform public.finance_new_household(u, p_username);
  return query select u, public.finance_household_of(u), mm;
end $$;

revoke all on function list_household_members(), add_household_member(text, text), remove_household_member(uuid),
  set_household_member_role(uuid, text), files_private_to_only(uuid[], uuid), finance_ensure_household(uuid) from public;

-- 7. Ownership, grants, and the reads the functions need as finance_owner (FORCE binds it too).
do $$
declare
  has_app boolean := exists (select from pg_roles where rolname = 'finance_app');
  has_owner boolean := exists (select from pg_roles where rolname = 'finance_owner');
  t text;
begin
  if has_owner then
    alter function list_household_members() owner to finance_owner;
    alter function add_household_member(text, text) owner to finance_owner;
    alter function remove_household_member(uuid) owner to finance_owner;
    alter function set_household_member_role(uuid, text) owner to finance_owner;
    alter function files_private_to_only(uuid[], uuid) owner to finance_owner;
    alter function finance_ensure_household(uuid) owner to finance_owner;
    alter function resolve_identity(text, text, text, text, text) owner to finance_owner;
    -- Read-only policies for the owner: add_household_member looks at what a household holds, and
    -- files_private_to_only at what feeds an account. No policy lets the owner write these tables.
    for t in select unnest(array['files', 'accounts', 'statements', 'transactions', 'rules', 'budgets', 'goals', 'settings', 'categories']) loop
      execute format('drop policy if exists owner_read on %I', t);
      execute format('create policy owner_read on %I for select to finance_owner using (true)', t);
    end loop;
    -- Revoking a removed member's tokens, and nothing else about tokens.
    drop policy if exists owner_revoke on ingest_tokens;
    create policy owner_revoke on ingest_tokens for update to finance_owner using (revoked_at is null) with check (revoked_at is not null);
  end if;
  if has_app then
    grant execute on function list_household_members(), add_household_member(text, text), remove_household_member(uuid),
      set_household_member_role(uuid, text), files_private_to_only(uuid[], uuid) to finance_app;
    grant execute on function resolve_identity(text, text, text, text, text) to finance_app;
  end if;
end $$;
