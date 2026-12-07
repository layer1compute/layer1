// Pure ledger and weight math. No I/O, so it is unit-tested directly.
//
// Model: every obligation is a USD amount owed to a hotkey.
//   contract: accrues usd_monthly continuously from start_date to end_date.
//   expense:  usd_amount owed in full from its date; always paid to the expense hotkey.
// Each epoch the validator reports the alpha each hotkey received and the price it was
// worth, so "delivered USD" is measured at delivery time. Owed = accrued - delivered.
// Weights pay owed back over CATCHUP_DAYS, contracts first, then expenses; the treasury
// takes whatever is left. Price moves self-correct: a cheaper alpha raises the weight.

export const DAY_MS = 86_400_000;
export const MONTH_DAYS = 30.4375; // 365.25 / 12
export const U16_MAX = 65_535;

export type Kind = "contract" | "expense";
export type Stage = "sourcing" | "signed" | "active" | "complete";
/** Hours in an average month, for $/GPU-hour -> $/month. */
export const HOURS_PER_MONTH = 730;

export interface Obligation {
  id: number;
  kind: Kind;
  hotkey: string;
  title: string;
  usd_monthly: number | null;
  usd_amount: number | null;
  stage?: Stage | null; // contracts only; only active and complete accrue
  start_date: string | null; // YYYY-MM-DD (UTC); a contract gets it when it goes active
  end_date: string | null;
  status: "active" | "void";
}

export interface Inputs {
  block: number;
  miner_alpha_per_day: number; // alpha emitted to miners per day on the subnet
  moving_price_tao: number; // SubnetMovingPrice, TAO per alpha
  tao_usd: number;
}

export interface HotkeyDelivered {
  hotkey: string;
  usd: number;
  alpha: number;
}

export interface WeightRow {
  hotkey: string;
  role: "contract" | "expense" | "treasury";
  owed_usd: number;
  frac: number;
  u16: number;
}

const ts = (d: string) => Date.parse(d + "T00:00:00Z");

export function accrued(o: Obligation, nowMs: number): number {
  if (o.status !== "active") return 0;
  if (o.kind === "expense") return o.start_date && ts(o.start_date) <= nowMs ? o.usd_amount ?? 0 : 0;
  if ((o.stage && o.stage !== "active" && o.stage !== "complete") || !o.start_date) return 0;
  const start = ts(o.start_date);
  const end = o.end_date ? ts(o.end_date) : Infinity;
  const days = Math.max(0, Math.min(nowMs, end) - start) / DAY_MS;
  return ((o.usd_monthly ?? 0) * days) / MONTH_DAYS;
}

export function priceUsd(i: Inputs): number {
  return i.moving_price_tao * i.tao_usd;
}

/** USD value of all miner emission per day at current price. */
export function budgetUsdPerDay(i: Inputs): number {
  return i.miner_alpha_per_day * priceUsd(i);
}

/** Owed USD per hotkey (can be negative if over-delivered). */
export function owedByHotkey(
  obligations: Obligation[],
  delivered: HotkeyDelivered[],
  nowMs: number,
): Map<string, { kind: Kind; owed: number; accrued: number; delivered: number }> {
  const out = new Map<string, { kind: Kind; owed: number; accrued: number; delivered: number }>();
  for (const o of obligations) {
    if (o.status !== "active") continue;
    const cur = out.get(o.hotkey) ?? { kind: o.kind, owed: 0, accrued: 0, delivered: 0 };
    cur.accrued += accrued(o, nowMs);
    out.set(o.hotkey, cur);
  }
  for (const d of delivered) {
    const cur = out.get(d.hotkey);
    if (cur) cur.delivered += d.usd;
  }
  for (const v of out.values()) v.owed = v.accrued - v.delivered;
  return out;
}

export function computeWeights(args: {
  obligations: Obligation[];
  delivered: HotkeyDelivered[];
  inputs: Inputs | null;
  treasuryHotkey: string;
  nowMs: number;
  catchupDays: number;
}): { rows: WeightRow[]; budget_usd_day: number } {
  const { obligations, delivered, inputs, treasuryHotkey, nowMs, catchupDays } = args;
  const owed = owedByHotkey(obligations, delivered, nowMs);
  const budget = inputs ? budgetUsdPerDay(inputs) : 0;

  const want = (kind: Kind) =>
    [...owed.entries()]
      .filter(([hk, v]) => v.kind === kind && hk !== treasuryHotkey)
      .map(([hotkey, v]) => ({
        hotkey,
        owed: v.owed,
        frac: budget > 0 ? Math.max(0, v.owed) / catchupDays / budget : 0,
      }));

  const tiers: Array<{ kind: Kind; rows: ReturnType<typeof want> }> = [
    { kind: "contract", rows: want("contract") },
    { kind: "expense", rows: want("expense") },
  ];

  let left = 1;
  const rows: WeightRow[] = [];
  for (const t of tiers) {
    const total = t.rows.reduce((s, r) => s + r.frac, 0);
    const scale = total > left ? left / total : 1;
    for (const r of t.rows) {
      const frac = r.frac * scale;
      rows.push({ hotkey: r.hotkey, role: t.kind, owed_usd: r.owed, frac, u16: 0 });
    }
    left -= Math.min(total, left);
  }

  // Quantize to u16 summing exactly to U16_MAX; rounding dust goes to the treasury.
  let used = 0;
  for (const r of rows) {
    r.u16 = Math.floor(r.frac * U16_MAX);
    used += r.u16;
  }
  rows.push({
    hotkey: treasuryHotkey,
    role: "treasury",
    owed_usd: 0,
    frac: 1 - rows.reduce((s, r) => s + r.frac, 0),
    u16: U16_MAX - used,
  });
  return { rows: rows.filter((r) => r.u16 > 0), budget_usd_day: budget };
}

/** Spread a hotkey's delivered USD over its obligations, oldest first, for display. */
export function allocateFifo(
  obligations: Obligation[],
  delivered: HotkeyDelivered[],
  nowMs: number,
): Map<number, { accrued: number; paid: number; owed: number }> {
  const pool = new Map<string, number>();
  for (const d of delivered) pool.set(d.hotkey, (pool.get(d.hotkey) ?? 0) + d.usd);
  const out = new Map<number, { accrued: number; paid: number; owed: number }>();
  const active = obligations
    .filter((o) => o.status === "active")
    .sort((a, b) => (a.start_date ?? "9999").localeCompare(b.start_date ?? "9999") || a.id - b.id);
  for (const o of active) {
    const acc = accrued(o, nowMs);
    const avail = pool.get(o.hotkey) ?? 0;
    const paid = Math.min(acc, avail);
    pool.set(o.hotkey, avail - paid);
    out.set(o.id, { accrued: acc, paid, owed: acc - paid });
  }
  return out;
}

/** End date of a term: start + months, same day of month (clamped). */
export function addMonths(date: string, months: number): string {
  const d = new Date(date + "T00:00:00Z");
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}
