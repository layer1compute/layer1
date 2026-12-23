#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["bittensor-wallet>=4"]
# ///
"""Layer 1: provide an 8x B300 node to SN135.

  l1-open.py claim --wallet W --hotkey H --ip 1.2.3.4              # an 8x B300 node
  l1-open.py claim ... --print-message            # print the message; sign it elsewhere (for example with btcli)
  l1-open.py claim ... --ts T --sig 0x...         # post a claim signed elsewhere
  l1-open.py leave --wallet W --hotkey H --node 12
  l1-open.py status [--hotkey-ss58 5...]

Only the hotkey signs. The coldkey is read as a public address (coldkeypub.txt or
--coldkey) and is never loaded or unlocked. Worker URL: --worker, else L1_WORKER_URL,
else https://layer1compute.com.
"""
import argparse, ipaddress, json, os, re, sys, time, urllib.error, urllib.request

NETUID = 135
PREFIX = "layer1-open/v1"
DEFAULT_WORKER = "https://layer1compute.com"
SS58 = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{47,48}$")


def claim_message(hotkey, coldkey, ip, ssh_port, gpu_model, gpu_count, ts):
    return f"{PREFIX}|claim|{NETUID}|{hotkey}|{coldkey}|{ip}|{ssh_port}|{gpu_model}|{gpu_count}|{ts}"


def leave_message(hotkey, node_id, ts):
    return f"{PREFIX}|leave|{NETUID}|{hotkey}|{node_id}|{ts}"


def check_claim(hotkey, coldkey, ip, ssh_port, gpu_model, gpu_count):
    """The checks the Worker makes that need no chain read. Returns an error or None."""
    if not SS58.match(hotkey or ""): return "hotkey is not an ss58 address"
    if not SS58.match(coldkey or ""): return "coldkey is not an ss58 address"
    if hotkey == coldkey: return "hotkey and coldkey are the same address"
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return "ip is not an IP address"
    if a.version != 4 or not a.is_global: return "ip must be a public IPv4 address"
    if not 1 <= ssh_port <= 65535: return "ssh port out of range"
    if not 1 <= gpu_count <= 64: return "gpus must be 1-64"
    if not re.fullmatch(r"[A-Za-z0-9 ._-]{1,40}", gpu_model or ""): return "gpu model: letters, digits, space, . _ - (up to 40)"
    return None


def load_hotkey(a):
    """The hotkey keypair, from --hotkey-file or the wallet. Never the coldkey."""
    from bittensor_wallet import Keyfile, Wallet
    if a.hotkey_file:
        return Keyfile(os.path.expanduser(a.hotkey_file)).keypair
    return Wallet(name=a.wallet, hotkey=a.hotkey, path=os.path.expanduser(a.wallet_path)).hotkey


def hotkey_address(a):
    if a.hotkey_ss58: return a.hotkey_ss58
    if a.hotkey_file or a.hotkey:
        from bittensor_wallet import Wallet
        if not a.hotkey_file:
            w = Wallet(name=a.wallet, hotkey=a.hotkey, path=os.path.expanduser(a.wallet_path))
            try:
                return w.hotkeypub.ss58_address  # public file, if the wallet has one
            except Exception:
                pass
        return load_hotkey(a).ss58_address
    sys.exit("give --hotkey (with --wallet), --hotkey-file or --hotkey-ss58")


def coldkey_address(a):
    if a.coldkey: return a.coldkey
    if not a.wallet: sys.exit("give --coldkey or --wallet (its coldkeypub.txt is read)")
    from bittensor_wallet import Wallet
    return Wallet(name=a.wallet, path=os.path.expanduser(a.wallet_path)).coldkeypub.ss58_address


def sign(a, msg, hotkey):
    kp = load_hotkey(a)
    if kp.ss58_address != hotkey: sys.exit(f"hotkey file is {kp.ss58_address}, not {hotkey}")
    return "0x" + kp.sign(msg.encode()).hex()


def norm_sig(s):
    s = s.strip().lower()
    s = s[2:] if s.startswith("0x") else s
    if not re.fullmatch(r"[0-9a-f]{128}", s): sys.exit("signature must be 64 bytes of hex")
    return "0x" + s


def call(worker, path, body=None):
    req = urllib.request.Request(worker.rstrip("/") + path, method="POST" if body is not None else "GET",
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"content-type": "application/json", "user-agent": "l1-open/1"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"error": raw.decode(errors="replace")[:500]}


