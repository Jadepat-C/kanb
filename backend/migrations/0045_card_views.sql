-- "Recent cards": the cards each person opened last (one row per person and card, newest view wins).
-- Only the latest 50 per person are kept (trimmed whenever a card is opened); access is checked again when listing.
CREATE TABLE card_views (
    user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    card_id   uuid NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    board_id  uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    viewed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, card_id)
);
CREATE INDEX card_views_recent ON card_views (user_id, viewed_at DESC);
