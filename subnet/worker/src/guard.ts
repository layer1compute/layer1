// Guards between the ledger and the chain. Pure functions, unit-tested.
//
// The ledger (D1, editable with the admin token) decides how much each hotkey is owed.
// These guards decide what the validator is ALLOWED to pay, from configuration that only
// changes with a Worker deploy (Cloudflare credentials), so the admin token alone can't
// redirect emission:
//   - only hotkeys in the payable registry can receive weight; anything else -> treasury
//   - each hotkey's on-chain owner must be the coldkey the registry expects
//   - each hotkey's payout is capped per day
//   - any invalid number falls back to 100% treasury (failSafe)

import { U16_MAX, MONTH_DAYS, type WeightRow } from "./ledger";

export interface PayableEntry {
  hotkey: string;
  coldkey: string; // expected SubtensorModule.Owner(hotkey)
  max_usd_day: number; // cap on what this hotkey can be paid per day
  label?: string;
}

/** Parse the PAYABLE var: [{hotkey, coldkey, max_usd_month | max_usd_day, label}]. */
export function parseRegistry(raw: string | undefined, capMult: number): Map<string, PayableEntry> {
  const out = new Map<string, PayableEntry>();
  if (!raw) return out;
  const list = JSON.parse(raw) as Array<{ hotkey: string; coldkey: string; max_usd_month?: number; max_usd_day?: number; label?: string }>;
  for (const e of list) {
    const day = e.max_usd_day ?? ((e.max_usd_month ?? 0) / MONTH_DAYS) * capMult;
    if (!e.hotkey || !e.coldkey || !(day > 0) || !Number.isFinite(day)) throw new Error(`bad PAYABLE entry for ${e.hotkey}`);
    out.set(e.hotkey, { hotkey: e.hotkey, coldkey: e.coldkey, max_usd_day: day, label: e.label });
  }
  return out;
}

export interface GuardResult {
  rows: Array<{ hotkey: string; role: WeightRow["role"]; u16: number }>;
  blocked: Array<{ hotkey: string; reason: string; u16: number }>;
  capped: Array<{ hotkey: string; from: number; to: number }>;
}

/**
 * Apply the registry, owner checks and caps to computed weight rows. Weight that can't be
 * paid goes to the treasury row. Rows must already sum to U16_MAX.
 */
export function guardRows(args: {
  rows: WeightRow[];
  treasuryHotkey: string;
  registry: Map<string, PayableEntry>;
  owners: Map<string, string | null>; // hotkey -> on-chain owner coldkey (null = unknown/none)
  budgetUsdDay: number;
}): GuardResult {
  const { rows, treasuryHotkey, registry, owners, budgetUsdDay } = args;
  const out: GuardResult["rows"] = [];
  const blocked: GuardResult["blocked"] = [];
  const capped: GuardResult["capped"] = [];
  let toTreasury = 0;
  for (const r of rows) {
    if (r.hotkey === treasuryHotkey) { toTreasury += r.u16; continue; }
    const entry = registry.get(r.hotkey);
    if (!entry) { blocked.push({ hotkey: r.hotkey, reason: "not in payable registry", u16: r.u16 }); toTreasury += r.u16; continue; }
    const owner = owners.get(r.hotkey) ?? null;
    if (owner !== entry.coldkey) { blocked.push({ hotkey: r.hotkey, reason: `on-chain owner ${owner ?? "none"} is not ${entry.coldkey}`, u16: r.u16 }); toTreasury += r.u16; continue; }
    const cap = budgetUsdDay > 0 ? Math.floor((entry.max_usd_day / budgetUsdDay) * U16_MAX) : 0;
    const u16 = Math.min(r.u16, Math.max(0, cap));
    if (u16 < r.u16) { capped.push({ hotkey: r.hotkey, from: r.u16, to: u16 }); toTreasury += r.u16 - u16; }
    if (u16 > 0) out.push({ hotkey: r.hotkey, role: r.role, u16 });
  }
  if (toTreasury > 0) out.push({ hotkey: treasuryHotkey, role: "treasury", u16: toTreasury });
  return { rows: out, blocked, capped };
}

/** True if rows are usable: finite non-negative integers summing to U16_MAX, one treasury at most. */
export function rowsValid(rows: Array<{ u16: number }>): boolean {
  if (!rows.length) return false;
  let sum = 0;
  for (const r of rows) {
    if (!Number.isInteger(r.u16) || r.u16 < 0) return false;
    sum += r.u16;
  }
  return sum === U16_MAX;
}

/** Everything to the treasury: used whenever the ledger or inputs can't be trusted. */
export function failSafe(treasuryHotkey: string): Array<{ hotkey: string; role: "treasury"; u16: number }> {
  return [{ hotkey: treasuryHotkey, role: "treasury", u16: U16_MAX }];
}

/** A real calendar date in YYYY-MM-DD (rejects 2026-02-31, 2026-13-01, ...). */
export function realDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + "T00:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}
