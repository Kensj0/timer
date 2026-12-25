-- När raden senast kom in till servern (sätts av databasen). Synken hämtar på den.
ALTER TABLE logs ADD COLUMN synced_at INTEGER NOT NULL DEFAULT 0;
UPDATE logs SET synced_at = CAST(unixepoch('subsec')*1000 AS INTEGER);
CREATE INDEX IF NOT EXISTS logs_synced ON logs(synced_at);
