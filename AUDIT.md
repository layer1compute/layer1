# Auditing the Layer 1 ledger

This document explains how a person or an agent can check Layer 1's ledger end to end, using only the public endpoints and the Bittensor chain. It covers what each endpoint returns, the rules that turn obligations into weights, and how to match each step to on-chain data.

The quick check is [`audit/verify.mjs`](audit/verify.mjs): `node audit/verify.mjs` recomputes every amount and weight from the public data and reports any mismatch.

## 1. The system in one paragraph

Every obligation Layer 1 has is a USD amount owed to a hotkey: GPU contracts, node providers on the open tier, and expenses. The validator runs every 5 minutes. Each epoch it records the alpha each hotkey received as miner incentive and values it in USD. About once an hour it sets weights so that miner emission repays what is owed: contracts first, then node providers, then expenses. The remainder is weighted to the owner UID (UID 0), and the chain burns it. Layer 1's gamma purchases and burns are also recorded in the ledger.

## 2. Addresses and constants

| Item | Value |
|---|---|
| Subnet | netuid 135 (Bittensor mainnet, Finney) |
| Validator hotkey, subnet owner hotkey, UID 0 | `5GTD2bKmmHyGHSfpDzRcqxo3qajnVJ5hRX4F2rMei1UAQ8hd` |
| Subnet owner coldkey (owns UID 0) | `5Ec7H7V5kd6fsUBYdeiBtmtGvRHVedpSstyadeSdtkHKaXLM` |
| Treasury hotkey (role `treasury`, the remainder row) | `5E4M1m9gboyzjK3jr1LZ7NcBApFiWDrpnxCbBN4C5k5kCujC` |
| Treasury coldkey | `5Cwe3sVicsJ7opGVZQF2FheHt85erekMoE16nSa8KPFsdbTb` |
| Expense hotkey / coldkey | `5CoemHKrDcWGJF15KqLkm3MxQDWyCZbBrP6zhnng5zeZdYvg` / `5H9efLa2uF7iqjsBDBaqLXq2SeYBfs9pEvqqU6ey9ZDsXkc9` |
| Contract hotkey / coldkey (contracts 1 and 2) | `5Fed7xsuF6rgastrwcsruftDddyFN8b7iCar65aBowrwsqTH` / `5G3z6BPo3T6KfeMuZkR3crR9kEfvXLpG6gZLiRnrpknU5xVL` |
| "Layer 1 holdings" (gamma buyer label) | coldkey `5FHF9pPH3nGujWURaUQhqzUvAXFuUxt3q3FAENTsckTmbamj` |
| Layer 1 revenue (gamma buyer: node payouts) | coldkey `5CZpLurC2JFEFQtGGadkWuU6qerjqAVU8bbd8CUwvp5bdEzu` |
| `CATCHUP_DAYS` | 1: weights aim to repay what is owed within one day |
| Weights interval | at least 300 blocks (about an hour) and the chain's rate limit + 1 |
| Payable caps | contract hotkey: $52,560/month / 30.4375 x 2 = $3,453.65 per day, twice the contract's daily rate so that a day of arrears can be repaid in a day; expense hotkey: $10,000 per day; node providers: none |
| Open tier | $5 per B300 GPU-hour, 8x B300 nodes only, 60-minute periods, 6-hour ramp. The values in force are `ramp_hours` and `period_minutes` in `/api/open/status`. |
| Price | gamma mark (TAO per alpha) x TAO/USD oracle |

## 3. Public endpoints

All are GET, need no key, and return `access-control-allow-origin: *`.

| Endpoint | What it is |
|---|---|
| `https://layer1compute.com/api/ledger` | The whole ledger as JSON (cached 30 s) |
| `https://layer1compute.com/api/open/status[?hotkey=<ss58>]` | Node providers: nodes, uptime, earned, paid, owed |
| `https://layer1compute.com/ledger` | The same ledger as a page |
| `https://layer1compute.com/llms.txt` | Background on Layer 1 for agents |

### 3.1 `/api/ledger`

