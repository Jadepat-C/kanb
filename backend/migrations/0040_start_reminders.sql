-- "Starts soon": a reminder before a card's start date, like "due soon" before its due date.
-- Per card: minutes before the start date (NULL = 1 day, 0 = no reminder).
ALTER TABLE cards ADD COLUMN start_remind_minutes int CHECK (start_remind_minutes BETWEEN 0 AND 43200);

-- one reminder per card, person, start date and reminder time (changing either reminds again)
CREATE UNIQUE INDEX notifications_start_once
    ON notifications (user_id, card_id, kind, (data->>'start_at'), (COALESCE(data->>'remind', '1440')))
    WHERE kind = 'starts_soon';

-- On for new accounts, and for everyone (and every personal chat channel) that gets "due soon" reminders.
ALTER TABLE users ALTER COLUMN notify_events SET DEFAULT '{assigned,mentioned,commented,due_soon,starts_soon,overdue}';
UPDATE users SET notify_events = array_append(notify_events, 'starts_soon')
WHERE 'due_soon' = ANY(notify_events) AND NOT ('starts_soon' = ANY(notify_events));
UPDATE contact_points SET events = array_append(events, 'starts_soon')
WHERE 'due_soon' = ANY(events) AND NOT ('starts_soon' = ANY(events));
