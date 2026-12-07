// The Layer 1 validator, run from the Worker's cron trigger.
//
// Under Null consensus the highest-stake hotkey is the only validator and its stored
// weights apply every epoch until replaced (null_epoch.rs:315, 491-530), so the
// validator does not need to be online continuously. Each run:
//   1. If a new epoch has run, record the miner incentive each payee hotkey received, at
//      the moving price x the chain's TAO/USD oracle, credited to its obligation.
//   2. If enough blocks have passed since our last weights, compute and set new ones.
// Every run is logged to D1 (validator_runs) and shown on /emission.

import { AccountId, createClient, type PolkadotClient } from "polkadot-api";
import { getPolkadotSigner } from "polkadot-api/signer";
import { getWsProvider } from "polkadot-api/ws-provider";
import { withLegacy } from "@polkadot-api/legacy-provider";
import * as sr from "@scure/sr25519";
import { computeWeights, minerIncentive, splitDelivery, standing, type Delivered, type Inputs, type Obligation, type Payee } from "./ledger";
import { failSafe, guardRows, parseRegistry, rowsValid } from "./guard";

export interface ValidatorEnv {
  DB: D1Database;
  NETUID: string;
  TREASURY_HOTKEY: string;
  EXPENSE_HOTKEY: string;
  CATCHUP_DAYS: string;
  CHAIN_WS: string; // e.g. wss://entrypoint-finney.opentensor.ai:443
  VALIDATOR_HOTKEY: string; // ss58 of the owner hotkey
  VALIDATOR_HOTKEY_SEED?: string; // secret: 0x mini-secret (the hotkey file's secretSeed)
  SET_INTERVAL_BLOCKS: string; // minimum blocks between our weight sets
  SET_WEIGHTS: string; // "1" to submit, anything else = dry run
  PAYABLE?: string; // JSON [{hotkey, coldkey, max_usd_month|max_usd_day, label}]: the only hotkeys we may pay
  CAP_MULT?: string; // per-day cap = max_usd_month / 30.44 x CAP_MULT (default 2)
  TREASURY_COLDKEY?: string; // expected on-chain owner of TREASURY_HOTKEY
}

/** The all-zero account: what SubtensorModule.Owner returns for a hotkey nobody has claimed. */
const NO_OWNER = "5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM";

const RAO = 1e9;
const BLOCKS_PER_DAY = 7200;
const ss58 = AccountId(42);
const hex = (s: string) => Uint8Array.from(s.replace(/^0x/, "").match(/../g)!.map((b) => parseInt(b, 16)));
const num = (v: unknown): number => (typeof v === "bigint" ? Number(v) : Number(v ?? 0));
const fixedBits = (v: unknown, frac: number): number => {
  const bits = typeof v === "object" && v !== null && "bits" in v ? (v as { bits: unknown }).bits : v;
  return num(bits) / 2 ** frac;
};

async function log(env: ValidatorEnv, block: number | null, action: string, ok: boolean, detail: unknown) {
  const text = typeof detail === "string" ? detail : JSON.stringify(detail, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  await env.DB.prepare("INSERT INTO validator_runs (block, action, ok, detail) VALUES (?,?,?,?)")
    .bind(block, action, ok ? 1 : 0, text.slice(0, 4000)).run();
}

function signerFrom(env: ValidatorEnv) {
  if (!env.VALIDATOR_HOTKEY_SEED) throw new Error("VALIDATOR_HOTKEY_SEED not set");
  const secret = sr.secretFromSeed(hex(env.VALIDATOR_HOTKEY_SEED));
  const pub = sr.getPublicKey(secret);
  if (ss58.dec(pub) !== env.VALIDATOR_HOTKEY) throw new Error("hotkey seed does not match VALIDATOR_HOTKEY");
  return getPolkadotSigner(pub, "Sr25519", (msg) => sr.sign(secret, msg));
}

async function withClient<T>(env: ValidatorEnv, fn: (c: PolkadotClient) => Promise<T>): Promise<T> {
  // Legacy JSON-RPC (state_*, chain_*, author_*). The public finney endpoints are load
  // balanced and drop the stateful chainHead_v1 subscription the default mode needs
  // ("Unknown chainHead follow subscription"), so storage reads hang there.
  const client = createClient(withLegacy()(getWsProvider(env.CHAIN_WS)));
  try {
    return await fn(client);
  } finally {
    client.destroy();
  }
}

const DELIVERED_SQL = "SELECT obligation_id, hotkey, SUM(usd) AS usd, SUM(alpha) AS alpha FROM deliveries GROUP BY obligation_id, hotkey";

async function loadLedger(env: ValidatorEnv) {
  const [obl, pay, del] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM obligations"),
    env.DB.prepare("SELECT obligation_id, hotkey, share FROM payees"),
    env.DB.prepare(DELIVERED_SQL),
  ]);
  return {
    obligations: obl.results as unknown as Obligation[],
    payees: pay.results as unknown as Payee[],
    delivered: del.results as unknown as Delivered[],
  };
}

