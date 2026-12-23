// Pure ledger and weight math. No I/O, so it is unit-tested directly.
//
// Model: every obligation is a USD amount owed under one record.
//   contract: accrues usd_monthly continuously from start_date to end_date. It is paid to
//             one or more payee hotkeys, each with a share of the contract.
//   expense:  usd_amount owed in full from its date; always paid to the expense hotkey.
// Each epoch the validator records the alpha each hotkey received and credits it to an
// obligation at that epoch's price, so payments are tracked per obligation, not per hotkey.
// Owed = accrued - paid. Weights pay owed back over CATCHUP_DAYS, contracts first, then the
// open tier (node providers), then expenses; the treasury row takes whatever is left. On chain
// that remainder is weighted to the owner UID and burned. Price moves self-correct: a cheaper
// alpha raises the weight.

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
  moving_price_tao: number; // TAO per alpha: the gamma mark, min(gamma price, pool price)
  tao_usd: number;
}

/** A hotkey paid under an obligation. Shares are relative (60/40 and 3/2 mean the same). */
export interface Payee {
  obligation_id: number;
  hotkey: string;
  share: number;
}

/** Total paid to one hotkey under one obligation. obligation_id 0 = not tied to any. */
export interface Delivered {
  obligation_id: number;
  hotkey: string;
  usd: number;
  alpha: number;
}

/** What one payee should still receive under one obligation. */
export interface Claim {
  obligation_id: number; // -1 = what a hotkey is owed as a node provider (open tier)
  kind: Kind | "open";
  hotkey: string;
  want_usd: number;
}

export interface PayeeStanding {
  hotkey: string;
  share: number; // normalised, sums to 1 across the obligation's payees
  paid: number;
  owed: number;
}

export interface Standing {
  accrued: number;
  paid: number; // everything ever paid under this obligation, to any hotkey
  owed: number; // accrued - paid; negative when over-paid
  payees: PayeeStanding[];
}

export interface WeightRow {
  hotkey: string;
  role: "contract" | "open" | "expense" | "treasury";
  owed_usd: number;
  frac: number;
  u16: number;
}

/**
 * Milliseconds for a YYYY-MM-DD date, or NaN if it isn't a real calendar date. JavaScript's
 * own parser rolls 2026-02-31 over to March 3; that would silently move accrual, so an
 * impossible date becomes NaN here and the validator falls back to the treasury.
 */
const ts = (d: string) => {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(d + "T00:00:00Z") : NaN;
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d ? t : NaN;
};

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

/**
 * Where every obligation stands, and what each payee should still receive.
 *
 * A payee's claim is its share of what has accrued, less what that hotkey has been paid
 * under this obligation. Claims are then capped so they never add up to more than the
 * obligation as a whole is owed. The cap is what makes payee changes safe: payments made
 * to a hotkey that has since been replaced or removed still count against the contract.
 */
export function standing(
  obligations: Obligation[],
  payees: Payee[],
  delivered: Delivered[],
  nowMs: number,
): { claims: Claim[]; byObligation: Map<number, Standing> } {
  const claims: Claim[] = [];
  const byObligation = new Map<number, Standing>();
  for (const o of obligations) {
    const acc = accrued(o, nowMs);
    const mine = delivered.filter((d) => d.obligation_id === o.id);
    const paid = mine.reduce((s, d) => s + d.usd, 0);
    const owed = acc - paid;
    let ps = payees.filter((p) => p.obligation_id === o.id && p.share > 0);
    if (!ps.length) ps = [{ obligation_id: o.id, hotkey: o.hotkey, share: 1 }];
    const shareSum = ps.reduce((s, p) => s + p.share, 0);
    const rows = ps.map((p) => {
      const share = p.share / shareSum;
      const paidTo = mine.filter((d) => d.hotkey === p.hotkey).reduce((s, d) => s + d.usd, 0);
      return { hotkey: p.hotkey, share, paid: paidTo, raw: Math.max(0, share * acc - paidTo) };
    });
    const rawSum = rows.reduce((s, r) => s + r.raw, 0);
    const scale = owed <= 0 || rawSum <= 0 ? 0 : Math.min(1, owed / rawSum);
    byObligation.set(o.id, {
      accrued: acc,
      paid,
      owed,
      payees: rows.map((r) => ({ hotkey: r.hotkey, share: r.share, paid: r.paid, owed: r.raw * scale })),
    });
    if (o.status !== "active") continue;
    for (const r of rows) claims.push({ obligation_id: o.id, kind: o.kind, hotkey: r.hotkey, want_usd: r.raw * scale });
  }
  return { claims, byObligation };
}

/**
 * Split what a hotkey received in one epoch across the obligations it is paid under, in
 * proportion to what each still wants. With nothing wanted it goes to the hotkey's first
 * obligation; a hotkey that is no longer a payee is credited to `lastObligationId` (the
 * obligation it was last paid under), so a payment in flight during a payee change still
 * counts against the right contract. 0 = not tied to any obligation (the treasury).
 */
