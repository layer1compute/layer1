#!/usr/bin/env node
// Layer 1 ledger check. Plain Node 18+, no dependencies, GET requests only.
//
//   node verify.mjs                      # check https://layer1compute.com
//   node verify.mjs --base <url>         # another deployment
//   node verify.mjs --file ledger.json   # a saved /api/ledger response (open tier read live)
//
// It fetches /api/ledger and /api/open/status, recomputes every obligation's accrued, paid
// and owed amounts, the payee claims, the daily budget and the weights in payout order, and
// compares each number with what the ledger reports. The rules are the ones in AUDIT.md
// and src/ledger.ts, written out again here so the check does not share code with them.
// Exit code 0 = everything matches, 1 = at least one mismatch.

import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const BASE = (opt("--base") || "https://layer1compute.com").replace(/\/$/, "");
const CATCHUP_DAYS = Number(opt("--catchup-days") || 1);

const DAY_MS = 86_400_000;
const MONTH_DAYS = 30.4375; // 365.25 / 12
const U16_MAX = 65_535;
const USD_TOL = 0.02; // amounts drift by fractions of a cent between the two clocks
const FRAC_TOL = 1e-5;

const getJson = async (path) => {
  const r = await fetch(BASE + path, { headers: { "user-agent": "layer1-verify/1" } });
  if (!r.ok) throw new Error(`GET ${path}: HTTP ${r.status}`);
  return r.json();
};

const L = opt("--file") ? JSON.parse(readFileSync(opt("--file"), "utf8")) : await getJson("/api/ledger");
const O = await getJson("/api/open/status");
const nowMs = Date.parse(L.generated_at);

let mismatches = 0;
const check = (label, mine, theirs, tol) => {
  const ok = Math.abs(mine - theirs) <= tol;
  if (!ok) { mismatches++; console.log(`  MISMATCH ${label}: recomputed ${mine}, ledger ${theirs}`); }
  return ok;
};
const usd = (x) => "$" + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const short = (hk) => (hk ? hk.slice(0, 8) + "…" : "-");
const day = (d) => Date.parse(d + "T00:00:00Z");

// ---- 1. Obligations: accrued, paid, owed, payee claims
function accrued(o) {
  if (o.status !== "active") return 0;
  if (o.kind === "expense") return o.start_date && day(o.start_date) <= nowMs ? o.usd_amount ?? 0 : 0;
  if ((o.stage && o.stage !== "active" && o.stage !== "complete") || !o.start_date) return 0;
  const end = o.end_date ? day(o.end_date) : Infinity;
  const days = Math.max(0, Math.min(nowMs, end) - day(o.start_date)) / DAY_MS;
  return ((o.usd_monthly ?? 0) * days) / MONTH_DAYS;
}

console.log(`Layer 1 ledger check, netuid ${L.netuid}, ledger generated ${L.generated_at}\n`);
console.log("Obligations");
const claims = []; // {kind, hotkey, want}
const paidByHotkey = new Map();
for (const o of L.obligations) {
  const acc = accrued(o);
  const payees = (o.payees?.length ? o.payees : [{ hotkey: o.hotkey, share: 1, paid: o.paid }]).filter((p) => p.share > 0);
  const paid = o.paid; // per-epoch deliveries are not all public; the total is checked against hotkeys[] below
  const owed = acc - paid;
  const shareSum = payees.reduce((s, p) => s + p.share, 0);
  const raw = payees.map((p) => Math.max(0, (p.share / shareSum) * acc - p.paid));
  const rawSum = raw.reduce((s, x) => s + x, 0);
  const scale = owed <= 0 || rawSum <= 0 ? 0 : Math.min(1, owed / rawSum);
  console.log(`  #${o.id} ${o.kind}/${o.stage ?? "-"} ${o.status} "${o.title}" ${o.start_date ?? "?"} to ${o.end_date ?? "?"}`);
  console.log(`     accrued ${usd(acc)}  paid ${usd(paid)}  owed ${usd(owed)}`);
  check(`#${o.id} accrued`, acc, o.accrued, USD_TOL);
  check(`#${o.id} owed`, owed, o.owed, USD_TOL);
  payees.forEach((p, i) => {
    const want = raw[i] * scale;
    check(`#${o.id} payee ${short(p.hotkey)} owed`, want, p.owed, USD_TOL);
    paidByHotkey.set(p.hotkey, (paidByHotkey.get(p.hotkey) ?? 0) + p.paid);
    if (o.status === "active") claims.push({ kind: o.kind, hotkey: p.hotkey, want });
  });
}

