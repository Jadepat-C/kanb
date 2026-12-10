-- Timesheet permissions get their own group. Existing roles keep what they could do before:
--   time.view     see everyone's time entries (everyone could)       -> every role
--   time.estimate set a card's estimate (was "Edit card content")    -> roles with cards.edit
--   time.manage   fix or delete anyone's entries (was board.manage)  -> roles with board.manage
UPDATE board_roles SET permissions = array_append(permissions, 'time.view')
WHERE NOT ('time.view' = ANY(permissions));
UPDATE board_roles SET permissions = array_append(permissions, 'time.estimate')
WHERE 'cards.edit' = ANY(permissions) AND NOT ('time.estimate' = ANY(permissions));
UPDATE board_roles SET permissions = array_append(permissions, 'time.manage')
WHERE 'board.manage' = ANY(permissions) AND NOT ('time.manage' = ANY(permissions));