export function splitDelivery(hotkey: string, claims: Claim[], lastObligationId = 0): Array<{ obligation_id: number; frac: number }> {
  const mine = claims.filter((c) => c.hotkey === hotkey);
  if (!mine.length) return [{ obligation_id: lastObligationId, frac: 1 }];
  const total = mine.reduce((s, c) => s + c.want_usd, 0);
  if (total <= 0) {
    const ids = mine.map((c) => c.obligation_id).filter((id) => id > 0);
    return [{ obligation_id: ids.length ? Math.min(...ids) : mine[0].obligation_id, frac: 1 }]; // a contract before the open tier
  }
  const out = new Map<number, number>();
  for (const c of mine) if (c.want_usd > 0) out.set(c.obligation_id, (out.get(c.obligation_id) ?? 0) + c.want_usd / total);
  return [...out].map(([obligation_id, frac]) => ({ obligation_id, frac }));
}

/**
 * Miner incentive per UID, in the units of `emission`.
 *
 * The chain's per-UID emission is incentive plus validator dividends. Under Null consensus
 * every UID with stake earns dividends, permit or not, so a UID with no part of the chain's
 * incentive vector has no incentive: whatever it was emitted is dividends (on netuid 135 an
 * outside root validator's UID is paid this way). A UID that has incentive and no permit is
 * measured directly from its emission. A UID with a permit is not measured by subtraction
 * (the dividend records don't cover every kind of dividend); it gets its part of the
 * incentive vector, scaled from the UIDs measured directly.
 */
export function minerIncentive(emission: number[], permit: boolean[], incentiveShare: number[]): number[] {
  let measured = 0, measuredShare = 0;
  const shareOf = (uid: number) => incentiveShare[uid] ?? 0;
  emission.forEach((e, uid) => {
    if (!permit[uid] && shareOf(uid) > 0) { measured += e; measuredShare += shareOf(uid); }
  });
  return emission.map((e, uid) => {
    const share = shareOf(uid);
    if (share <= 0) return 0;
    if (!permit[uid]) return e;
    return measuredShare > 0 ? (measured * share) / measuredShare : 0;
  });
}

export function computeWeights(args: {
  obligations: Obligation[];
  payees: Payee[];
  delivered: Delivered[];
  inputs: Inputs | null;
  treasuryHotkey: string;
  nowMs: number;
  catchupDays: number;
  /** Open-tier hotkeys and what each is owed; paid after contracts, before expenses. */
  open?: Array<{ hotkey: string; owed: number }>;
}): { rows: WeightRow[]; budget_usd_day: number } {
  const { obligations, payees, delivered, inputs, treasuryHotkey, nowMs, catchupDays } = args;
  const { claims } = standing(obligations, payees, delivered, nowMs);
  const budget = inputs ? budgetUsdPerDay(inputs) : 0;

  // One row per hotkey per tier: a hotkey paid under several obligations gets the sum.
  const want = (kind: Kind) => {
    const by = new Map<string, number>();
    for (const c of claims) {
      if (c.kind !== kind || c.hotkey === treasuryHotkey) continue;
      by.set(c.hotkey, (by.get(c.hotkey) ?? 0) + c.want_usd);
    }
    return [...by].map(([hotkey, owed]) => ({ hotkey, owed, frac: budget > 0 ? owed / catchupDays / budget : 0 }));
  };

  const open = (args.open ?? [])
    .filter((o) => o.hotkey !== treasuryHotkey && o.owed > 0)
    .map((o) => ({ hotkey: o.hotkey, owed: o.owed, frac: budget > 0 ? o.owed / catchupDays / budget : 0 }));
  // Each tier is scaled to what the tiers before it left.
  const tiers: Array<{ kind: WeightRow["role"]; rows: ReturnType<typeof want> }> = [
    { kind: "contract", rows: want("contract") },
    { kind: "open", rows: open },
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

/** End date of a term given in days. */
export function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** End date of a contract: start + its term, which is in days or in whole months. */
export function termEnd(start: string, t: { term_months?: number | null; term_days?: number | null }): string {
  return t.term_days ? addDays(start, t.term_days) : addMonths(start, Number(t.term_months));
}

/** A contract term: exactly one of term_days (1-3660) or term_months (1-120). */
export function parseTerm(b: { term_months?: unknown; term_days?: unknown }): { term_months: number | null; term_days: number | null } | string {
  const has = (v: unknown) => v != null && v !== "";
  if (has(b.term_days) === has(b.term_months)) return "give the term as term_days or term_months (one of them)";
  if (has(b.term_days)) {
    const d = Number(b.term_days);
    return Number.isInteger(d) && d > 0 && d <= 3660 ? { term_months: null, term_days: d } : "term_days must be a whole number from 1 to 3660";
  }
  const m = Number(b.term_months);
  return Number.isInteger(m) && m > 0 && m <= 120 ? { term_months: m, term_days: null } : "term_months must be a whole number from 1 to 120";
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
