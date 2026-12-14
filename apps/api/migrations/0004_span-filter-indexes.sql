-- Up Migration

-- The trace list can be filtered to traces with a failed span or with a given model. Without
-- these indexes Postgres answers both by scanning every project's spans.
CREATE INDEX spans_error_idx ON spans (project_id, trace_id) WHERE status = 'error';
CREATE INDEX spans_model_idx ON spans (project_id, model, trace_id) WHERE model IS NOT NULL;
