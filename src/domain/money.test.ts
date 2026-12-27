import { describe, expect, it } from "vitest";
import { normalizePayerPhone, pickCredit, priceSitting, remainingTotal, settle } from "./money.js";

const lines = [
  { expertId: "psy", ratePaise: 500 },
  { expertId: "sch", ratePaise: 500 },
];
const sum = (s: ReturnType<typeof settle>) => s.refund + s.platform + s.experts.reduce((n, e) => n + e.amount, 0);

describe("priceSitting", () => {
  it("is minutes times the sum of rates", () => {
    expect(priceSitting(60, lines)).toBe(60_000);
    expect(priceSitting(15, [{ expertId: "x", ratePaise: 0 }])).toBe(0);
  });
});

describe("settle", () => {
  it("takes 20% from each expert and refunds nothing for a full sitting", () => {
    const s = settle(60_000, lines, 60, ["psy", "sch"], false);
    expect(s).toEqual({ refund: 0, platform: 12_000, experts: [{ expertId: "psy", amount: 24_000 }, { expertId: "sch", amount: 24_000 }] });
  });
  it("refunds unused minutes (49 of 60)", () => {
    const s = settle(60_000, lines, 49, ["psy", "sch"], false);
    expect(s.refund).toBe(11 * 1000);
    expect(sum(s)).toBe(60_000);
  });
  it("refunds an absent expert's share", () => {
    const s = settle(60_000, lines, 60, ["psy"], false);
    expect(s.experts).toEqual([{ expertId: "psy", amount: 24_000 }]);
    expect(s.refund).toBe(30_000);
    expect(sum(s)).toBe(60_000);
  });
  it("keeps 10% when a party never joins: 8% experts by rate, 2% platform", () => {
    const s = settle(90_000, [{ expertId: "psy", ratePaise: 1000 }, { expertId: "sch", ratePaise: 500 }], 0, ["psy", "sch"], true);
    expect(s.refund).toBe(81_000);
    expect(s.experts).toEqual([{ expertId: "psy", amount: 4800 }, { expertId: "sch", amount: 2400 }]);
    expect(s.platform).toBe(1800);
    expect(sum(s)).toBe(90_000);
  });
  it("still balances with awkward amounts", () => {
    const s = settle(10_001, [{ expertId: "a", ratePaise: 300 }, { expertId: "b", ratePaise: 700 }, { expertId: "c", ratePaise: 100 }], 0, ["a", "b", "c"], true);
    expect(sum(s)).toBe(10_001);
  });
});

describe("v7 someone else pays", () => {
  it("uses the case's sponsor credit before a gift, and only when it covers the whole sitting", () => {
    const pots = [{ id: "big", available: 5000 }, { id: "small", available: 1500 }];
    expect(pickCredit(1200, pots, [{ id: "gift", available: 9000 }])?.id).toBe("small");
    expect(pickCredit(6000, pots, [{ id: "gift", available: 9000 }])?.id).toBe("gift");
    expect(pickCredit(9500, pots, [{ id: "gift", available: 9000 }])).toBeNull();
    expect(pickCredit(0, pots, [])).toBeNull();
  });
  it("adds up what's left to pay, skipping paid, finished and free sittings", () => {
    const r = [{ expertId: "a", ratePaise: 1000 }];
    const sittings = [
      { billable: true, status: "planned", minutes: 15, experts: r },
      { billable: true, status: "paid", minutes: 60, experts: r },
      { billable: false, status: "planned", minutes: 10, experts: r },
      { billable: true, status: "scheduled", minutes: 60, experts: r },
      { billable: true, status: "completed", minutes: 60, experts: r },
    ];
    expect(remainingTotal(sittings, new Set(["s4"]), ["s1", "s2", "s3", "s4", "s5"])).toBe(15_000);
  });
  it("accepts Indian mobiles and numbers abroad", () => {
    expect(normalizePayerPhone("98765 43210")).toBe("9876543210");
    expect(normalizePayerPhone("+91 98765 43210")).toBe("9876543210");
    expect(normalizePayerPhone("+971 50 123 4567")).toBe("+971501234567");
    expect(normalizePayerPhone("12345")).toBeNull();
    expect(normalizePayerPhone("+12")).toBeNull();
  });
});
