-- Loggar från Timer (appen och Order & Offert delar samma tabell)
CREATE TABLE IF NOT EXISTS logs (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL,            -- resa | arbete | annat
  start_ts    TEXT NOT NULL,            -- ISO-tid
  end_ts      TEXT,
  start_lat   REAL, start_lng REAL,
  end_lat     REAL, end_lng   REAL,
  start_addr  TEXT, end_addr  TEXT,
  route_km    REAL, route_min INTEGER,
  route       TEXT,                     -- JSON [[lat,lng],...]
  note        TEXT,
  order_id    TEXT, order_no TEXT,
  row_ref     TEXT,                     -- JSON {kind,id}
  source      TEXT,                     -- app | artefakt
  deleted     INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL          -- ms, senaste ändring vinner
);
CREATE INDEX IF NOT EXISTS logs_updated ON logs(updated_at);

-- Pågående timer (en rad: k = 'active')
CREATE TABLE IF NOT EXISTS kv (
  k          TEXT PRIMARY KEY,
  v          TEXT,
  updated_at INTEGER NOT NULL
);
