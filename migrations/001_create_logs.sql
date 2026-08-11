CREATE TYPE log_level AS ENUM ('debug', 'info', 'warn', 'error');

CREATE TABLE logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    timestamp TIMESTAMPTZ NOT NULL,
    level log_level NOT NULL,
    service TEXT NOT NULL CHECK (char_length(service) > 0),
    message TEXT NOT NULL CHECK (char_length(message) > 0),
    attributes JSONB NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(attributes) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Default listing and cursor pagination: timestamp DESC, id DESC.
CREATE INDEX logs_timestamp_id_idx ON logs (timestamp DESC, id DESC);
