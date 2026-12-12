-- Customisable Analytics: a board's shared dashboard (user_id NULL) and each person's own charts.
-- `items` is the validated list of charts in display order (see backend/src/analytics_custom.rs).
-- A board without a shared row shows the built-in layout, so nothing changes until someone customises it.
CREATE TABLE analytics_dashboards (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    board_id   uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
    items      jsonb NOT NULL DEFAULT '[]',
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX analytics_dashboards_board_idx ON analytics_dashboards (board_id) WHERE user_id IS NULL;
CREATE UNIQUE INDEX analytics_dashboards_user_idx ON analytics_dashboards (board_id, user_id) WHERE user_id IS NOT NULL;

-- New permission "analytics.manage" (arrange the shared dashboard): roles that can manage the board get it.
UPDATE board_roles SET permissions = array_append(permissions, 'analytics.manage')
WHERE 'board.manage' = ANY(permissions) AND NOT ('analytics.manage' = ANY(permissions));
