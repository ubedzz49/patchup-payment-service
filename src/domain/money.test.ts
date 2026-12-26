import { describe, expect, it } from "vitest";
import { priceSitting, settle } from "./money.js";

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
