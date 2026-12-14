-- Up Migration

-- timestamptz(3) is used everywhere: it matches JavaScript's millisecond precision, so a
-- timestamp survives a round trip through a pagination cursor unchanged.

CREATE TABLE projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);

-- Keyset pagination of the admin project list.
CREATE INDEX projects_created_at_idx ON projects (created_at DESC, id DESC);

CREATE TABLE api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  -- The first characters of the key, kept so that people can tell keys apart.
  display_prefix text NOT NULL,
  -- SHA-256 of the full key. The unique index also serves the lookup on every request.
  key_hash     bytea NOT NULL UNIQUE CHECK (octet_length(key_hash) = 32),
  created_at   timestamptz(3) NOT NULL DEFAULT now(),
  last_used_at timestamptz(3),
  revoked_at   timestamptz(3)
);

-- Keyset pagination of one project's keys.
CREATE INDEX api_keys_project_created_at_idx ON api_keys (project_id, created_at DESC, id DESC);
