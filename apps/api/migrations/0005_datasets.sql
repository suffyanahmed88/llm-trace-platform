-- Up Migration

-- The ID is chosen by the client, like the ID of a trace. A dataset always has a version, because
-- publishing the first version is what creates it.
CREATE TABLE datasets (
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  id         text COLLATE "C" NOT NULL CHECK (char_length(id) BETWEEN 1 AND 64),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, id)
);

CREATE INDEX datasets_created_at_idx ON datasets (project_id, created_at DESC, id DESC);

-- A version is a complete copy of its items. Items that did not change are stored again, which
-- costs space but keeps a version readable without its history.
CREATE TABLE dataset_versions (
  project_id   uuid NOT NULL,
  dataset_id   text COLLATE "C" NOT NULL,
  version      integer NOT NULL CHECK (version >= 1),
  description  text,
  item_count   integer NOT NULL CHECK (item_count BETWEEN 1 AND 1000),
  -- SHA-256 over the items in order. Publishing the same content again creates no new version.
  content_hash bytea NOT NULL CHECK (octet_length(content_hash) = 32),
  created_at   timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, dataset_id, version),
  CONSTRAINT dataset_versions_dataset_fk
    FOREIGN KEY (project_id, dataset_id) REFERENCES datasets (project_id, id) ON DELETE CASCADE
);

CREATE TABLE dataset_items (
  project_id      uuid NOT NULL,
  dataset_id      text COLLATE "C" NOT NULL,
  version         integer NOT NULL,
  key             text COLLATE "C" NOT NULL CHECK (char_length(key) BETWEEN 1 AND 64),
  position        integer NOT NULL CHECK (position BETWEEN 0 AND 999),
  input           jsonb NOT NULL,
  -- NULL means that the item has no expected output.
  expected        jsonb,
  metadata        jsonb,
  -- Where the item came from. Not a foreign key: the item outlives the trace.
  source_trace_id text COLLATE "C",
  source_span_id  text COLLATE "C",
  content_hash    bytea NOT NULL CHECK (octet_length(content_hash) = 32),
  PRIMARY KEY (project_id, dataset_id, version, key),
  UNIQUE (project_id, dataset_id, version, position),
  CONSTRAINT dataset_items_version_fk
    FOREIGN KEY (project_id, dataset_id, version)
    REFERENCES dataset_versions (project_id, dataset_id, version) ON DELETE CASCADE,
  CONSTRAINT dataset_items_source CHECK ((source_trace_id IS NULL) = (source_span_id IS NULL))
);

-- Evaluation results refer to a version, so changing one would silently change their meaning.
CREATE FUNCTION reject_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END
$$;

CREATE TRIGGER dataset_versions_immutable BEFORE UPDATE ON dataset_versions
  FOR EACH ROW EXECUTE FUNCTION reject_update();
CREATE TRIGGER dataset_items_immutable BEFORE UPDATE ON dataset_items
  FOR EACH ROW EXECUTE FUNCTION reject_update();
