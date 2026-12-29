-- Passkeys (WebAuthn): sign in with a fingerprint, face or device PIN instead of a password.
CREATE TABLE passkeys (
    id              uuid PRIMARY KEY,
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- what the authenticator calls this credential; unique across all accounts
    credential_id   bytea NOT NULL UNIQUE,
    -- the public key as an uncompressed SEC1 point (P-256, 65 bytes); the private key never leaves the device
    public_key      bytea NOT NULL,
    -- the authenticator's counter: a passkey that goes backwards was copied. Synced passkeys stay at 0.
    sign_count      bigint NOT NULL DEFAULT 0,
    name            text NOT NULL,
    -- the site address (host) it was made for; it only works there
    rp_id           text NOT NULL,
    -- can the passkey sync between the person's devices (iCloud Keychain, Google Password Manager, a password manager)
    backup_eligible boolean NOT NULL DEFAULT false,
    created_at      timestamptz NOT NULL DEFAULT now(),
    last_used_at    timestamptz
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- One-time challenges for the two steps of adding a passkey and of signing in with one. A challenge is used once
-- (taken with DELETE ... RETURNING) and expires after 5 minutes.
CREATE TABLE webauthn_challenges (
    id         uuid PRIMARY KEY,
    challenge  bytea NOT NULL,
    purpose    text NOT NULL CHECK (purpose IN ('register', 'login')),
    -- the account adding a passkey; null for sign-in (the passkey says who it is)
    user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
    origin     text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX webauthn_challenges_expires ON webauthn_challenges (expires_at);
