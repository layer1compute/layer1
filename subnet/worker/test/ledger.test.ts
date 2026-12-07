import { describe, expect, it } from "vitest";
import { accrued, addMonths, allocateFifo, computeWeights, MONTH_DAYS, U16_MAX, type Obligation } from "../src/ledger";

const T = "5Treasury";
const E = "5Expense";
const P = "5Provider";
const now = Date.parse("2027-01-31T00:00:00Z");

const contract = (o: Partial<Obligation> = {}): Obligation => ({
  id: 1, kind: "contract", hotkey: P, title: "B300", usd_monthly: 30_437.5, usd_amount: null,
  start_date: "2027-01-01", end_date: "2029-12-31", status: "active", ...o,
});
const expense = (o: Partial<Obligation> = {}): Obligation => ({
  id: 2, kind: "expense", hotkey: E, title: "colo", usd_monthly: null, usd_amount: 1000,
  start_date: "2027-01-15", end_date: null, status: "active", ...o,
});
// budget = 10_000 alpha/day * 0.01 TAO * $200 = $20,000/day
const inputs = { block: 1, miner_alpha_per_day: 10_000, moving_price_tao: 0.01, tao_usd: 200 };

describe("accrued", () => {
  it("accrues a contract per day", () => {
    expect(accrued(contract(), now)).toBeCloseTo((30_437.5 * 30) / MONTH_DAYS, 6); // $30,000
  });
  it("stops at end_date and ignores void", () => {
    expect(accrued(contract({ end_date: "2027-01-11" }), now)).toBeCloseTo(10_000, 6);
    expect(accrued(contract({ status: "void" }), now)).toBe(0);
  });
  it("owes an expense in full from its date, not before", () => {
    expect(accrued(expense(), now)).toBe(1000);
    expect(accrued(expense({ start_date: "2027-02-01" }), now)).toBe(0);
  });
});

describe("stages", () => {
  it("only active and complete contracts accrue", () => {
    expect(accrued(contract({ stage: "signed", start_date: null, end_date: null }), now)).toBe(0);
    expect(accrued(contract({ stage: "sourcing", start_date: null, end_date: null }), now)).toBe(0);
    expect(accrued(contract({ stage: "active" }), now)).toBeCloseTo(30_000, 6);
    expect(accrued(contract({ stage: "complete", end_date: "2027-01-11" }), now)).toBeCloseTo(10_000, 6);
  });
  it("a signed contract sends everything to treasury", () => {
    const { rows } = computeWeights({ obligations: [contract({ stage: "signed", start_date: null, end_date: null })], delivered: [], inputs, treasuryHotkey: T, nowMs: now, catchupDays: 1 });
    expect(rows).toEqual([expect.objectContaining({ hotkey: T, u16: U16_MAX })]);
  });
  it("adds months to a term", () => {
    expect(addMonths("2026-12-18", 36)).toBe("2029-12-18");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
  });
});

describe("computeWeights", () => {
  const run = (obligations: Obligation[], delivered = [] as { hotkey: string; usd: number; alpha: number }[], i: typeof inputs | null = inputs) =>
    computeWeights({ obligations, delivered, inputs: i, treasuryHotkey: T, nowMs: now, catchupDays: 1 });

  it("sums to u16 max and gives the rest to treasury", () => {
    const { rows, budget_usd_day } = run([contract(), expense()], [{ hotkey: P, usd: 25_000, alpha: 0 }]);
    expect(budget_usd_day).toBeCloseTo(20_000);
    expect(rows.reduce((s, r) => s + r.u16, 0)).toBe(U16_MAX);
    const p = rows.find((r) => r.hotkey === P)!;
    expect(p.frac).toBeCloseTo(5_000 / 20_000, 6); // $5k owed over 1 day of $20k budget
    expect(rows.find((r) => r.hotkey === E)!.frac).toBeCloseTo(1000 / 20_000, 6);
    expect(rows.find((r) => r.hotkey === T)!.frac).toBeCloseTo(0.7, 6);
  });

  it("pays contracts before expenses when emission falls short", () => {
    const { rows } = run([contract(), expense()]); // $30k owed > $20k budget
    expect(rows.find((r) => r.hotkey === P)!.u16).toBe(U16_MAX);
    expect(rows.find((r) => r.hotkey === E)).toBeUndefined();
    expect(rows.find((r) => r.hotkey === T)).toBeUndefined();
  });

  it("pro-rates within a tier", () => {
    const c2 = contract({ id: 3, hotkey: "5P2" });
    const { rows } = run([contract(), c2]);
    const a = rows.find((r) => r.hotkey === P)!.u16;
    const b = rows.find((r) => r.hotkey === "5P2")!.u16;
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
    expect(rows.reduce((s, r) => s + r.u16, 0)).toBe(U16_MAX);
  });

  it("gives zero weight when over-delivered", () => {
    const { rows } = run([contract()], [{ hotkey: P, usd: 40_000, alpha: 0 }]);
    expect(rows).toEqual([expect.objectContaining({ hotkey: T, u16: U16_MAX })]);
  });

  it("sends everything to treasury with no price report", () => {
    const { rows } = run([contract()], [], null);
    expect(rows).toEqual([expect.objectContaining({ hotkey: T, u16: U16_MAX })]);
  });

  it("raises weight when alpha price drops (self-correcting)", () => {
    const hi = run([contract()], [{ hotkey: P, usd: 25_000, alpha: 0 }]).rows.find((r) => r.hotkey === P)!.frac;
    const lo = run([contract()], [{ hotkey: P, usd: 25_000, alpha: 0 }], { ...inputs, tao_usd: 100 }).rows.find((r) => r.hotkey === P)!.frac;
    expect(lo).toBeCloseTo(hi * 2, 6);
  });
});

describe("allocateFifo", () => {
  it("pays oldest obligation on a hotkey first", () => {
    const e1 = expense({ id: 10, start_date: "2027-01-02", usd_amount: 500 });
    const e2 = expense({ id: 11, start_date: "2027-01-03", usd_amount: 500 });
    const m = allocateFifo([e2, e1], [{ hotkey: E, usd: 700, alpha: 0 }], now);
    expect(m.get(10)).toEqual({ accrued: 500, paid: 500, owed: 0 });
    expect(m.get(11)).toEqual({ accrued: 500, paid: 200, owed: 300 });
  });
});