def signed(a, msg, hotkey):
    """(ts, sig) for msg, or None after printing the message to sign elsewhere."""
    if a.print_message:
        print(msg)
        print(f"\nSign it with the hotkey, then run this command again with --ts {a.ts} --sig <signature>.", file=sys.stderr)
        print(f"With btcli: btcli wallet sign --wallet-name {a.wallet or 'W'} --hotkey {a.hotkey or 'H'} --use-hotkey --message '{msg}'", file=sys.stderr)
        print(f"The signature is 128 hex characters (btcli may wrap it over two lines). The message expires 10 minutes after ts {a.ts}.", file=sys.stderr)
        return None
    return norm_sig(a.sig) if a.sig else sign(a, msg, hotkey)


def cmd_claim(a):
    hotkey, coldkey = hotkey_address(a), coldkey_address(a)
    err = check_claim(hotkey, coldkey, a.ip, a.ssh_port, a.gpu_model, a.gpus)
    if err: sys.exit(err)
    msg = claim_message(hotkey, coldkey, a.ip, a.ssh_port, a.gpu_model, a.gpus, a.ts)
    sig = signed(a, msg, hotkey)
    if sig is None: return 0
    body = {"hotkey": hotkey, "coldkey": coldkey, "ip": a.ip, "ssh_port": a.ssh_port,
            "gpu_model": a.gpu_model, "gpu_count": a.gpus, "ts": a.ts, "sig": sig}
    if a.dry_run:
        print(json.dumps(body, indent=2)); return 0
    code, r = call(a.worker, "/api/open/claim", body)
    if code not in (200, 201): sys.exit(f"claim refused ({code}): {r.get('error', r)}")
    print(f"Claimed: node {r['node_id']}, state {r['state']}.")
    print("\nNow add Layer 1's key on the node, as root:\n")
    print(f"  mkdir -p /root/.ssh && echo '{r['ssh_key']}' >> /root/.ssh/authorized_keys\n")
    print("Then leave the node alone: Layer 1 validates it and puts it to use. Any login or change forfeits unpaid pay.")
    print(f"Follow it at {a.worker.rstrip('/')}/api/open/status?hotkey={hotkey}")
    return 0


def cmd_leave(a):
    hotkey = hotkey_address(a)
    msg = leave_message(hotkey, a.node, a.ts)
    sig = signed(a, msg, hotkey)
    if sig is None: return 0
    body = {"hotkey": hotkey, "node_id": a.node, "ts": a.ts, "sig": sig}
    if a.dry_run:
        print(json.dumps(body, indent=2)); return 0
    code, r = call(a.worker, "/api/open/leave", body)
    if code != 200: sys.exit(f"leave refused ({code}): {r.get('error', r)}")
    print(f"Node {r['node_id']}: {r['state']}. You may now remove Layer 1's key from the node.")
    return 0


def cmd_status(a):
    q = f"?hotkey={a.hotkey_ss58}" if a.hotkey_ss58 else ""
    code, r = call(a.worker, "/api/open/status" + q)
    print(json.dumps(r, indent=2))
    return 0 if code == 200 else 1


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--worker", default=os.environ.get("L1_WORKER_URL", DEFAULT_WORKER))
    sub = p.add_subparsers(dest="cmd", required=True)

    def keys(sp):
        sp.add_argument("--wallet", help="wallet name (~/.bittensor/wallets/<name>)")
        sp.add_argument("--hotkey", help="hotkey name in the wallet")
        sp.add_argument("--wallet-path", default="~/.bittensor/wallets")
        sp.add_argument("--hotkey-file", help="path to a hotkey file, instead of --wallet/--hotkey")
        sp.add_argument("--hotkey-ss58", help="hotkey address, when signing elsewhere")
        sp.add_argument("--print-message", action="store_true", help="print the message to sign and stop")
        sp.add_argument("--ts", type=int, default=int(time.time()), help="message time (unix seconds)")
        sp.add_argument("--sig", help="signature made elsewhere (hex), used with --ts")
        sp.add_argument("--dry-run", action="store_true", help="print the request instead of sending it")

    c = sub.add_parser("claim", help="claim a node for your hotkey")
    keys(c)
    c.add_argument("--coldkey", help="coldkey address (default: the wallet's coldkeypub.txt)")
    c.add_argument("--ip", required=True)
    c.add_argument("--ssh-port", type=int, default=22)
    c.add_argument("--gpu-model", default="B300", help="GPU model (default B300; only 8x B300 is accepted for now)")
    c.add_argument("--gpus", type=int, default=8, help="GPU count (default 8)")
    c.set_defaults(fn=cmd_claim)

    l = sub.add_parser("leave", help="remove your node (ends its run)")
    keys(l)
    l.add_argument("--node", type=int, required=True)
    l.set_defaults(fn=cmd_leave)

    s = sub.add_parser("status", help="show pay and uptime")
    s.add_argument("--hotkey-ss58", dest="hotkey_ss58")
    s.set_defaults(fn=cmd_status)

    a = p.parse_args(argv)
    if getattr(a, "sig", None) and getattr(a, "print_message", False): sys.exit("--sig and --print-message do not go together")
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())
