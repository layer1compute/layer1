-- Ledger headline numbers: gamma purchased and alpha burned. Buybacks are replaced by these.
CREATE TABLE gamma_purchases (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,
  gamma      REAL NOT NULL,
  tao        REAL,
  usd        REAL,
  buyer      TEXT,
  extrinsic  TEXT,
  memo       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE TABLE burns (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,
  alpha      REAL NOT NULL,
  method     TEXT NOT NULL DEFAULT 'recycle' CHECK (method IN ('recycle', 'burn')),
  extrinsic  TEXT,
  memo       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
DROP TABLE buybacks;
