BEGIN;
ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS order_limits jsonb;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS checkout jsonb;
CREATE TABLE IF NOT EXISTS request_windows (
  key text PRIMARY KEY,
  bucket integer NOT NULL,
  hits integer NOT NULL
);
CREATE INDEX IF NOT EXISTS request_windows_bucket_idx ON request_windows (bucket);
COMMIT;
