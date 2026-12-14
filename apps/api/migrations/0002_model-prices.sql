-- Up Migration

-- Versioned and append-only: a price change is a new row with a later effective_from, so the
-- price behind any past cost can still be looked up.
CREATE TABLE model_prices (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model                 text COLLATE "C" NOT NULL CHECK (char_length(model) BETWEEN 1 AND 200),
  input_usd_per_million  numeric(14, 6) NOT NULL CHECK (input_usd_per_million >= 0),
  output_usd_per_million numeric(14, 6) NOT NULL CHECK (output_usd_per_million >= 0),
  effective_from        timestamptz(3) NOT NULL,
  created_at            timestamptz(3) NOT NULL DEFAULT now(),
  -- Also serves the lookup "latest price for this model at this time".
  UNIQUE (model, effective_from)
);

-- Keyset pagination of the admin price list.
CREATE INDEX model_prices_created_at_idx ON model_prices (created_at DESC, id DESC);
