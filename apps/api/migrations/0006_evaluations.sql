-- Up Migration

CREATE TABLE evaluation_runs (
  project_id             uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  id                     text COLLATE "C" NOT NULL CHECK (char_length(id) BETWEEN 1 AND 64),
  dataset_id             text COLLATE "C" NOT NULL,
  dataset_version        integer NOT NULL,
  variant_name           text NOT NULL,
  variant_model          text,
  variant_prompt_version text,
  -- The scorers with their settings and versions, as they were when the run was created.
  scorers                jsonb NOT NULL,
  -- SHA-256 of the request that created the run, to recognise a repeated one.
  definition_hash        bytea NOT NULL CHECK (octet_length(definition_hash) = 32),
  -- open: accepts results. closed: complete, or as complete as it will get.
  state                  text NOT NULL DEFAULT 'open'
    CHECK (state IN ('open', 'closed', 'canceled')),
  judge_provider         text,
  judge_model            text,
  judge_budget_usd       numeric(20, 10) CHECK (judge_budget_usd >= 0),
  judge_cost_usd         numeric(20, 10) NOT NULL DEFAULT 0 CHECK (judge_cost_usd >= 0),
  -- Set aside before each judge call and given back when its real cost is known. A call without an
  -- answer may have been billed, so its amount stays here.
  judge_reserved_usd     numeric(20, 10) NOT NULL DEFAULT 0 CHECK (judge_reserved_usd >= 0),
  created_at             timestamptz(3) NOT NULL DEFAULT now(),
  finished_at            timestamptz(3),
  PRIMARY KEY (project_id, id),
  -- Target of the foreign key of the results.
  UNIQUE (project_id, id, dataset_id, dataset_version),
  CONSTRAINT evaluation_runs_version_fk
    FOREIGN KEY (project_id, dataset_id, dataset_version)
    REFERENCES dataset_versions (project_id, dataset_id, version) ON DELETE CASCADE,
  CONSTRAINT evaluation_runs_judge
    CHECK (num_nonnulls(judge_provider, judge_model, judge_budget_usd) IN (0, 3)),
  CONSTRAINT evaluation_runs_finished CHECK ((state = 'open') = (finished_at IS NULL))
);

CREATE INDEX evaluation_runs_created_at_idx
  ON evaluation_runs (project_id, created_at DESC, id DESC);
CREATE INDEX evaluation_runs_dataset_idx
  ON evaluation_runs (project_id, dataset_id, created_at DESC, id DESC);

CREATE TABLE evaluation_results (
  project_id      uuid NOT NULL,
  run_id          text COLLATE "C" NOT NULL,
  item_key        text COLLATE "C" NOT NULL,
  dataset_id      text COLLATE "C" NOT NULL,
  dataset_version integer NOT NULL,
  output          jsonb,
  -- Set if the variant failed. Such a result has no scores.
  error           text,
  -- Not a foreign key: the trace takes another way through the queue and can arrive later.
  trace_id        text COLLATE "C",
  span_count      integer CHECK (span_count >= 0),
  content_hash    bytea NOT NULL CHECK (octet_length(content_hash) = 32),
  created_at      timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, run_id, item_key),
  -- Together these two make sure that an item belongs to the dataset version of its run.
  CONSTRAINT evaluation_results_run_fk
    FOREIGN KEY (project_id, run_id, dataset_id, dataset_version)
    REFERENCES evaluation_runs (project_id, id, dataset_id, dataset_version) ON DELETE CASCADE,
  CONSTRAINT evaluation_results_item_fk
    FOREIGN KEY (project_id, dataset_id, dataset_version, item_key)
    REFERENCES dataset_items (project_id, dataset_id, version, key) ON DELETE CASCADE
);

-- One row for each result and scorer. Pending rows are the list of work of the workers.
CREATE TABLE evaluation_scores (
  project_id          uuid NOT NULL,
  run_id              text COLLATE "C" NOT NULL,
  item_key            text COLLATE "C" NOT NULL,
  scorer              text COLLATE "C" NOT NULL,
  is_judge            boolean NOT NULL,
  state               text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'scored', 'error', 'skipped')),
  value               double precision CHECK (value BETWEEN 0 AND 1),
  passed              boolean,
  -- Why there is no score.
  code                text,
  reason              text,
  -- A worker that takes a row moves due_at into the future. If the worker dies, the row becomes
  -- due again by itself.
  due_at              timestamptz(3) NOT NULL DEFAULT now(),
  attempts            integer NOT NULL DEFAULT 0,
  judge_input_tokens  bigint,
  judge_output_tokens bigint,
  judge_cost_usd      numeric(20, 10) CHECK (judge_cost_usd >= 0),
  scored_at           timestamptz(3),
  PRIMARY KEY (project_id, run_id, item_key, scorer),
  CONSTRAINT evaluation_scores_result_fk
    FOREIGN KEY (project_id, run_id, item_key)
    REFERENCES evaluation_results (project_id, run_id, item_key) ON DELETE CASCADE,
  -- An error or a skipped score can never look like a score of zero.
  CONSTRAINT evaluation_scores_value
    CHECK (num_nonnulls(value, passed) = CASE state WHEN 'scored' THEN 2 ELSE 0 END),
  CONSTRAINT evaluation_scores_code CHECK ((code IS NOT NULL) = (state IN ('error', 'skipped')))
);

-- Taking work of one run, and finding runs with work that is due.
CREATE INDEX evaluation_scores_pending_idx ON evaluation_scores (project_id, run_id, due_at)
  WHERE state = 'pending';
