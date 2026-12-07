-- Contract stages: sourcing -> signed -> active -> complete. Only active and complete
-- contracts accrue. A contract is created with its rate and term; start_date and end_date
-- are set when it goes active (end = start + term). Expenses have no stage.
-- SQLite can't alter CHECK constraints, so the table is rebuilt.
CREATE TABLE obligations_new (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL CHECK (kind IN ('contract', 'expense')),
  stage        TEXT CHECK (stage IN ('sourcing', 'signed', 'active', 'complete')),
  hotkey       TEXT NOT NULL,
  title        TEXT NOT NULL,
  counterparty TEXT,
  category     TEXT,
  usd_monthly  REAL,
  usd_amount   REAL,
  gpus         INTEGER,
  usd_gpu_hour REAL,
  term_months  INTEGER,
  start_date   TEXT,
  end_date     TEXT,
  memo         TEXT,
  doc_url      TEXT,
  doc_sha256   TEXT,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
  void_reason  TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  created_by   TEXT,
  voided_at    TEXT,
  voided_by    TEXT,
  CHECK ((kind = 'expense' AND usd_amount > 0 AND start_date IS NOT NULL AND stage IS NULL)
      OR (kind = 'contract' AND usd_monthly > 0 AND term_months > 0 AND stage IS NOT NULL
          AND (stage IN ('sourcing', 'signed') OR (start_date IS NOT NULL AND end_date IS NOT NULL))))
);

INSERT INTO obligations_new (id, kind, stage, hotkey, title, counterparty, category, usd_monthly, usd_amount,
  term_months, start_date, end_date, memo, doc_url, doc_sha256, status, void_reason, created_at, created_by, voided_at, voided_by)
SELECT id, kind,
  CASE WHEN kind = 'contract' THEN 'active' END,
  hotkey, title, counterparty, category, usd_monthly, usd_amount,
  CASE WHEN kind = 'contract' THEN
    MAX(1, CAST(ROUND((julianday(end_date) - julianday(start_date)) / 30.4375) AS INTEGER)) END,
  start_date, end_date, memo, doc_url, doc_sha256, status, void_reason, created_at, created_by, voided_at, voided_by
FROM obligations;

DROP TABLE obligations;
ALTER TABLE obligations_new RENAME TO obligations;

-- Public history of stage changes.
CREATE TABLE stage_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  obligation_id INTEGER NOT NULL REFERENCES obligations(id),
  stage         TEXT NOT NULL,
  effective     TEXT NOT NULL,
  at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  note          TEXT,
  by            TEXT
);
CREATE INDEX stage_log_obligation ON stage_log(obligation_id);