| Field | Contents |
|---|---|
| `generated_at` | Time of the response. All accruals are computed at this moment. |
| `netuid` | 135 |
| `inputs` | The latest epoch reading: `block` (epoch block), `received_at`, `miner_alpha_per_day`, `moving_price_tao`, `tao_usd`, `alpha_usd` (= price x TAO/USD), `budget_usd_day` (= `miner_alpha_per_day` x `alpha_usd`). `moving_price_tao` holds the gamma mark, despite its name. |
| `weights[]` | The weights the ledger implies now, before the payable guard: `hotkey`, `role` (`contract`, `open`, `expense`, `treasury`), `owed_usd`, `frac`, `u16`. The `treasury` row is the remainder; on chain it is weighted to UID 0 and burned. |
| `hotkeys[]` | Each watched hotkey with its `role` and lifetime `delivered_usd` and `delivered_alpha`. |
| `obligations[]` | Every contract and expense: `id, kind, stage, hotkey, title, counterparty, category, usd_monthly, usd_amount, gpus, usd_gpu_hour, term_months, term_days, start_date, end_date, memo, doc_url, doc_sha256, status, void_reason, created_at, voided_at`, plus computed `accrued, paid, owed`, `payees[{hotkey, share, paid, owed}]` and `stages[{obligation_id, stage, effective, note}]`. |
| `gamma_purchases[]` | Every gamma mint on subnet 135: `id, date, gamma, tao, usd, buyer, extrinsic, memo`. |
| `burns[]` | Alpha burned, one row per day and kind: `id, date, alpha, method, extrinsic, memo`. See 4.7. |
| `reports[]` | The last 48 epoch readings: `block, received_at, miner_alpha_per_day, moving_price_tao, tao_usd`. |
| `validator_runs[]` | The last 20 validator log entries: `at, block, action, ok, detail` (a JSON string). See 3.3. |

### 3.2 `/api/open/status`

`rate`, `ramp_hours`, `period_minutes`, `pay` (`"on"` since 2026-12-23 16:05 UTC), `slots` (`{total, used, open}`: live nodes against the node limit), and `providers[]`, each with `hotkey, earned_usd, paid_usd, paid_alpha, owed_usd, forfeit_usd` and `nodes[{id, gpu_model, gpus, state, reason, run, breaks}]`. `run` is `null` or `{since, uptime_hours, weight}`. [providers/PROVIDERS.md](providers/PROVIDERS.md) explains each field and node state.

### 3.3 `validator_runs` actions

| `action` | `detail` |
|---|---|
| `report` | One epoch: `{epoch, missed_epochs, deliveries[{hotkey, obligation_id, alpha}], burned_alpha, moving_price_tao, tao_usd}`. `block` is the finalized block the validator read. |
| `weights` | One `set_weights` call: `{dests, weights, sink, unpaid, budget_usd_day, miner_alpha_per_day, moving_price_tao, tao_usd, shares, since_last, n, tx, block_hash}` (the inputs from 2026-12-23 on), plus `blocked`, `capped` or `fallback` when the guard acted. `block` is the block the weights were computed at; the call itself is in `block_hash`, a few blocks later. `sink: "burn_uid"` means the remainder went to UID 0. `since_last` is the number of blocks since the validator's previous weights; `n` is the number of UIDs on the subnet. |
| `open-dry-run` | Before node-provider pay went on (until 2026-12-23), logged with each weights run at the same `block`: `providers`, `owed_usd`, `budget_usd_day` (the budget that weights run used, 4.2) and the share each tier would get with node-provider pay on. |
| `gamma` | One gamma mint read from the chain, with the alpha it burned. |
| `burn` | One treasury burn. |

## 4. The rules

The code for sections 4.1 to 4.4 is [`audit/src/ledger.ts`](audit/src/ledger.ts), the same file the validator runs. It has no imports and no I/O.

### 4.1 Obligations: accrued, paid, owed

