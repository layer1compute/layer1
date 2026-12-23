import { describe, expect, it } from "vitest";
import { accrued, addDays, addMonths, parseTerm, termEnd, computeWeights, minerIncentive, MONTH_DAYS, splitDelivery, standing, U16_MAX, type Delivered, type Obligation, type Payee } from "../src/ledger";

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
    const { rows } = computeWeights({ obligations: [contract({ stage: "signed", start_date: null, end_date: null })], payees: [], delivered: [], inputs, treasuryHotkey: T, nowMs: now, catchupDays: 1 });
    expect(rows).toEqual([expect.objectContaining({ hotkey: T, u16: U16_MAX })]);
  });
  it("adds months to a term", () => {
    expect(addMonths("2026-12-18", 36)).toBe("2029-12-18");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addDays("2026-12-07", 14)).toBe("2026-12-21");
    expect(addDays("2026-12-25", 10)).toBe("2027-01-04");
    expect(termEnd("2026-12-07", { term_days: 14, term_months: null })).toBe("2026-12-21");
    expect(termEnd("2026-12-18", { term_days: null, term_months: 36 })).toBe("2029-12-18");
    expect(parseTerm({ term_days: 14 })).toEqual({ term_months: null, term_days: 14 });
    expect(parseTerm({ term_months: "36" })).toEqual({ term_months: 36, term_days: null });
    expect(typeof parseTerm({})).toBe("string");
    expect(typeof parseTerm({ term_days: 14, term_months: 1 })).toBe("string");
    expect(typeof parseTerm({ term_days: 0 })).toBe("string");
    expect(typeof parseTerm({ term_days: 1.5 })).toBe("string");
  });
});

const paid = (d: Partial<Delivered>): Delivered => ({ obligation_id: 1, hotkey: P, usd: 0, alpha: 0, ...d });

