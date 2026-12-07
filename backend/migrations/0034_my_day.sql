-- "My day" on the boards page: each person's choices (what to show, how far ahead); {} = the defaults
ALTER TABLE users ADD COLUMN my_day jsonb NOT NULL DEFAULT '{}'::jsonb;
