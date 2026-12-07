# Layer 1

Layer 1 is a Bittensor subnet for physical infrastructure. It creates GPU capacity by incentivizing participants to own and operate GPU assets for the subnet, and it offtakes that capacity for the network.

Website and public ledger: https://layer1compute.com

## How to take part

Nobody outside the Layer 1 team runs this code. There is no miner program and no validator software to install. The code is published so the ledger and the weights can be checked against https://layer1compute.com/ledger.

### GPU owners and operators (miners)

Participants are paid under a contract, not for running software.

1. Contact the team in the Layer 1 channel in the Bittensor Discord. It helps to say which hardware is of interest (B300 server or GB300 NVL72), whether you have colocation or want the managed service, and the contract length you have in mind.
2. Terms are agreed per contract: hardware, rate, length, SLA and collateral.
3. The contract names the hotkeys it pays, and the participant registers them on the subnet.
4. Once the contract is active, the validator's weights pay what it is owed out of miner emission, and every payment appears on the public ledger.

Registering a hotkey without a contract earns no miner emission.

### Validators

Layer 1 uses Null consensus. One validator, the subnet owner's, sets weights. Every other validator earns dividends in proportion to stake and sets no weights.

- Root validators with auto-parenting on need to do nothing.
- Any other validator registers a hotkey on the subnet and holds or attracts alpha stake.

### Stakers

Stake alpha to any registered hotkey. Dividends are paid in proportion to stake.

## How the ledger works

Every obligation is a USD amount owed to a hotkey.

- A contract accrues its monthly amount daily over its term, once it is active. It is paid to one or more hotkeys, each with a share of the contract.
- An expense is owed in full from its date and is paid to the expense hotkey.
- Each epoch the validator records the alpha each hotkey received, values it at the subnet's moving price times the chain's TAO/USD oracle, and credits it to a contract or expense.
- Owed = accrued − paid, tracked per contract. Changing a contract's payout hotkeys does not change what the contract has been paid. Weights repay what is owed out of miner emission, contracts before expenses. The treasury hotkey receives the remainder.

Contracts move through four stages: sourcing → signed → active → complete. Only active and complete contracts accrue.

Everything the ledger holds is public at `GET /api/ledger` and shown at https://layer1compute.com/ledger.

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

## Contact

The Layer 1 channel in the Bittensor Discord.
