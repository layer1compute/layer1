-- Obligations are append-only: records are created and voided, never edited or deleted,
-- so the public ledger is an audit trail.
CREATE TABLE obligations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL CHECK (kind IN ('contract', 'expense')),
  hotkey       TEXT NOT NULL,
  title        TEXT NOT NULL,
  counterparty TEXT,
  category     TEXT,
  usd_monthly  REAL,          -- contract
  usd_amount   REAL,          -- expense
  start_date   TEXT NOT NULL, -- YYYY-MM-DD; for an expense, the date it is owed
  end_date     TEXT,          -- contract term end
  memo         TEXT,
  doc_url      TEXT,
  doc_sha256   TEXT,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
  void_reason  TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  created_by   TEXT,
  voided_at    TEXT,
  voided_by    TEXT,
  CHECK ((kind = 'contract' AND usd_monthly > 0 AND end_date IS NOT NULL)
      OR (kind = 'expense' AND usd_amount > 0))
);

-- One row per epoch reported by the validator (signed).
CREATE TABLE reports (
  block               INTEGER PRIMARY KEY,
  received_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  miner_alpha_per_day REAL NOT NULL,
  moving_price_tao    REAL NOT NULL,
  tao_usd             REAL NOT NULL,
  raw                 TEXT NOT NULL
);

-- Alpha each hotkey received in that epoch, valued at the report's price.
CREATE TABLE deliveries (
  block  INTEGER NOT NULL REFERENCES reports(block),
  hotkey TEXT NOT NULL,
  alpha  REAL NOT NULL,
  usd    REAL NOT NULL,
  PRIMARY KEY (block, hotkey)
);
CREATE INDEX deliveries_hotkey ON deliveries(hotkey);

CREATE TABLE buybacks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,
  tao        REAL NOT NULL,
  alpha      REAL,
  extrinsic  TEXT,
  memo       TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  created_by TEXT
);
