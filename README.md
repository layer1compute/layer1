# Layer 1

Layer 1 is Bittensor subnet 135, a subnet for physical GPU infrastructure. It pays participants in SN135 alpha to own and operate GPU capacity for the subnet, and every obligation it pays is kept in a public ledger. This repository explains how to audit that ledger and how to add an 8x B300 node to the subnet.

Website: https://layer1compute.com · Ledger: https://layer1compute.com/ledger

## How value flows

1. Each epoch the chain emits alpha to subnet 135's miners.
2. One validator, Layer 1's, sets the weights (Null consensus). About once an hour it weights each hotkey to repay what it is owed in USD, over about a day, in this order:
   1. **Contracts**: GPU owners and operators under contract.
   2. **Node providers**: anyone with an 8x B300 node, paid $5 per GPU-hour.
   3. **Expenses**: Layer 1's operating costs.
   4. **Remainder**: weighted to the owner UID (UID 0). The chain burns it.
3. Each epoch the validator records the alpha each hotkey received, values it at the gamma mark times the chain's TAO/USD price, and subtracts it from what that hotkey is owed.
4. Gamma purchases on the subnet and all burns are recorded in the same ledger.

[AUDIT.md](AUDIT.md) gives the exact rules and how to check each step against the chain.

## Taking part

| Who | How |
|---|---|
| **Node providers** | Anyone with an 8x NVIDIA B300 node can add it, with no contract, and be paid $5 per GPU-hour ($40 an hour per node) after a 6-hour ramp. Register a hotkey on subnet 135, claim the node with one command, and add Layer 1's SSH key. Layer 1 validates the node, then puts it to use. The number of nodes accepted at once is limited: `slots` in `/api/open/status` shows how many are open, and the first node accepted takes an open slot. Pay is live and runs through the validator's weights. Guide: [providers/PROVIDERS.md](providers/PROVIDERS.md). |
| **GPU owners and operators under contract** | Larger deployments are paid under a contract. Contact the team in the Layer 1 channel of the Bittensor Discord (https://discord.gg/bittensor). |
| **Stakers and validators** | Stake alpha to any registered hotkey on subnet 135. Validators other than Layer 1's set no weights and earn dividends in proportion to stake. |

Registering a hotkey without a contract or a node earns no miner emission.

## Public data

| Endpoint | What it gives |
|---|---|
| `GET https://layer1compute.com/api/ledger` | Obligations, what each hotkey received, the current weights, gamma purchases, burns, epoch readings and the validator log |
| `GET https://layer1compute.com/api/open/status?hotkey=<ss58>` | A node provider's nodes, uptime, and earned, paid, owed and forfeited pay (omit `hotkey` for all providers) |
| `https://layer1compute.com/ledger` | The ledger as a page |
| `https://layer1compute.com/llms.txt` | Background on Layer 1 for agents |

## Repository

| Path | What it is |
|---|---|
| [AUDIT.md](AUDIT.md) | How to audit the ledger end to end: endpoints, rules, chain checks |
| [providers/PROVIDERS.md](providers/PROVIDERS.md) | How to add an 8x B300 node, how pay works, how to track it |
| [providers/l1-open.py](providers/l1-open.py) | Claim, leave and status script for node providers |
| [audit/verify.mjs](audit/verify.mjs) | Recomputes the live ledger and weights and flags mismatches (`node audit/verify.mjs`) |
| [audit/src/ledger.ts](audit/src/ledger.ts) | The validator's ledger and weight math, with tests (`cd audit && npm install && npm test`) |
| [AGENTS.md](AGENTS.md) | A compact version of this repository for AI agents |

## Contact

The Layer 1 channel in the Bittensor Discord. X: https://x.com/layer1compute
