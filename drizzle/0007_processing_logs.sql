CREATE TABLE processing_logs (
  id text PRIMARY KEY,
  item text NOT NULL,
  activity text NOT NULL,
  status text NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  details jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX processing_logs_time ON processing_logs (started_at, id);
CREATE INDEX processing_logs_item ON processing_logs (item);
