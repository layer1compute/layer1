# Providing a B300 node to Layer 1

Layer 1 (Bittensor subnet 135) pays SN135 alpha to anyone who provides an 8x NVIDIA B300 node. There is no contract. You add the node, Layer 1 validates it and then puts it to use, and you are paid for every hour it stays validated.

## What you earn

- **$5 per B300 GPU-hour, so $40 an hour for an 8x B300 node** at the full rate.
- The rate ramps up linearly with continuous uptime: nothing in the first hour, then 17%, 33%, 50%, 67% and 83% of the rate in hours 2 to 6, and the full rate from 6 hours on, for as long as the node stays up.
- You are paid as you earn, through the validator's weights. Dollars are converted to SN135 alpha at the subnet's gamma mark (the lower of the gamma price and the pool price) times the chain's TAO/USD price.
- If the node goes offline or fails validation, the ramp starts again from zero when it comes back. You keep everything already earned.

### How pay is computed

Pay is counted in 60-minute periods, which are UTC clock hours (00:00 to 01:00, and so on). Layer 1 checks each live node every 5 minutes, so a period has 12 checks. Each period is valued once, when it is recorded:

```
usd = ok x GPUs x $5 x 1 hour x w(t)
w(t) = min(1, t / 6)
```

- `ok` is the share of the period's checks that the node passed (validated and untouched). A missed check counts as failed.
- `GPUs` is the number of validated GPUs, at most the 8 registered to the node.
- `t` is the validated uptime of the current run, in hours, at the start of the period. A run starts at the first period with `ok > 0`. Uptime grows by `ok` hours each period, so a partly failed period slows the ramp but does not reset it.
- A run ends (a **break**) when the node is offline or fails validation for a whole period, when you leave, or when the node is removed. The next run ramps from zero. Everything earned stays yours.
- A **hard fail** (tampering, below) forfeits everything not yet paid to the hotkey.

What the hotkey is owed at any time is `earned - paid - forfeited`.

The figures here use a 6-hour ramp and 60-minute periods. The values in force are `ramp_hours` and `period_minutes` in `/api/open/status`.

| Hour of the run | 1 | 2 | 3 | 4 | 5 | 6 | 7 on |
|---|---|---|---|---|---|---|---|
| Share of the rate | 0 | 6.8% | 19.2% | 35.4% | 54.4% | 76.1% | 100% |
| Pay for 8x B300 | $0 | $2.72 | $7.70 | $14.14 | $21.77 | $30.43 | $40 |

The table counts whole clock hours. A node that goes live at 10:40 passes 4 of the 12 checks in the 10:00 period: that period pays `ok = 1/3` of a zero-weight hour, and the run's uptime is 0.33 h at 11:00, so the full rate starts with the 17:00 period, when the uptime is 6.33 h.

A node that stays up earns $40 for every hour after the sixth, so about $960 a day.

### How dollars become alpha

Each hour, the validator sets weights on subnet 135 so that every hotkey's miner incentive pays what it is owed over about a day. Weights go first to hotkeys under contract, then to node providers, then to Layer 1's expenses. What is left is weighted to the owner UID and burned by the chain. Node providers are paid from the miner emission that contracts leave. If providers are owed more than that, each is paid in proportion and the rest stays owed. The headroom now is `budget_usd_day` in `/api/ledger` `inputs`, minus the contract rows' share of it in `weights[]`. Each epoch, the alpha your hotkey receives as miner incentive is recorded as a payment, valued at that epoch's gamma mark times TAO/USD, and subtracted from what you are owed. The alpha arrives as stake on your hotkey, owned by your coldkey.

## What you need

- One HGX node with **8x NVIDIA B300**. Any B300 variant counts (for example SXM6 AC or PC). Other GPUs and counts, including GB300, are not accepted.
- Ubuntu 22.04 or 24.04, with a working NVIDIA driver (`nvidia-smi` shows all 8 GPUs) and the NVLink fabric up (`nvidia-fabricmanager` running).
- A clean machine: no other workloads on the GPUs. Layer 1 installs the software it needs.
- A public IPv4 address with root SSH reachable from the internet, and no firewall in front of the node blocking inbound traffic.
- Ample local NVMe disk and RAM: at least 3.5 TB of disk and 1.2 TB of RAM for 8x B300.
- A hotkey registered on subnet 135. Pay goes to this hotkey.

## Adding a node

