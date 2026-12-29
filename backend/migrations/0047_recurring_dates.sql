-- Recurring cards: a start and a due date set on the schedule itself, and a counter for numbering titles.
--   start_days / due_days: how many days after the day the card is made (0 = the same day); NULL = none
--   start_time / due_time: the time of day; NULL = the whole day (a start is then the beginning of its day, a due its end)
-- Times are read in the rule's time_zone (the zone of the person who set it up; NULL = the server's).
ALTER TABLE card_recurrences
    ADD COLUMN start_days  integer CHECK (start_days BETWEEN 0 AND 365),
    ADD COLUMN start_time  time,
    ADD COLUMN due_days    integer CHECK (due_days BETWEEN 0 AND 365),
    ADD COLUMN due_time    time,
    ADD COLUMN next_number integer NOT NULL DEFAULT 1;

-- until now the due date came from the template's "due in N days", at the time the card was made
UPDATE card_recurrences r SET due_days = t.due_in_days, due_time = r.at_time
  FROM card_templates t WHERE t.id = r.template_id AND t.due_in_days IS NOT NULL AND t.due_in_days BETWEEN 0 AND 365;
