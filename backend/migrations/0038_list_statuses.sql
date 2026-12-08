-- A column can be linked to several statuses, and a status to several columns (was one status per column).
-- Moving a card into a column with several statuses asks which one; giving a card a status that several columns
-- carry asks which column. Deleting a column or a status removes its links.
CREATE TABLE list_statuses (
    list_id uuid NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    status_id uuid NOT NULL REFERENCES board_statuses(id) ON DELETE CASCADE,
    PRIMARY KEY (list_id, status_id)
);
CREATE INDEX list_statuses_status_idx ON list_statuses (status_id);
INSERT INTO list_statuses (list_id, status_id) SELECT id, status_id FROM lists WHERE status_id IS NOT NULL;
ALTER TABLE lists DROP COLUMN status_id;