describe("computeWeights", () => {
  // Payments in these tests are to contract 1 unless they say otherwise.
  const run = (obligations: Obligation[], delivered = [] as Partial<Delivered>[], i: typeof inputs | null = inputs, payees: Payee[] = []) =>
    computeWeights({ obligations, payees, delivered: delivered.map(paid), inputs: i, treasuryHotkey: T, nowMs: now, catchupDays: 1 });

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

describe("payments are tracked per contract", () => {
  const Q = "5Partner";
  const split: Payee[] = [{ obligation_id: 1, hotkey: P, share: 60 }, { obligation_id: 1, hotkey: Q, share: 40 }];
  const run = (payees: Payee[], delivered: Partial<Delivered>[] = [], obligations = [contract()]) =>
    computeWeights({ obligations, payees, delivered: delivered.map(paid), inputs, treasuryHotkey: T, nowMs: now, catchupDays: 1 });
  const frac = (rows: { hotkey: string; frac: number }[], hk: string) => rows.find((r) => r.hotkey === hk)?.frac ?? 0;

  it("splits a contract between payees by share", () => {
    // $30k accrued, $20k already paid 60/40: $10k owed, $6k and $4k.
    const { rows } = run(split, [{ hotkey: P, usd: 12_000 }, { hotkey: Q, usd: 8_000 }]);
    expect(frac(rows, P)).toBeCloseTo(6_000 / 20_000, 6);
    expect(frac(rows, Q)).toBeCloseTo(4_000 / 20_000, 6);
  });

  it("a payee that fell behind is caught up without taking from the other", () => {
    // P is fully paid its 60% ($18k). Q got $2k of its $12k. Only Q is owed.
    const { rows } = run(split, [{ hotkey: P, usd: 18_000 }, { hotkey: Q, usd: 2_000 }]);
    expect(frac(rows, P)).toBe(0);
    expect(frac(rows, Q)).toBeCloseTo(10_000 / 20_000, 6);
  });

  it("changing the payout hotkey does not pay the contract again", () => {
    // $28k of $30k was paid to P; the contract now pays NEW. Only $2k is owed.
    const { rows } = run([{ obligation_id: 1, hotkey: "5New", share: 1 }], [{ hotkey: P, usd: 28_000 }]);
    expect(frac(rows, "5New")).toBeCloseTo(2_000 / 20_000, 6);
    expect(frac(rows, P)).toBe(0);
  });

  it("changing shares never pays more than the contract is owed", () => {
    // Paid 100% to P so far ($30k of $30k); now 50/50 with Q. Nothing is owed.
    const { rows } = run([{ obligation_id: 1, hotkey: P, share: 1 }, { obligation_id: 1, hotkey: Q, share: 1 }], [{ hotkey: P, usd: 30_000 }]);
    expect(rows).toEqual([expect.objectContaining({ hotkey: T, u16: U16_MAX })]);
  });

  it("a deleted contract's payments do not count against a new one on the same hotkey", () => {
    // Contract 1 is gone; its $28k stays tied to id 1. Contract 5 on the same hotkey is owed in full.
    const c5 = contract({ id: 5, start_date: "2027-01-21" }); // 10 days = $10k
    const { rows } = run([{ obligation_id: 5, hotkey: P, share: 1 }], [{ obligation_id: 1, hotkey: P, usd: 28_000 }], [c5]);
    expect(frac(rows, P)).toBeCloseTo(10_000 / 20_000, 6);
  });

  it("one hotkey paid under two contracts gets the sum", () => {
    const c2 = contract({ id: 3 });
    const { rows } = run([{ obligation_id: 1, hotkey: P, share: 1 }, { obligation_id: 3, hotkey: P, share: 1 }],
      [{ usd: 25_000 }, { obligation_id: 3, usd: 29_000 }], [contract(), c2]);
    expect(frac(rows, P)).toBeCloseTo(6_000 / 20_000, 6);
  });

  it("reports each contract's standing and each payee's", () => {
    const { byObligation } = standing([contract()], split, [paid({ hotkey: P, usd: 12_000 }), paid({ hotkey: Q, usd: 8_000 })], now);
    const st = byObligation.get(1)!;
    expect(st.accrued).toBeCloseTo(30_000, 6);
    expect(st.paid).toBe(20_000);
    expect(st.owed).toBeCloseTo(10_000, 6);
    expect(st.payees.map((p) => [p.hotkey, +p.share.toFixed(2), Math.round(p.owed)])).toEqual([[P, 0.6, 6000], [Q, 0.4, 4000]]);
  });
});

describe("splitDelivery", () => {
  const claim = (obligation_id: number, want_usd: number, hotkey = E) => ({ obligation_id, kind: "expense" as const, hotkey, want_usd });
  it("splits a payment across a hotkey's obligations by what each still wants", () => {
    expect(splitDelivery(E, [claim(10, 300), claim(11, 100), claim(12, 0)])).toEqual([{ obligation_id: 10, frac: 0.75 }, { obligation_id: 11, frac: 0.25 }]);
  });
  it("credits the first obligation when nothing is wanted", () => {
    expect(splitDelivery(E, [claim(11, 0), claim(10, 0)])).toEqual([{ obligation_id: 10, frac: 1 }]);
  });
  it("splits a hotkey that is both a contract payee and an open-tier provider by what each is owed", () => {
    const open = { obligation_id: -1, kind: "open" as const, hotkey: E, want_usd: 100 };
    expect(splitDelivery(E, [claim(10, 300), open])).toEqual([{ obligation_id: 10, frac: 0.75 }, { obligation_id: -1, frac: 0.25 }]);
    // nothing owed anywhere: the contract, not the open tier, is credited
    expect(splitDelivery(E, [claim(10, 0), { ...open, want_usd: 0 }])).toEqual([{ obligation_id: 10, frac: 1 }]);
  });
  it("credits a replaced payee's payment to the contract it was last paid under", () => {
    expect(splitDelivery("5Old", [claim(10, 300)], 7)).toEqual([{ obligation_id: 7, frac: 1 }]);
    expect(splitDelivery(T, [claim(10, 300)])).toEqual([{ obligation_id: 0, frac: 1 }]);
  });
});

describe("minerIncentive", () => {
  it("is the emission of every UID without a validator permit", () => {
    expect(minerIncentive([0, 60, 40], [false, false, false], [0, 39321, 26214])).toEqual([0, 60, 40]);
  });
  it("never counts a validator's dividends as miner pay", () => {
    // SN133 on 2026-12-07: UIDs 0 and 1 are validators paid dividends only; UID 2 earned all the incentive.
    const inc = minerIncentive([110.5251, 34.5553, 145.0804], [true, true, false], [0, 0, 65535]);
    expect(inc).toEqual([0, 0, 145.0804]);
  });
  it("does not count dividends paid to a staked UID without a permit", () => {
    // Netuid 135 on 2026-12-08 (Null consensus): UID 1 is an outside root validator with no permit
    // and no incentive, paid 27.57 alpha of dividends; UIDs 2 and 4 earned the incentive.
    const inc = minerIncentive([119.98, 27.57, 132.9, 0, 14.75, 0], [true, false, false, false, false, false], [0, 0, 58996, 0, 6537, 0]);
    expect(inc).toEqual([0, 0, 132.9, 0, 14.75, 0]);
  });
  it("gives a UID that both validates and mines its part of the incentive vector", () => {
    // UID 0 holds a permit and 25% of incentive; UID 1 (no permit) was paid 90 for its 75%.
    expect(minerIncentive([500, 90], [true, false], [16384, 49151])[0]).toBeCloseTo(30, 2);
  });
});