- **Contract.** Accrues `usd_monthly x days / 30.4375`, from `start_date` to the earlier of now and `end_date`, with dates at 00:00 UTC. Only stages `active` and `complete` accrue; `sourcing` and `signed` accrue nothing. A contract priced per GPU-hour has `usd_monthly = usd_gpu_hour x gpus x 730`. The end date is the start plus `term_days`, or plus `term_months` on the same day of the month.
- **Expense.** `usd_amount` is owed in full from `start_date`. It is paid to the expense hotkey.
- **Void.** `status: "void"` accrues nothing and has no claim.
- **Paid** is the USD value of everything delivered under the obligation, to any hotkey.
- **Owed** = accrued - paid. It is negative when over-paid.
- **Payees.** A contract may pay several hotkeys. Shares are relative (60/40 is the same as 3/2). Each payee's claim is `max(0, share x accrued - paid to that hotkey)`, scaled down so the claims never add up to more than the obligation's owed.

### 4.2 Price and budget

The validator reads the chain at the finalized head:

- `price_tao = min(SubnetGammaPrice / 2^64, SubnetTAO / SubnetAlphaIn)`, the gamma mark.
- `tao_usd = TaoUsdPrice.accepted / 1e9`, the chain's TAO/USD oracle.
- `miner_alpha_per_day` has two sources:
  - the **schedule estimate**, `SubnetAlphaOutEmission / 1e9 x 7200 x SubnetEmissionWeights[4] / 2^64`, read at the block of each run;
  - the **measured** value, the epoch's miner incentive (4.3) x 7200 / (Tempo + 1), computed on the run that first sees a new epoch.
- `budget_usd_day = miner_alpha_per_day x price_tao x tao_usd`: the USD value of a day of miner emission.

The weights step (4.4) uses the schedule estimate, unless a new epoch was measured in the same run; weights and epochs run on different cadences, so this is rare. The price is read at the weights block. `inputs` and `weights[]` in `/api/ledger` use the measured value and the price of the latest epoch. The two estimates differ by a few percent (on 2026-12-23: 2,952 alpha/day from the schedule, 3,071 measured).

### 4.3 Epochs and deliveries

