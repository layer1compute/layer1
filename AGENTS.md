# Layer 1 (Bittensor subnet 135): notes for agents

> Layer 1 pays SN135 alpha to hotkeys it owes in USD: GPU contracts, node providers (8x B300, $5/GPU-hour), expenses. Its ledger is public and can be recomputed from public endpoints and chain data.

## Facts

- Chain: Bittensor mainnet (Finney), netuid 135. Null consensus: one validator sets weights.
- Validator = subnet owner hotkey = UID 0: `5GTD2bKmmHyGHSfpDzRcqxo3qajnVJ5hRX4F2rMei1UAQ8hd`, owned by coldkey `5Ec7H7V5kd6fsUBYdeiBtmtGvRHVedpSstyadeSdtkHKaXLM`.
- Treasury hotkey (remainder row in the API): `5E4M1m9gboyzjK3jr1LZ7NcBApFiWDrpnxCbBN4C5k5kCujC`. On chain the remainder is weighted to UID 0 and burned (`RecycleOrBurn(135) = Burn`).
- Expense hotkey: `5CoemHKrDcWGJF15KqLkm3MxQDWyCZbBrP6zhnng5zeZdYvg`. Contract hotkey: `5Fed7xsuF6rgastrwcsruftDddyFN8b7iCar65aBowrwsqTH`.
- Price: gamma mark `min(SubnetGammaPrice/2^64, SubnetTAO/SubnetAlphaIn)` TAO per alpha, x `TaoUsdPrice.accepted/1e9`. The API field `moving_price_tao` holds this gamma mark.
- Validator cron: every 5 minutes. Weights: at most every 300 blocks (about an hour).

## Rules

- Contract accrued = `usd_monthly x days(start_date -> min(now, end_date)) / 30.4375`, only in stage `active` or `complete`. Expense accrued = `usd_amount` from `start_date`. Void = 0.
- Owed = accrued - paid. Payee claim = `max(0, share x accrued - paid_to_payee)`, scaled so claims <= owed.
- Delivery: each epoch's miner incentive per hotkey, valued at `alpha x price_tao x tao_usd` at that epoch.
- Budget = `miner_alpha_per_day x price_tao x tao_usd`. The weights step uses the schedule estimate `SubnetAlphaOutEmission/1e9 x 7200 x SubnetEmissionWeights[4]/2^64` at its block; `/api/ledger` `inputs` and `weights[]` use the latest measured epoch (AUDIT.md 4.2).
- Weights: `frac = owed / 1 day / budget`; tiers contracts -> node providers -> expenses, each scaled to what is left; `u16 = floor(frac x 65535)`; remainder = `65535 - sum` -> UID 0, burned.
- Guard: contract/expense hotkeys must be in the payable registry with the right on-chain owner, capped per day; node providers must have the on-chain owner they claimed with. Blocked weight -> remainder, still owed.
- Node provider pay per 60-minute period (UTC clock hours, 12 checks each): `ok x GPUs x $5 x 1 h x min(1, t/6)` (linear ramp: full rate from 6 h of uptime, for as long as the node stays up), t = validated uptime of the run at the start of the period. Break -> ramp restarts, earnings kept. Tampering (foreign login, key or user; a reboot, GPU change or new host key not preceded by the node being seen offline) -> unpaid forfeited. Owed = earned - paid - forfeited. `pay: "on"` since 2026-12-23. `ramp_hours`/`period_minutes` in `/api/open/status` are the values in force. A contract payee may also provide nodes: its alpha is split between contract and open tier by what each is owed (UID 4 does this). Node limit: `slots {total, used, open}`; only a live node holds a slot; claims are refused while none is open; the first node accepted takes an open slot and other nodes being set up are removed. Unreached claims lapse after 1 h.

## Endpoints (GET, no auth, CORS *)

- `https://layer1compute.com/api/ledger`: `generated_at, netuid, inputs{block, received_at, miner_alpha_per_day, moving_price_tao, tao_usd, alpha_usd, budget_usd_day}, weights[{hotkey, role, owed_usd, frac, u16}], hotkeys[{hotkey, role, delivered_usd, delivered_alpha}], obligations[{..., accrued, paid, owed, payees[], stages[]}], gamma_purchases[], burns[], reports[] (48), validator_runs[] (20)`.
- `https://layer1compute.com/api/open/status[?hotkey=<ss58>]`: `rate, ramp_hours, period_minutes, pay, providers[{hotkey, earned_usd, paid_usd, paid_alpha, owed_usd, forfeit_usd, nodes[{id, gpu_model, gpus, state, reason, run{since, uptime_hours, weight}|null, breaks}]}]`.
- Node provider writes (signed by the hotkey, sr25519): `POST /api/open/claim`, `POST /api/open/leave`. Use `providers/l1-open.py`.
- Background: `https://layer1compute.com/llms.txt`.

## Tasks

- Audit the ledger: `node audit/verify.mjs` (Node 18+, no dependencies). Exit 0 = all recomputed values match. Then follow AUDIT.md section 5 for chain checks (weights tx and block hash in `validator_runs` action `weights`).
- Run the weight math tests: `cd audit && npm install && npm test`.
- Provide a node (full rules: providers/PROVIDERS.md):
  1. Check: 8x NVIDIA B300 (not GB300), Ubuntu 22.04 or 24.04 with a working NVIDIA driver, a public IPv4 the node itself uses, root SSH, inbound 8001, 2200 and 40000-40200, at least 3 TB free on local NVMe drives, nothing else running on it. `GET /api/open/status`: `slots.open` must be > 0.
  2. Claim, signed by the hotkey (needs `uv`): `./providers/l1-open.py claim --wallet W --hotkey H --ip <ipv4>`. It prints the node ID and one root command.
  3. Run that command on the node as root (it adds Layer 1's SSH key). That is the last time you touch the node.
  4. From here Layer 1 has custody. Its scripts and a Claude Code agent check the hardware is a real 8x B300 node, set it up and put it to work. Do not log in, change or inspect anything on it: any login, key or account that is not Layer 1's is a hard fail (the node is failed and unpaid pay is forfeited).
  5. Watch, read-only: `./providers/l1-open.py status --hotkey-ss58 <hk>` or `GET /api/open/status?hotkey=<hk>`. States: `claimed` -> `onboarding` -> `live` (earning; `run.weight` ramps 0 -> 1 over 6 h) or `removed` / `failed` with a `reason`. Pay arrives as SN135 alpha on the hotkey through the validator's weights; in `/api/ledger`, `hotkeys[]` with `role: "open"`.
  6. To stop: `./providers/l1-open.py leave --wallet W --hotkey H --node <id>`, then you may take the machine back. Leaving keeps everything earned.

## Files

- `README.md`: overview and value flow.
- `AUDIT.md`: endpoints, rules, chain checks.
- `providers/PROVIDERS.md`, `providers/l1-open.py`: node providers.
- `audit/verify.mjs`, `audit/src/ledger.ts`, `audit/test/ledger.test.ts`: checks and math.
