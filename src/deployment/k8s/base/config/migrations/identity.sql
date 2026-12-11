-- One-shot schema for identity-service (NFR-06).
-- Roles and schema come from postgres init. Seed rows live in src/initial-state.

CREATE TABLE IF NOT EXISTS identity.accounts (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL
);
GRANT ALL ON identity.accounts TO identity;
