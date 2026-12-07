-- Board setting: who a new card is assigned to ({"enabled", "creator", "user_ids"}; '{}' = off).
ALTER TABLE boards ADD COLUMN auto_assign jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Card templates can assign people too.
ALTER TABLE card_templates ADD COLUMN assignee_ids uuid[] NOT NULL DEFAULT '{}';
