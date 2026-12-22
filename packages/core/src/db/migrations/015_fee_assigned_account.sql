-- The depot a member assigned to a fee whose document prints none. `account` stays what the
-- document says and stays part of dedupe_key, so assigning never creates a second row.
alter table fees add column if not exists assigned_account text;