1. **Register a hotkey** on subnet 135: `btcli subnet register --netuid 135`. Registration burns TAO at the current registration price. If the hotkey is not registered when weights are set, its share waits and stays owed.
2. **Claim the node** with [`l1-open.py`](l1-open.py) (needs [uv](https://docs.astral.sh/uv/)):

   ```sh
   ./l1-open.py claim --wallet W --hotkey H --ip 1.2.3.4
   ```

   The script signs the claim with your hotkey. It reads only your coldkey's public address and never loads the coldkey itself. To sign on another machine, add `--print-message`, sign the printed line with the hotkey, and run the command again with `--ts` and `--sig`.
3. **Add Layer 1's SSH key.** The script prints one command to run as root on the node.

That's all. Layer 1 then validates the node and puts it to use. This usually takes under an hour. Check progress with the status command below.

If Layer 1 can't reach the node within 1 hour of the claim, the claim lapses and you can claim again.

## Slots

The number of nodes Layer 1 accepts at once is limited. It is `slots` in `/api/open/status`: `total`, `used` (nodes live now) and `open`. A slot is taken when a node is accepted and starts earning, not when it is claimed.

- While a slot is open, anyone can claim, and several nodes may be set up at the same time: up to twice the number of open slots.
- Each hotkey can have one node being set up at a time. Claim the next one once it is live or removed.
- The first node to be accepted takes the slot. The other nodes being set up are then removed. Claim again when a slot opens.
- While every slot is taken, new claims are refused.
- A slot opens again when its node goes offline, fails, is removed or leaves. That node competes for the slot again like any other when it comes back.

## After you add it: hands off

Once the node is added, **do not log in, change, or inspect anything on it.** Layer 1 checks the node every 5 minutes, and any of these is a hard fail:

- a login, SSH key or user account that is not Layer 1's;
- a reboot, a change to the GPUs, or a new SSH host key, unless Layer 1 had already seen the node offline before it;
- looking at, or interfering with, the workloads that run on it.

The node is then failed and **everything not yet paid to the hotkey is forfeited**.

Layer 1 also reviews every node, when it is added and regularly after. From the claim on, Layer 1 has full control
of the machine: it may change its setup to make onboarding work (packages, storage, services), and it closes other
ways in, such as extra keys or accounts. A review can:

- **fail** the node, with the same forfeit, when it finds bad faith: access by anyone but Layer 1, hardware that is
  not what was claimed, or software that should not be there (a miner, a tunnel, a backdoor);
- **remove** the node, with no penalty, when it cannot be used and cannot be fixed.

Either way the reason is shown in `/api/open/status`.

An outage that does not reboot the machine, such as a network loss, only pauses pay: checks fail while it lasts, and a whole failed period is a break. A reboot or a replaced machine counts as a break, not tampering, only if a check saw the node offline first. A power loss that reboots the machine between two checks is therefore a hard fail. If the node comes back as a different machine, claim it again. A node unreachable for 6 hours is removed.

## Leaving

```sh
./l1-open.py leave --wallet W --hotkey H --node N
```

The node is removed straight away. Everything earned is still paid. You can then remove Layer 1's key.

## Tracking your node and pay

### Status

```sh
./l1-open.py status --hotkey-ss58 <hotkey>
```

This prints the JSON from `https://layer1compute.com/api/open/status?hotkey=<hotkey>`, which can also be read directly. Without `?hotkey=` the endpoint lists every provider.

| Field | Meaning |
|---|---|
| `rate` | USD per GPU-hour by model, e.g. `{"B300": 5}` |
| `ramp_hours`, `period_minutes` | The ramp length and the pay period |
| `pay` | `"on"`: owed amounts are paid through the weights |
| `slots` | `total` nodes accepted at once, `used` (live now) and `open`. See Slots above |
| `providers[].earned_usd` | Everything the hotkey has earned |
| `providers[].paid_usd`, `paid_alpha` | What it has been paid, in USD at each epoch's price and in alpha |
| `providers[].owed_usd` | `earned - paid - forfeited`: what the weights are paying now |
| `providers[].forfeit_usd` | Unpaid amounts lost to a hard fail |
| `nodes[].id` | Node number, used by `leave` |
| `nodes[].gpu_model`, `gpus` | The GPUs, as validated once the node is live |
| `nodes[].state`, `reason` | See the states below |
| `nodes[].run` | The current run: `since` (start time), `uptime_hours`, and `weight` (the share of the rate it earns now). `null` with no run |
| `nodes[].breaks` | How many runs ended in a break |

### Node states

| State | Meaning |
|---|---|
| `claimed` | The claim is accepted. Layer 1 has not yet reached and checked the node. Lapses after 1 hour. |
| `onboarding` | Layer 1 is validating the node. A live node returns here after a break, then goes live again with a new run. |
| `live` | Validated and in use. It earns pay. Its GPU IDs are registered to it, so no other node with the same GPUs can go live while it is live. |
| `removed` | Out, with everything earned kept: you left, the claim lapsed, the node was unreachable for 6 hours, the hardware was not 8x B300, or the GPUs came back under a new claim. |
| `failed` | Hard fail for tampering or bad faith found in a review. Unpaid pay is forfeited. |

### In the public ledger

`https://layer1compute.com/api/ledger` lists your hotkey under `hotkeys[]` with `role: "open"` and the total `delivered_usd` and `delivered_alpha` it has received. While pay is on and something is owed, `weights[]` holds a row with `role: "open"` and the share of miner emission it is being paid now. `inputs` gives the price in use. [AUDIT.md](../AUDIT.md) explains every field.

### On chain

Your hotkey's UID on subnet 135, its incentive and emission, and its alpha stake can all be read from the chain directly, for example with `btcli subnet metagraph --netuid 135` or any Bittensor explorer. These are the payments themselves.

## Claim and leave messages

The script builds these for you. To build them yourself, the hotkey signs one of these lines (sr25519, over the raw UTF-8 bytes or wrapped in `<Bytes>…</Bytes>`, so `btcli wallet sign --use-hotkey` works):

```
layer1-open/v1|claim|135|<hotkey>|<coldkey>|<ip>|<ssh_port>|<gpu_model>|<gpu_count>|<ts>
layer1-open/v1|leave|135|<hotkey>|<node_id>|<ts>
```

`ts` is unix seconds and must be within 10 minutes of the server's clock. Then POST JSON to `https://layer1compute.com/api/open/claim` (`{hotkey, coldkey, ip, ssh_port, gpu_model, gpu_count, ts, sig}`) or `/api/open/leave` (`{hotkey, node_id, ts, sig}`), with `sig` as 128 hex characters.

A claim is refused if the hotkey is not registered on subnet 135, if the hotkey's on-chain owner is not the coldkey given, if the node is not 8x B300, if the IP is not a public IPv4 address, or if the same IP and port are already claimed by a node that is not removed or failed. A successful claim returns `201 {node_id, state: "claimed", ssh_key}`.
