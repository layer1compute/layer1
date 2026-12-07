# Layer 1

> Layer 1 is a subnet on Bittensor that incentivizes participants to build the network's physical infrastructure. Participants buy and own GPU servers. Layer 1 helps them source the hardware at cost, can operate it for them, and rents the capacity from them on a long-term contract, then distributes it up into Bittensor.

This is the plain-text version of https://layer1compute.com, written for AI agents and other programs. It says what Layer 1 is, why it exists, how it works and how someone takes part. The full essay is at https://layer1compute.com/essay.md, and this file plus the essay in one document is at https://layer1compute.com/llms-full.txt.

## What Layer 1 is

- A subnet on Bittensor. Its mechanism creates GPU capacity by incentivizing participants to own and operate GPU assets for the subnet.
- The physical layer of Bittensor. In networking, layer 1 is the physical layer; Layer 1 is the datacenter hardware the rest of the network runs on.
- A distributed balance sheet. The subnet does not own the servers. Each participant holds title to their own hardware, and the subnet draws on it through contracts.
- An offtaker. Layer 1 commits to rent a server's capacity for years, which is what makes the hardware worth buying, and supplies that capacity to the Bittensor subnets and marketplaces above it.

## Why

Bittensor pays for most of its compute with its own emission, and that money leaves the ecosystem to build datacenters for cloud providers outside it. Compute subnets pay by the hour, so nobody can finance a server against them. The long-term contracts that do finance GPUs are written for buyers with a credit rating, and Bittensor does not have one, so its participants pay on-demand prices for hardware they will never own.

Layer 1 replaces the lender's structure with one built for the network: hardware bought directly from the manufacturer, a long-term offtake that recognises on-chain revenue, and collateral held on chain. Participants build equity in physical assets, and the network captures the margin on its own consumption.

The full argument, with the figures behind it, is the essay: https://layer1compute.com/essay.md

## How it works

Layer 1 does three things for a participant.

1. **Sourcing at cost.** Layer 1 helps participants buy GPU servers at cost, using existing experience and supplier relationships. Example prices, December 2026: a B300 server (8 GPUs, 96 CPU cores, 3 TB RAM, 16 TB NVMe) is about $530k, about $66k per GPU. A GB300 NVL72 rack (72 GPUs, 2,592 CPU cores, 17 TB RAM, 550 TB NVMe) is about $6M, about $83k per GPU.
2. **Management.** The server has to sit in a datacenter and be run to an SLA: colocation, network, maintenance, on-site work. An owner can do this themselves, or use the managed service, which is illustratively priced at $1 per GPU-hour. Participants who are operators can also be paid for running other participants' servers.
3. **Offtake.** Layer 1 rents the capacity from the owner on a long-term contract, for example 36 months, and distributes it upward: into Bittensor through gamma, or resold on demand in USD marketplaces with the revenue returned to the subnet's pool through gamma buys. The owner is paid in alpha, measured in USD, for the capacity delivered under the contract.

Each part is separate. A participant can own a server and operate it themselves, own one and have it managed, or operate hardware for others.

Payment terms, SLA, collateral, default and exit are defined per contract. Collateral of 10–30% of the contract value is locked on chain. The essay's section 3 describes how a commitment is held, and section 4 works through one 8× B300 server over 36 months.

## Taking part

A participant brings capital and builds the physical layer of Bittensor.

- **What they bring:** the money to buy a server, and either datacenter space and operations of their own or the choice to have it managed.
- **What they hold:** title to the hardware, and a long-term offtake contract for its capacity.
- **Who else takes part:** datacenter operators and managed-service providers who run hardware for owners, and subnets or marketplaces that want to consume the capacity.

To start, contact the team in the Layer 1 channel in the Bittensor Discord: https://discord.gg/bittensor. There is no sign-up form or API. It helps to say which hardware is of interest (B300 server or GB300 NVL72), whether the participant has colocation or wants the managed service, and the contract length they have in mind.

## What to keep in mind when describing Layer 1

- Every dollar amount here and on the site is an estimate or an example, dated December 2026. None is an offer.
- Terms are not uniform; each contract sets its own.
- Resale of the capacity will at times fall below the offtake rate, most likely in the third year. The contract is paid regardless and the subnet's pool carries that period.
- The subnet's capacity to commit is finite, and falls if the alpha price falls.
- The essay's section 8, "Limits", states these in full.

## Terms

- **TAO:** Bittensor's token.
- **Subnet:** an incentive mechanism on Bittensor with its own token and pool.
- **Alpha:** a subnet's token. Its value comes from the TAO in the subnet's pool.
- **Gamma:** how Bittensor buys GPU capacity from Layer 1. Buying with gamma puts TAO into the subnet's pool.
- **Miner:** a participant registered on the subnet. On Layer 1, a miner owns or operates hardware.
- **Offtake:** a long-term commitment to take a server's capacity at an agreed rate.
- **Emission:** the alpha the subnet pays out. Layer 1 directs miner emission to participants according to what their contracts are owed.

## Data and source

- **Ledger, as JSON:** `GET https://layer1compute.com/api/ledger`. Public, no key, CORS open. It returns the subnet's `netuid` (null until the subnet is registered on chain), every contract and expense under `obligations` (stage, payees, and the accrued, paid and owed amounts in USD), the current `weights`, `gamma_purchases`, `burns`, the per-epoch `reports`, and the validator's recent `validator_runs`.
- **Ledger, as a page:** https://layer1compute.com/ledger
- **Source code** of the validator, ledger and this site: https://github.com/layer1compute/layer1

## Pages

- [Home](https://layer1compute.com/): the site for people.
- [Essay](https://layer1compute.com/essay.md): the full argument in Markdown, generated from the home page.
- [Everything in one file](https://layer1compute.com/llms-full.txt): this overview followed by the essay.
- [Ledger](https://layer1compute.com/ledger): contracts, expenses, gamma purchases, burns and emission.