// ---- 2. Hotkeys: what the payees were paid adds up to what each hotkey received
console.log("\nHotkeys (alpha received as miner incentive, valued at each epoch's price)");
const openByHotkey = new Map((O.providers ?? []).map((p) => [p.hotkey, p]));
for (const h of L.hotkeys) {
  console.log(`  ${h.role.padEnd(8)} ${h.hotkey}  ${usd(h.delivered_usd)}  ${h.delivered_alpha.toFixed(4)} alpha`);
  // A hotkey can be a contract payee and a node provider at once: what it received is the sum of both.
  const asProvider = openByHotkey.get(h.hotkey)?.paid_usd ?? 0;
  if (h.role === "contract" || h.role === "expense") check(`${short(h.hotkey)} paid under obligations${asProvider ? " + as a node provider" : ""}`, (paidByHotkey.get(h.hotkey) ?? 0) + asProvider, h.delivered_usd, USD_TOL);
  if (h.role === "open" && openByHotkey.has(h.hotkey)) check(`${short(h.hotkey)} open paid_usd`, asProvider, h.delivered_usd, USD_TOL);
}

// ---- 3. Open tier (node providers)
const rates = Object.entries(O.rate ?? {}).map(([m, r]) => `${m} $${r}`).join(", ");
console.log(`\nNode providers: ${rates} per GPU-hour, ramp ${O.ramp_hours} h, period ${O.period_minutes} min, pay ${O.pay}`);
// The documented open-tier rule (AUDIT.md section 2, providers/PROVIDERS.md).
const DOC = { rate: 5, ramp_hours: 6, period_minutes: 60 };
if (O.rate?.B300 !== DOC.rate || O.ramp_hours !== DOC.ramp_hours || O.period_minutes !== DOC.period_minutes)
  console.log(`  NOTE: the endpoint's values differ from the documented $${DOC.rate}, ${DOC.ramp_hours} h ramp, ${DOC.period_minutes} min periods; the endpoint's values are in force`);
for (const p of O.providers ?? []) {
  const owed = Math.max(0, p.earned_usd - p.paid_usd - p.forfeit_usd);
  console.log(`  ${p.hotkey}  earned ${usd(p.earned_usd)}  paid ${usd(p.paid_usd)}  forfeit ${usd(p.forfeit_usd)}  owed ${usd(owed)}  nodes ${p.nodes.map((n) => `${n.id}:${n.state}`).join(" ")}`);
  check(`${short(p.hotkey)} open owed`, owed, p.owed_usd, 1e-6);
}
if (!(O.providers ?? []).length) console.log("  none");

// ---- 4. Budget and weights in payout order
const i = L.inputs;
const budget = i.miner_alpha_per_day * i.moving_price_tao * i.tao_usd;
console.log(`\nBudget: ${i.miner_alpha_per_day.toFixed(2)} alpha/day x ${i.moving_price_tao} TAO x $${i.tao_usd.toFixed(2)} = ${usd(budget)}/day (epoch block ${i.block})`);
check("alpha_usd", i.moving_price_tao * i.tao_usd, i.alpha_usd, 1e-9);
check("budget_usd_day", budget, i.budget_usd_day, 1e-6);

const treasury = L.weights.find((w) => w.role === "treasury")?.hotkey ?? L.hotkeys.find((h) => h.role === "treasury")?.hotkey;
const tier = (kind) => {
  const by = new Map();
  for (const c of claims) if (c.kind === kind && c.hotkey !== treasury) by.set(c.hotkey, (by.get(c.hotkey) ?? 0) + c.want);
  return [...by].map(([hotkey, owed]) => ({ hotkey, owed }));
};
const openRows = O.pay === "on" ? (O.providers ?? []).filter((p) => p.owed_usd > 0 && p.hotkey !== treasury).map((p) => ({ hotkey: p.hotkey, owed: p.owed_usd })) : [];
let left = 1;
const rows = [];
for (const [role, list] of [["contract", tier("contract")], ["open", openRows], ["expense", tier("expense")]]) {
  const fr = list.map((r) => (budget > 0 ? r.owed / CATCHUP_DAYS / budget : 0));
  const total = fr.reduce((s, x) => s + x, 0);
  const scale = total > left ? left / total : 1;
  list.forEach((r, k) => rows.push({ ...r, role, frac: fr[k] * scale }));
  left -= Math.min(total, left);
}
let used = 0;
for (const r of rows) { r.u16 = Math.floor(r.frac * U16_MAX); used += r.u16; }
rows.push({ hotkey: treasury, role: "treasury", owed: 0, frac: 1 - rows.reduce((s, r) => s + r.frac, 0), u16: U16_MAX - used });
const mine = rows.filter((r) => r.u16 > 0);

