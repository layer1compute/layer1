-- Payments are tracked per obligation, and a contract can pay several hotkeys.
-- payees: who is paid under each obligation and with what share (relative; 60/40 = 3/2).
-- deliveries: each epoch's payment to a hotkey is credited to an obligation
-- (obligation_id 0 = not tied to one, e.g. the treasury's remainder).
CREATE TABLE payees (
  obligation_id INTEGER NOT NULL REFERENCES obligations(id),
  hotkey        TEXT NOT NULL,
  share         REAL NOT NULL CHECK (share > 0),
  PRIMARY KEY (obligation_id, hotkey)
);
INSERT INTO payees (obligation_id, hotkey, share) SELECT id, hotkey, 1 FROM obligations;

CREATE TABLE deliveries_new (
  block         INTEGER NOT NULL REFERENCES reports(block),
  hotkey        TEXT NOT NULL,
  obligation_id INTEGER NOT NULL DEFAULT 0,
  alpha         REAL NOT NULL,
  usd           REAL NOT NULL,
  PRIMARY KEY (block, hotkey, obligation_id)
);
-- Earlier rows had no obligation: credit them to the hotkey's oldest live obligation.
INSERT INTO deliveries_new (block, hotkey, obligation_id, alpha, usd)
SELECT d.block, d.hotkey,
  COALESCE((SELECT MIN(o.id) FROM obligations o WHERE o.hotkey = d.hotkey AND o.status = 'active'), 0),
  d.alpha, d.usd
FROM deliveries d;
DROP TABLE deliveries;
ALTER TABLE deliveries_new RENAME TO deliveries;
CREATE INDEX deliveries_hotkey ON deliveries(hotkey);
CREATE INDEX deliveries_obligation ON deliveries(obligation_id);