When `LastMechansimStepBlock(135)` (the chain's spelling) shows a new epoch, the validator:

1. Reads `Emission`, `Incentive` and `ValidatorPermit` for netuid 135 and computes each UID's miner incentive (`minerIncentive`): a UID with no incentive share gets 0; a UID with incentive and no validator permit counts its whole emission; a UID with a permit gets its incentive share, scaled from the UIDs measured directly. Amounts under 100 rao count as 0.
2. Credits each watched hotkey's incentive: the treasury to obligation 0, node providers to obligation -1, and any other hotkey across its open claims in proportion to what each still wants (`splitDelivery`).
3. Values each delivery at `alpha x price_tao x tao_usd` at that epoch and stores it. If whole epochs were missed, each missed epoch counts as paying what this one did, and the report is logged with `ok = 0`.
4. Estimates the alpha weighted to UID 0, which the chain burns at the epoch, and adds it to that day's `burns` row with the memo "Burned by the chain at the epoch: miner emission weighted to the owner UID".

### 4.4 Weights and payout order

`computeWeights`:

1. For each hotkey with a claim: `frac = owed / CATCHUP_DAYS / budget_usd_day`.
2. Tiers in order: **contracts**, then **node providers** (open tier), then **expenses**. If a tier asks for more than what the earlier tiers left, it is scaled down to fit.
3. `u16 = floor(frac x 65535)`. The remainder row (`role: "treasury"`) gets `65535 - sum(u16)`.

A cheaper alpha raises the weight and a dearer one lowers it, so the USD paid follows what is owed.

### 4.5 Guard and UIDs

Before submitting, the validator applies `guardRows`:

- A contract or expense hotkey is paid only if it is in the payable registry (section 2) and its on-chain `Owner` is the registered coldkey. Its weight is capped at the daily cap / budget, with the budget of that weights run (4.2).
- A node-provider hotkey is paid only if its on-chain `Owner` is the coldkey it claimed with. There is no cap.
- Blocked or capped weight goes to the remainder. Any invalid result sends 100% to the remainder. What is owed stays owed and is paid later.

Then hotkeys map to UIDs. The remainder goes to UID 0 when `SubnetOwnerHotkey(135)` is the validator hotkey and `RecycleOrBurn(135)` is `Burn`; otherwise it goes to the treasury hotkey's UID. A payee that is not registered on the subnet sends its share to the remainder and is listed in `unpaid`. The call is `SubtensorModule.set_weights({netuid: 135, dests, weights, version_key: 0})`, signed by the validator hotkey.

### 4.6 Node providers (open tier)

Each 60-minute period of a live node is valued once: `ok x min(validated GPUs, registered GPUs) x $5 x 1 h x w(t)`, with `w(t) = min(1, (t / 6)^1.5)` and `t` the validated uptime of the current run at the start of the period. Periods are UTC clock hours. `owed = max(0, earned - paid - forfeited)`. Payments are deliveries under obligation -1, so they appear as `paid_usd` and `paid_alpha` in `/api/open/status` and as `delivered_usd` of a `role: "open"` hotkey in `/api/ledger`. Open-tier rows are in `weights[]` (role `open`). Node providers are paid from what contracts leave of the budget; if they are owed more than that, each is paid in proportion and the rest stays owed. A hotkey can be a contract payee and a node provider at once: it has a row in each tier, and each epoch the alpha it receives is split between its contract and obligation -1 in proportion to what each is owed (`splitDelivery` in `audit/src/ledger.ts`). Its `delivered_usd` in `/api/ledger` is then its contract payments plus its `paid_usd` in `/api/open/status`. Layer 1's own miner hotkey (UID 4) is in this position: it is contract 1's payee and provides a node on the open tier. [providers/PROVIDERS.md](providers/PROVIDERS.md) has the full rules.

### 4.7 Treasury burns and gamma purchases

- **Where the remainder went.** Until 2026-12-21 the remainder was weighted to the treasury hotkey and burned by treasury burns (`burns` rows 1 to 14). Since then it is weighted to UID 0 and burned by the chain (rows with no `extrinsic`). So the treasury hotkey's `delivered_alpha` in `hotkeys[]` should about equal the sum of the treasury-burn rows.
- **Treasury burn.** Whatever alpha the treasury coldkey holds on the treasury hotkey is burned at most every 6 hours, once there is at least 1 alpha: `Proxy.proxy(treasury coldkey, NonTransfer, SubtensorModule.burn_alpha(...))`, signed by the validator hotkey. Each UTC day has one row with the memo "Treasury burn by the validator (automatic)": `alpha` is the day's total and `extrinsic` is the hash of the day's last burn.
- **Chain burn.** One row per UTC day with the memo "Burned by the chain at the epoch": the sum of the 4.3 step 4 estimates.
- **Gamma purchases.** The validator reads every `SubtensorModule.GammaMinted` event on netuid 135 from finalized blocks and adds one row per mint: `gamma`, `tao`, `usd` (TAO x the oracle at that block), `buyer` (a label for known coldkeys, otherwise the coldkey) and `extrinsic` (the standard extrinsic hash, blake2-256 of the raw extrinsic). Every mint on the subnet appears, whoever bought. Buyers not listed in section 2 are outside parties.

## 5. Checking against the chain

Use any Substrate client (polkadot.js apps, `polkadot-api`, the Bittensor Python SDK) on a Finney archive node, for example `wss://archive.chain.opentensor.ai:443`.

1. **Ledger arithmetic.** Run `node audit/verify.mjs`. It recomputes accrued, owed, payee claims, the budget and the weights, and checks that each payee's `paid` adds up to its hotkey's `delivered_usd`.
2. **Weights on chain.** Take the latest `weights` entry in `validator_runs`. Open block `block_hash`, find the extrinsic with hash `tx` (`SubtensorModule.set_weights`, signed by the validator hotkey) and compare `dests` and `weights`. Or read `SubtensorModule.Weights(135, 0)` (the validator's row) and `LastUpdate(135)`. The chain may rescale the u16 values; the ratios hold.
3. **Weights against the ledger.** The `weights` entry was computed at its own `block`; `weights[]` in `/api/ledger` uses the latest epoch and the current time. They differ in three ways: the price move, the accrual since, and the source of `miner_alpha_per_day` (4.2: the weights use the schedule estimate). Each `weights` entry records the inputs it used: `budget_usd_day`, `miner_alpha_per_day`, `moving_price_tao`, `tao_usd` and `shares` (the share of the weights by role). To recompute an entry, take those inputs and the owed amounts at its `at` time. On 2026-12-23 this gives a contract weight of 8,703 / 65,535 = 0.1328 on chain, against 0.1287 in `weights[]`: most of the gap is the ratio 3,071 / 2,952 of the two `miner_alpha_per_day` sources, and the rest is accrual and price.
4. **UIDs.** Read `SubtensorModule.Keys(135, uid)` or `Uids(135, hotkey)` to map UIDs to hotkeys. UID 0 is the validator hotkey.
5. **Remainder burn.** Confirm `SubnetOwnerHotkey(135)` is the validator hotkey and `RecycleOrBurn(135)` is `Burn`. The chain emits no event for this burn, so the daily `burns` rows without an `extrinsic` are estimates. To check one epoch, read `Emission(135)`, `Incentive(135)` and `ValidatorPermit(135)` at its block and compute:

   ```
   miner_total = sum(Emission[u]) / sum(Incentive[u] / 65535), over UIDs u with Incentive > 0 and no permit
   burned      = Incentive[0] / 65535 x miner_total
   ```

   `Emission[0]` alone is not the burn: it also holds UID 0's validator dividends. Example, epoch 9,786,172: `Emission[4]` = 20.733 alpha, `Incentive` = [56709, 0, 0, 0, 8824], so burned = 20.733 x 56709 / 8824 = 133.24 alpha, as in the `report` entry. UIDs with emission and no incentive (for example UID 1) are other validators earning dividends, not miner payments.
6. **Deliveries.** At a `report` entry's `block`, read `Emission(135)`, `Incentive(135)`, `ValidatorPermit(135)` and `Keys`, apply 4.3 step 1, and compare with `deliveries`. Read the price inputs (4.2) at the same block and compare with `moving_price_tao` and `tao_usd`.
7. **Treasury burns.** The rows carry a date, not a block. For a row's `extrinsic`, look the hash up in a Bittensor explorer (or scan that UTC day's blocks) and check its `Proxy.ProxyExecuted` and `SubtensorModule.AlphaBurned` events. For the full day, sum the `AlphaBurned` events of all `Proxy.proxy` calls signed by the validator hotkey for the treasury coldkey on that date, and compare with `alpha`. Then check that the treasury hotkey's `delivered_alpha` about equals the sum of these rows (4.7).
8. **Gamma purchases.** For each row, find the transaction with hash `extrinsic` on that UTC date, the same way, and its `GammaMinted(netuid = 135, coldkey, hotkey, gamma, tao, alpha)` event. Check `buyer` against the coldkey.
9. **Payable registry.** Read `SubtensorModule.Owner(hotkey)` for each paid hotkey and compare with section 2. For a node provider, it must equal the coldkey in its claim.
10. **What a hotkey received.** Its miner incentive at each epoch is on chain as above, and its alpha stake under its owner coldkey can be read with `Alpha` or `TotalHotkeyAlpha` storage, or `btcli stake list`.

## 6. Notes

- Per-epoch deliveries are in the `report` entries among the last 20 `validator_runs` only, which hold the last few epochs. Lifetime totals are per hotkey (`hotkeys[]`) and per obligation and payee (`obligations[].payees[]`). A full history can be rebuilt from the chain with step 6 for each epoch.
- `CATCHUP_DAYS` is not in the API. It is 1, and it can be read back as `owed_usd / frac / budget_usd_day`.
- Section 2 gives the payable registry, caps and addresses as of 2026-12-23.
