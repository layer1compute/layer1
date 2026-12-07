import { describe, expect, it } from "vitest";
import { failSafe, guardRows, parseRegistry, realDate, rowsValid } from "../src/guard";
import { computeWeights, U16_MAX, type Obligation } from "../src/ledger";

const T = "5Treasury", M = "5Miner", X = "5Attacker", E = "5Expense";
const registry = parseRegistry(JSON.stringify([
  { hotkey: M, coldkey: "5MinerCold", max_usd_month: 30_437.5, label: "miner" }, // $1,000/day x2 = $2,000/day cap
  { hotkey: E, coldkey: "5ExpenseCold", max_usd_day: 500 },
]), 2);
const owners = new Map<string, string | null>([[M, "5MinerCold"], [E, "5ExpenseCold"], [X, "5AttackerCold"]]);
const row = (hotkey: string, u16: number, role: "contract" | "expense" | "treasury" = "contract") => ({ hotkey, role, owed_usd: 0, frac: u16 / U16_MAX, u16 });
const sum = (rs: { u16: number }[]) => rs.reduce((s, r) => s + r.u16, 0);

describe("guardRows", () => {
  it("sends a hotkey that is not in the registry to the treasury", () => {
    const g = guardRows({ rows: [row(X, 60_000), row(T, 5_535, "treasury")], treasuryHotkey: T, registry, owners, budgetUsdDay: 10_000 });
    expect(g.rows).toEqual([{ hotkey: T, role: "treasury", u16: U16_MAX }]);
    expect(g.blocked[0]).toMatchObject({ hotkey: X, reason: "not in payable registry" });
  });

  it("blocks a registered hotkey whose on-chain owner is someone else (squatted)", () => {
    const g = guardRows({ rows: [row(M, 1_000), row(T, U16_MAX - 1_000, "treasury")], treasuryHotkey: T, registry, owners: new Map([[M, "5Squatter"]]), budgetUsdDay: 10_000 });
    expect(g.rows).toEqual([{ hotkey: T, role: "treasury", u16: U16_MAX }]);
    expect(g.blocked[0].reason).toContain("5Squatter");
  });

  it("blocks a hotkey nobody owns yet", () => {
    const g = guardRows({ rows: [row(M, 1_000), row(T, U16_MAX - 1_000, "treasury")], treasuryHotkey: T, registry, owners: new Map([[M, null]]), budgetUsdDay: 10_000 });
    expect(g.blocked).toHaveLength(1);
  });

  it("caps a hotkey's payout per day and gives the excess to the treasury", () => {
    // budget $10,000/day; miner cap $2,000/day = 20% of the weight
    const g = guardRows({ rows: [row(M, U16_MAX)], treasuryHotkey: T, registry, owners, budgetUsdDay: 10_000 });
    const m = g.rows.find((r) => r.hotkey === M)!;
    expect(m.u16).toBe(Math.floor(0.2 * U16_MAX));
    expect(sum(g.rows)).toBe(U16_MAX);
    expect(g.capped[0]).toMatchObject({ hotkey: M, from: U16_MAX });
  });

  it("leaves a legitimate payment under its cap alone", () => {
    // budget $100,000/day: miner cap $2,000 = 1,310 u16, expense cap $500 = 327 u16
    const g = guardRows({ rows: [row(M, 1_000), row(E, 200, "expense"), row(T, U16_MAX - 1_200, "treasury")], treasuryHotkey: T, registry, owners, budgetUsdDay: 100_000 });
    expect(g.rows.find((r) => r.hotkey === M)!.u16).toBe(1_000);
    expect(g.rows.find((r) => r.hotkey === E)!.u16).toBe(200);
    expect(g.capped).toHaveLength(0);
    expect(sum(g.rows)).toBe(U16_MAX);
    expect(g.blocked).toHaveLength(0);
  });

  it("an empty registry pays nobody but the treasury", () => {
    const g = guardRows({ rows: [row(M, 30_000), row(T, U16_MAX - 30_000, "treasury")], treasuryHotkey: T, registry: new Map(), owners, budgetUsdDay: 10_000 });
    expect(g.rows).toEqual([{ hotkey: T, role: "treasury", u16: U16_MAX }]);
  });
});

describe("fail-safe", () => {
  it("rejects rows that don't sum to U16_MAX or contain NaN", () => {
    expect(rowsValid([{ u16: NaN }])).toBe(false);
    expect(rowsValid([{ u16: 100 }])).toBe(false);
    expect(rowsValid([])).toBe(false);
    expect(rowsValid(failSafe(T))).toBe(true);
  });

  it("a bad date in the ledger yields invalid rows (so the validator falls back to treasury)", () => {
    const bad: Obligation = { id: 1, kind: "contract", hotkey: M, title: "x", usd_monthly: 1000, usd_amount: null, stage: "active", start_date: "2026-02-31", end_date: null, status: "active" };
    const { rows } = computeWeights({ obligations: [bad], payees: [], delivered: [], inputs: { block: 1, miner_alpha_per_day: 1000, moving_price_tao: 0.01, tao_usd: 200 }, treasuryHotkey: T, nowMs: Date.parse("2026-12-07T00:00:00Z"), catchupDays: 1 });
    expect(rowsValid(rows)).toBe(false);
  });

  it("an impossible end date also falls back", () => {
    const bad: Obligation = { id: 1, kind: "contract", hotkey: M, title: "x", usd_monthly: 1000, usd_amount: null, stage: "active", start_date: "2026-12-01", end_date: "2027-13-01", status: "active" };
    const { rows } = computeWeights({ obligations: [bad], payees: [], delivered: [], inputs: { block: 1, miner_alpha_per_day: 1000, moving_price_tao: 0.01, tao_usd: 200 }, treasuryHotkey: T, nowMs: Date.parse("2026-12-07T00:00:00Z"), catchupDays: 1 });
    expect(rowsValid(rows)).toBe(false);
  });

  it("realDate rejects impossible dates", () => {
    expect(realDate("2026-12-07")).toBe(true);
    expect(realDate("2026-02-31")).toBe(false);
    expect(realDate("2026-13-01")).toBe(false);
    expect(realDate("1970-01-01")).toBe(true);
  });
});

describe("parseRegistry", () => {
  it("rejects entries without a coldkey or cap", () => {
    expect(() => parseRegistry(JSON.stringify([{ hotkey: M }]), 2)).toThrow();
  });
});
