-- Bin columns: cards left in one with no activity for the board's chosen time are archived or deleted
-- automatically. The board chooses what happens and after how long; any column can be marked as a bin.
ALTER TABLE lists ADD COLUMN is_bin boolean NOT NULL DEFAULT false;
-- when the column became a bin: cards already in it get the full time from then, so marking an old column
-- as a bin never clears it out at once
ALTER TABLE lists ADD COLUMN bin_since timestamptz;
ALTER TABLE boards
    ADD COLUMN bin_action text NOT NULL DEFAULT 'archive' CHECK (bin_action IN ('archive', 'delete')),
    ADD COLUMN bin_days int NOT NULL DEFAULT 30 CHECK (bin_days BETWEEN 1 AND 365);
-- the cleanup job looks only at bin columns
CREATE INDEX lists_bin_idx ON lists (board_id) WHERE is_bin AND archived_at IS NULL;

-- New permission "archive.view": see the board's archive and open archived cards (read-only). Every member
-- could already list the archive, so every role keeps that.
UPDATE board_roles SET permissions = array_append(permissions, 'archive.view')
WHERE NOT ('archive.view' = ANY(permissions));
