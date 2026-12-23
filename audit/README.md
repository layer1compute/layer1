# audit

- `verify.mjs`: fetches `/api/ledger` and `/api/open/status`, recomputes every obligation, payee claim, the budget and the weights in payout order, and prints any mismatch. Plain Node 18+, no dependencies, GET requests only. `node verify.mjs`, or `node verify.mjs --file saved-ledger.json`.
- `src/ledger.ts`: the ledger and weight math the validator runs (accrual, payee claims, delivery split, miner incentive, tiered weights). No imports, no I/O.
- `test/ledger.test.ts`: its tests. `npm install && npm test`.

The rules are written out in [../AUDIT.md](../AUDIT.md).
