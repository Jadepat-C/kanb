-- Each person's own time zone (an IANA name such as Asia/Bangkok; the app fills it in from the browser the first
-- time) and the first day of their week. Emails, chat messages, the calendar feed, exports and recurring cards use the
-- time zone; the date pickers and calendars use the week start. NULL time zone = the server's.
ALTER TABLE users ADD COLUMN time_zone text;
ALTER TABLE users ADD COLUMN week_start smallint NOT NULL DEFAULT 1 CHECK (week_start IN (0, 1)); -- 0 Sunday, 1 Monday

-- a recurring card runs in the time zone of the person who set it up (NULL = the server's)
ALTER TABLE card_recurrences ADD COLUMN time_zone text;
