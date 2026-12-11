-- Department roles: each department has roles with permissions ("dept.edit", "dept.members", "dept.boards"), managed on
-- the Department page. Every department gets a built-in "Department admin" role with all of them; nobody holds it until
-- a super admin gives it. People without a role are plain members.
CREATE TABLE department_roles (
    id uuid PRIMARY KEY,
    department_id uuid NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
    name text NOT NULL,
    permissions text[] NOT NULL DEFAULT '{}',
    -- the built-in admin role: every permission, can't be deleted
    is_admin boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX department_roles_name ON department_roles (department_id, lower(name));
CREATE UNIQUE INDEX department_roles_admin ON department_roles (department_id) WHERE is_admin;

ALTER TABLE users ADD COLUMN department_role_id uuid REFERENCES department_roles(id) ON DELETE SET NULL;

-- a role only means something inside its department: moving someone (or taking them out) drops it
CREATE FUNCTION users_drop_department_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.department_role_id := NULL;
    RETURN NEW;
END $$;
CREATE TRIGGER users_department_changed BEFORE UPDATE OF department_id ON users
    FOR EACH ROW WHEN (OLD.department_id IS DISTINCT FROM NEW.department_id) EXECUTE FUNCTION users_drop_department_role();

-- may people with "Manage members" add and remove people (off: only super admins do)
ALTER TABLE departments ADD COLUMN members_managed boolean NOT NULL DEFAULT false;

INSERT INTO department_roles (id, department_id, name, is_admin, permissions)
SELECT gen_random_uuid(), id, 'Department admin', true, '{dept.edit,dept.members,dept.boards}' FROM departments;
