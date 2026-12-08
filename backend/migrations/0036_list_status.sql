-- A column can be linked to a status: a card moved into the column gets the status, and a card given the status
-- moves to the column. Deleting the status removes the link; deleting the column removes it with the column.
ALTER TABLE lists ADD COLUMN status_id uuid REFERENCES board_statuses(id) ON DELETE SET NULL;