console.log(`\nWeights now, in payout order (owed / ${CATCHUP_DAYS} day / budget; remainder to the owner UID, burned)`);
let n = 1;
for (const r of mine) {
  const label = r.role === "treasury" ? "remainder" : r.role;
  console.log(`  ${n++}. ${label.padEnd(9)} ${r.hotkey}  owed ${usd(r.owed)}  frac ${r.frac.toFixed(6)}  u16 ${r.u16}`);
  const theirs = L.weights.find((w) => w.hotkey === r.hotkey && w.role === r.role);
  if (!theirs) { mismatches++; console.log(`  MISMATCH: ledger has no ${r.role} row for ${r.hotkey}`); continue; }
  check(`${short(r.hotkey)} owed_usd`, r.owed, theirs.owed_usd, USD_TOL);
  check(`${short(r.hotkey)} frac`, r.frac, theirs.frac, FRAC_TOL);
  check(`${short(r.hotkey)} u16`, r.u16, theirs.u16, 1);
}
for (const w of L.weights) if (!mine.some((r) => r.hotkey === w.hotkey && r.role === w.role)) { mismatches++; console.log(`  MISMATCH: ledger row ${w.role} ${w.hotkey} not recomputed`); }

// ---- 5. Last weights call in the validator log, and burns
const last = L.validator_runs.find((r) => r.action === "weights");
if (last) {
  const d = JSON.parse(last.detail);
  const sum = d.weights.reduce((s, x) => s + x, 0);
  console.log(`\nLast weights call in the validator log (${last.at}, computed at block ${last.block}, sink ${d.sink}); check it on chain with AUDIT.md section 5 step 2`);
  d.dests.forEach((uid, k) => console.log(`  UID ${uid}: ${d.weights[k]} (${((100 * d.weights[k]) / sum).toFixed(2)}%)`));
  console.log(`  tx ${d.tx}\n  in block ${d.block_hash}`);
  if (d.unpaid?.length) console.log(`  unregistered payees (share sent to the sink, still owed): ${d.unpaid.join(", ")}`);
  if (d.blocked || d.capped || d.fallback) console.log(`  guard: ${JSON.stringify({ blocked: d.blocked, capped: d.capped, fallback: d.fallback })}`);
}
const burned = L.burns.reduce((s, b) => s + b.alpha, 0);
const gamma = L.gamma_purchases.reduce((s, g) => ({ gamma: s.gamma + g.gamma, tao: s.tao + g.tao, usd: s.usd + g.usd }), { gamma: 0, tao: 0, usd: 0 });
console.log(`\nBurns: ${L.burns.length} rows, ${burned.toFixed(2)} alpha`);
// Treasury reconciliation (AUDIT.md 4.7): what the treasury hotkey received was burned by treasury burns.
const treasuryBurned = L.burns.filter((b) => b.extrinsic).reduce((s, b) => s + b.alpha, 0);
const treasuryHk = L.hotkeys.find((h) => h.role === "treasury");
if (treasuryHk) {
  const gap = treasuryHk.delivered_alpha - treasuryBurned;
  console.log(`  treasury hotkey received ${treasuryHk.delivered_alpha.toFixed(2)} alpha, treasury burns ${treasuryBurned.toFixed(2)} alpha (difference ${gap.toFixed(2)})`);
}
console.log(`Gamma purchases: ${L.gamma_purchases.length} rows, ${gamma.gamma.toFixed(2)} gamma for ${gamma.tao.toFixed(2)} TAO (${usd(gamma.usd)})`);

console.log(mismatches ? `\n${mismatches} mismatch(es).` : "\nAll recomputed values match the ledger.");
process.exit(mismatches ? 1 : 0);
