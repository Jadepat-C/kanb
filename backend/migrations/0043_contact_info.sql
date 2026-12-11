-- Contact info on the profile card: a phone number (with its country code), up to three other ways to reach someone
-- (e.g. [{"label": "LINE", "value": "@ann"}]) and whether the card shows their email.
ALTER TABLE users ADD COLUMN phone text;
-- the country calling code for it, e.g. '+66' (null = none given)
ALTER TABLE users ADD COLUMN phone_code text;
ALTER TABLE users ADD COLUMN contact_links jsonb NOT NULL DEFAULT '[]';
-- off for everyone at first: an email address was private until now
ALTER TABLE users ADD COLUMN show_email boolean NOT NULL DEFAULT false;
