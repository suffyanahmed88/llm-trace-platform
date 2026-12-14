-- Up Migration

-- IDs come from clients, so they are only unique within a project: project_id leads every key.
-- They use the "C" collation because pagination compares them and the order must not depend on
-- the server's locale.

CREATE TABLE traces (
  project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  id          text COLLATE "C" NOT NULL CHECK (char_length(id) BETWEEN 1 AND 64),
  -- The highest client version applied so far. 0 marks a placeholder that was created because a
  -- span arrived before its trace.
  version     integer NOT NULL CHECK (version >= 0),
  name        text,
  environment text,
  user_id     text,
  session_id  text,
  metadata    jsonb,
  started_at  timestamptz(3) NOT NULL,
  ended_at    timestamptz(3),
  created_at  timestamptz(3) NOT NULL DEFAULT now(),
  updated_at  timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, id),
  CONSTRAINT traces_time_order CHECK (ended_at >= started_at)
);

-- The trace list: one project, newest first, keyset pagination.
CREATE INDEX traces_started_at_idx ON traces (project_id, started_at DESC, id DESC);

-- The same list filtered to one session or one user. These filters are selective, so walking
-- traces_started_at_idx and discarding rows would be slow.
CREATE INDEX traces_session_idx ON traces (project_id, session_id, started_at DESC, id DESC)
  WHERE session_id IS NOT NULL;
CREATE INDEX traces_user_idx ON traces (project_id, user_id, started_at DESC, id DESC)
  WHERE user_id IS NOT NULL;

CREATE TABLE spans (
  project_id     uuid NOT NULL,
  trace_id       text COLLATE "C" NOT NULL,
  id             text COLLATE "C" NOT NULL CHECK (char_length(id) BETWEEN 1 AND 64),
  version        integer NOT NULL CHECK (version >= 1),
  -- Not a foreign key: a child may arrive before its parent.
  parent_span_id text COLLATE "C",
  type           text NOT NULL CHECK (type IN ('llm', 'tool', 'retrieval', 'generic')),
  name           text NOT NULL,
  status         text NOT NULL CHECK (status IN ('ok', 'error')),
  status_message text,
  started_at     timestamptz(3) NOT NULL,
  ended_at       timestamptz(3),
  duration_ms    double precision
    GENERATED ALWAYS AS (extract(epoch FROM ended_at - started_at) * 1000) STORED,
  model          text,
  input_tokens   integer CHECK (input_tokens >= 0),
  output_tokens  integer CHECK (output_tokens >= 0),
  -- NULL means unknown: no price for the model, or incomplete token counts.
  cost_usd       numeric(20, 10) CHECK (cost_usd >= 0),
  -- The price version the cost was calculated from.
  price_id       uuid REFERENCES model_prices (id),
  input          jsonb,
  output         jsonb,
  metadata       jsonb,
  created_at     timestamptz(3) NOT NULL DEFAULT now(),
  updated_at     timestamptz(3) NOT NULL DEFAULT now(),
  -- Also serves the trace detail and the per-trace totals in the trace list.
  PRIMARY KEY (project_id, trace_id, id),
  -- Includes project_id, so a span cannot be attached to another project's trace.
  CONSTRAINT spans_trace_fk
    FOREIGN KEY (project_id, trace_id) REFERENCES traces (project_id, id) ON DELETE CASCADE,
  CONSTRAINT spans_time_order CHECK (ended_at >= started_at),
  CONSTRAINT spans_cost_has_price CHECK ((cost_usd IS NULL) = (price_id IS NULL)),
  CONSTRAINT spans_llm_fields
    CHECK (type = 'llm' OR num_nonnulls(model, input_tokens, output_tokens, cost_usd) = 0)
);

-- LLM metrics: a time range of one project's LLM spans.
CREATE INDEX spans_llm_started_at_idx ON spans (project_id, started_at) WHERE type = 'llm';
