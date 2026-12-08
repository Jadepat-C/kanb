-- Each card has an owner: whoever created it, until it's handed to another board member. "Only cards they created"
-- role limits, due reminders for unassigned cards and "my cards" notifications follow the owner.
ALTER TABLE cards ADD COLUMN owner_id uuid REFERENCES users(id) ON DELETE SET NULL;
UPDATE cards SET owner_id = created_by WHERE owner_id IS NULL;
CREATE INDEX cards_owner_idx ON cards (owner_id) WHERE archived_at IS NULL;

-- every way a card is made (app, API, import, templates, recurring, tutorial) starts it owned by its creator
CREATE FUNCTION cards_default_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.owner_id := COALESCE(NEW.owner_id, NEW.created_by);
    RETURN NEW;
END $$;
CREATE TRIGGER cards_default_owner BEFORE INSERT ON cards FOR EACH ROW EXECUTE FUNCTION cards_default_owner();
