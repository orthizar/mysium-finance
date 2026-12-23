-- The CSV mapping the uploader picked for a file (issue #60). Null: the worker picks the one that reconciles.
alter table files add column if not exists csv_mapping text;
