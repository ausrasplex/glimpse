-- Keep the file key after entry deletion until the storage sweeper removes the JPEG.
-- Full media deletion already removes everything under the media prefix.
CREATE TABLE entry_posters (
  entry_id text PRIMARY KEY,
  media_id text NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  project_id text NOT NULL,
  start_at real NOT NULL,
  source text NOT NULL,
  file_key text NOT NULL UNIQUE,
  bytes bigint NOT NULL
);
CREATE INDEX entry_posters_media_idx ON entry_posters (media_id);
