CREATE TABLE validator_runs (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  block  INTEGER,
  action TEXT NOT NULL,
  ok     INTEGER NOT NULL,
  detail TEXT
);
CREATE INDEX validator_runs_at ON validator_runs(at);