export async function runValidator(env: ValidatorEnv): Promise<void> {
  const netuid = Number(env.NETUID);
  if (!env.NETUID || !Number.isInteger(netuid)) {
    return; // not registered yet: nothing to do
  }
  let block: number | null = null;
  try {
    await withClient(env, async (client) => {
      const api = client.getUnsafeApi();
      const q = api.query.SubtensorModule;
      const head = await client.getFinalizedBlock();
      block = head.number;
      const at = { at: head.hash };

      // ---- Chain state ----
      const [n, movingRaw, oracle, alphaOut, emissionWeights, epochBlock, lastUpdate, rateLimit, tempo] = await Promise.all([
        q.SubnetworkN.getValue(netuid, at),
        q.SubnetMovingPrice.getValue(netuid, at),
        q.TaoUsdPrice.getValue(at),
        q.SubnetAlphaOutEmission.getValue(netuid, at),
        q.SubnetEmissionWeights.getValue(netuid, at),
        q.LastMechansimStepBlock.getValue(netuid, at),
        q.LastUpdate.getValue(netuid, at),
        q.WeightsSetRateLimit.getValue(netuid, at),
        q.Tempo.getValue(netuid, at),
      ]);
      const movingPrice = fixedBits(movingRaw, 32);
      const taoUsd = oracle ? num((oracle as { accepted: bigint }).accepted) / RAO : 0;
      // [burn, recycle, owner, validator, miner] in u64::MAX parts.
      const minerShare = Array.isArray(emissionWeights) ? num(emissionWeights[4]) / 2 ** 64 : 0.41;
      // Estimate from the emission schedule; replaced by the measured epoch when available.
      let minerAlphaPerDay = (num(alphaOut) / RAO) * BLOCKS_PER_DAY * minerShare;

      const keys: [unknown, string][] = (await q.Keys.getEntries(netuid, at)).map(
        (e: { keyArgs: [number, number]; value: string }) => [e.keyArgs[1], e.value],
      );
      const uidOf = new Map<string, number>(keys.map(([uid, hk]) => [hk, num(uid)]));
      const myUid = uidOf.get(env.VALIDATOR_HOTKEY);

      // ---- 1. Epoch report ----
      const epoch = num(epochBlock);
      const seen = await env.DB.prepare("SELECT 1 FROM reports WHERE block = ?").bind(epoch).first();
      if (epoch > 0 && !seen && movingPrice > 0 && taoUsd > 0) {
        const [emission, permits, incentiveShare, ledger, last] = await Promise.all([
          q.Emission.getValue(netuid, at) as Promise<bigint[]>,
          q.ValidatorPermit.getValue(netuid, at) as Promise<boolean[]>,
          q.Incentive.getValue(netuid, at) as Promise<number[]>,
          loadLedger(env),
          // The obligation each hotkey was last paid under, for payments still in flight
          // to a hotkey that has since been replaced as a payee.
          env.DB.prepare("SELECT hotkey, obligation_id, MAX(block) AS b FROM deliveries WHERE obligation_id > 0 GROUP BY hotkey")
            .all<{ hotkey: string; obligation_id: number }>(),
        ]);
        const lastObligation = new Map(last.results.map((r) => [r.hotkey, r.obligation_id]));
        const { claims } = standing(ledger.obligations, ledger.payees, ledger.delivered, Date.now());
        const watch = [...new Set([env.TREASURY_HOTKEY, env.EXPENSE_HOTKEY, ...ledger.payees.map((p) => p.hotkey), ...lastObligation.keys()])];
        // Emission = miner incentive + validator dividends. Only UIDs without a validator
        // permit are measured directly (see minerIncentive), so dividends of any kind can't
        // be counted as miner pay. Every UID is measured so the day's miner emission comes
        // from what was actually paid, not the schedule.
        const n_ = emission.length;
        const inc = minerIncentive(
          emission.map(num),
          Array.from({ length: n_ }, (_, uid) => Boolean(permits[uid])),
          Array.from({ length: n_ }, (_, uid) => num(incentiveShare[uid])),
        );
        const incentiveOf = new Map<string, number>();
        for (const [uidRaw, hk] of keys) {
          const v = inc[num(uidRaw)] ?? 0;
          incentiveOf.set(hk, v >= 100 ? v / RAO : 0);
        }
        const epochMinerAlpha = [...incentiveOf.values()].reduce((a, b) => a + b, 0);
        if (epochMinerAlpha > 0) minerAlphaPerDay = (epochMinerAlpha * BLOCKS_PER_DAY) / (num(tempo) + 1);
        // The chain only keeps the latest epoch's emission. If runs missed whole epochs
        // (an outage longer than a tempo), count each missed epoch as paying what this one
        // did, so a contract is never paid twice for the same period. Flagged in the report.
        const prev = await env.DB.prepare("SELECT MAX(block) AS b FROM reports").first<{ b: number | null }>();
        const period = num(tempo) + 1;
        const missed = prev?.b ? Math.max(0, Math.round((epoch - prev.b) / period) - 1) : 0;
        const deliveries = watch
          .filter((hk) => (incentiveOf.get(hk) ?? 0) > 0)
          .flatMap((hk) => {
            const alpha = incentiveOf.get(hk)! * (1 + missed);
            const parts = hk === env.TREASURY_HOTKEY ? [{ obligation_id: 0, frac: 1 }] : splitDelivery(hk, claims, lastObligation.get(hk) ?? 0);
            return parts.map((p) => ({ hotkey: hk, obligation_id: p.obligation_id, alpha: alpha * p.frac }));
          });
        const px = movingPrice * taoUsd;
        const payload = JSON.stringify({ v: 1, netuid, block: epoch, miner_alpha_per_day: minerAlphaPerDay, moving_price_tao: movingPrice, tao_usd: taoUsd, deliveries, missed_epochs: missed, source: "cron" });
        await env.DB.batch([
          env.DB.prepare("INSERT OR IGNORE INTO reports (block, miner_alpha_per_day, moving_price_tao, tao_usd, raw) VALUES (?,?,?,?,?)")
            .bind(epoch, minerAlphaPerDay, movingPrice, taoUsd, payload),
          ...deliveries.map((d) =>
            env.DB.prepare("INSERT OR IGNORE INTO deliveries (block, hotkey, obligation_id, alpha, usd) VALUES (?,?,?,?,?)").bind(epoch, d.hotkey, d.obligation_id, d.alpha, d.alpha * px),
          ),
        ]);
        await log(env, block, "report", missed === 0, { epoch, missed_epochs: missed, deliveries, moving_price_tao: movingPrice, tao_usd: taoUsd });
      }

      // ---- 2. Weights ----
      if (myUid === undefined) {
        await log(env, block, "weights", false, "validator hotkey is not registered on the subnet");
        return;
      }
      const sinceLast = block - num((lastUpdate as bigint[])[myUid]);
      const minGap = Math.max(num(rateLimit) + 1, Number(env.SET_INTERVAL_BLOCKS) || 300);
      if (sinceLast < minGap) return; // quiet: nothing due

      // Treasury first: it is where everything unpayable goes. If it isn't registered (or
      // isn't ours) we can't set weights safely at all, so leave the chain as it is and say so.
      const treasuryUid = uidOf.get(env.TREASURY_HOTKEY);
      const ownerOf = async (hk: string): Promise<string | null> => {
        const o = await q.Owner.getValue(hk, at);
        return o && o !== NO_OWNER ? String(o) : null;
      };
      if (treasuryUid === undefined) {
        await log(env, block, "weights", false, "treasury hotkey is not registered on the subnet; weights not set");
        return;
      }
      if (env.TREASURY_COLDKEY && (await ownerOf(env.TREASURY_HOTKEY)) !== env.TREASURY_COLDKEY) {
        await log(env, block, "weights", false, "treasury hotkey's on-chain owner is not TREASURY_COLDKEY; weights not set");
        return;
      }

      // Ledger -> rows -> guards. Anything invalid or unexpected falls back to 100% treasury,
      // which is always safe and easy to correct later (what's owed stays owed).
      let rows: Array<{ hotkey: string; role: string; u16: number }>;
      let guard: Record<string, unknown> = {};
      try {
        const ledger = await loadLedger(env);
        const inputs: Inputs | null = movingPrice > 0 && taoUsd > 0
          ? { block, miner_alpha_per_day: minerAlphaPerDay, moving_price_tao: movingPrice, tao_usd: taoUsd }
          : null;
        const computed = computeWeights({
          ...ledger,
          inputs,
          treasuryHotkey: env.TREASURY_HOTKEY,
          nowMs: Date.now(),
          catchupDays: Number(env.CATCHUP_DAYS) || 1,
        });
        if (!rowsValid(computed.rows) || !Number.isFinite(computed.budget_usd_day)) throw new Error("ledger produced invalid weights (bad date or amount?)");
        const registry = parseRegistry(env.PAYABLE, Number(env.CAP_MULT) || 2);
        const paid = computed.rows.map((r) => r.hotkey).filter((h) => h !== env.TREASURY_HOTKEY);
        const owners = new Map(await Promise.all(paid.map(async (h) => [h, await ownerOf(h)] as const)));
        const g = guardRows({ rows: computed.rows, treasuryHotkey: env.TREASURY_HOTKEY, registry, owners, budgetUsdDay: computed.budget_usd_day });
        if (!rowsValid(g.rows)) throw new Error("guarded weights invalid");
        rows = g.rows;
        if (g.blocked.length || g.capped.length) guard = { blocked: g.blocked, capped: g.capped };
      } catch (e) {
        rows = failSafe(env.TREASURY_HOTKEY);
        guard = { fallback: String((e as Error)?.message ?? e).slice(0, 300) };
      }
      // Map to UIDs. A hotkey that is not registered can't be paid: its share goes to
      // the treasury and stays owed. Never weight our own UID.
      const byUid = new Map<number, number>();
      const unpaid: string[] = [];
      for (const r of rows) {
        const uid = uidOf.get(r.hotkey);
        const target = uid === undefined || uid === myUid ? treasuryUid : uid;
        if (uid === undefined) unpaid.push(r.hotkey);
        byUid.set(target, (byUid.get(target) ?? 0) + r.u16);
      }
      const dests = [...byUid.keys()].sort((a, b) => a - b);
      const weights = dests.map((u) => byUid.get(u)!);
      const detail = { dests, weights, unpaid, ...guard, since_last: sinceLast, n: num(n) };
      if (env.SET_WEIGHTS !== "1") {
        await log(env, block, "weights-dry-run", true, detail);
        return;
      }
      const tx = api.tx.SubtensorModule.set_weights({ netuid, dests, weights, version_key: 0n });
      const res = await tx.signAndSubmit(signerFrom(env), { at: "best" });
      await log(env, block, "weights", res.ok && !("fallback" in guard) && !("blocked" in guard), { ...detail, tx: res.txHash, block_hash: res.block?.hash, events: res.ok ? undefined : res.dispatchError });
    });
  } catch (e) {
    await log(env, block, "error", false, String((e as Error)?.stack ?? e).slice(0, 2000));
  }
}
