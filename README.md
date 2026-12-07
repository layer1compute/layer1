# Layer 1

Layer 1 is a Bittensor subnet for physical infrastructure. It creates GPU capacity by incentivizing participants to own and operate GPU assets for the subnet, and it offtakes that capacity for the network.

Website and public ledger: https://layer1compute.com

## What is in this repository

| Path | What it is |
|---|---|
| `subnet/worker/` | The Cloudflare Worker that runs the subnet: the validator, the ledger database and API, and the website. |
| `subnet/worker/src/validator.ts` | The validator. It runs every 5 minutes, records each epoch, and sets weights. |
| `subnet/worker/src/ledger.ts` | The ledger math: what each hotkey is owed and the weights that repay it. |
| `subnet/worker/migrations/` | The D1 (SQLite) schema. |
| `subnet/worker/pages/` | The ledger page served at `/ledger`. |
| `subnet/admin.mjs` | Command-line tool the subnet operator uses to record contracts, expenses, gamma purchases and burns. |
| `site/` | Source of the landing page. |
| `visuals/` | Illustrations and brand files used by the site. |

## How the ledger works

Every obligation is a USD amount owed to a hotkey.

- A contract accrues its monthly amount daily over its term, once it is active. It is paid to one or more hotkeys, each with a share of the contract.
- An expense is owed in full from its date and is paid to the expense hotkey.
- Each epoch the validator records the alpha each hotkey received, values it at the subnet's moving price times the chain's TAO/USD oracle, and credits it to a contract or expense.
- Owed = accrued − paid, tracked per contract. Changing a contract's payout hotkeys does not change what the contract has been paid. Weights repay what is owed out of miner emission, contracts before expenses. The treasury hotkey receives the remainder.

Contracts move through four stages: sourcing → signed → active → complete. Only active and complete contracts accrue.

Everything the ledger holds is public at `GET /api/ledger` and shown at https://layer1compute.com/ledger.

## Running it

From `subnet/worker/`:

```sh
npm install
npm test                    # ledger math tests
sh build.sh                 # builds public/ from site/ and pages/
npx wrangler dev --local    # local Worker; put secrets in .dev.vars
```

The Worker needs two secrets, `ADMIN_TOKEN` and `VALIDATOR_HOTKEY_SEED`. Neither is in this repository. The validator stays idle until `NETUID` is set in `wrangler.jsonc`, and it only logs what it would do until `SET_WEIGHTS` is `"1"`.

## Contact

The Layer 1 channel in the Bittensor Discord.
