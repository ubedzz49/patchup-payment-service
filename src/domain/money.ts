// all money is integer paise
export const PLATFORM_FEE_BPS = 2000; // 20% of each expert's earning, taken from the expert's side
export const NO_JOIN_KEEP_BPS = 1000; // a party never joined: 10% of the sitting amount is kept
export const NO_JOIN_EXPERT_BPS = 800; // ...8% of it to the experts by rate ratio, the other 2% to Patch Up

export interface RateLine {
  expertId: string;
  ratePaise: number;
}

export function priceSitting(minutes: number, lines: RateLine[]): number {
  return lines.reduce((n, l) => n + l.ratePaise * minutes, 0);
}

const bps = (amount: number, b: number) => Math.round((amount * b) / 10_000);

export interface Settlement {
  refund: number;
  platform: number;
  experts: { expertId: string; amount: number }[];
}

// splits what was paid for one sitting once it is over. Normal case: each expert who attended
// earns rate x minutes actually held, minus the 20% fee; whatever was not earned goes back to the
// payer (unused minutes and absent experts). No-join case: 90% back, 8% to the attending experts
// in the ratio of their rates, 2% to Patch Up
export function settle(paid: number, lines: RateLine[], billableMinutes: number, present: string[], noJoin: boolean): Settlement {
  const here = lines.filter((l) => present.includes(l.expertId));
  if (noJoin) {
    const keep = bps(paid, NO_JOIN_KEEP_BPS);
    const totalRate = here.reduce((n, l) => n + l.ratePaise, 0);
    const pool = totalRate > 0 ? bps(paid, NO_JOIN_EXPERT_BPS) : 0;
    const experts = here.map((l) => ({ expertId: l.expertId, amount: Math.floor((pool * l.ratePaise) / (totalRate || 1)) }));
    const handedOut = experts.reduce((n, e) => n + e.amount, 0);
    // rounding leftovers from the ratio split go to the platform so the books always balance
    return { refund: paid - keep, platform: keep - handedOut, experts };
  }
  let platform = 0;
  const experts = here.map((l) => {
    const earned = l.ratePaise * billableMinutes;
    const fee = bps(earned, PLATFORM_FEE_BPS);
    platform += fee;
    return { expertId: l.expertId, amount: earned - fee };
  });
  const earnedTotal = experts.reduce((n, e) => n + e.amount, 0) + platform;
  return { refund: Math.max(0, paid - earnedTotal), platform, experts };
}

// ---- v7: someone else pays
export const GIFT_MIN_PAISE = 100_00; // ₹100
export const GIFT_MAX_PAISE = 20_000_00; // ₹20,000
export const AHEAD_MAX_PAISE = 50_000_00; // a sponsor can pay ahead up to ₹50,000 for one case

export interface CreditPot {
  id: string;
  available: number;
}
// a sitting is paid from credit only when one pot covers it in full; the case's own sponsor credit
// is used before a gift, and the smallest pot that fits, so larger pots stay whole for longer sittings
export function pickCredit(amount: number, casePots: CreditPot[], giftPots: CreditPot[]): CreditPot | null {
  const fit = (pots: CreditPot[]) => pots.filter((p) => p.available >= amount).sort((a, b) => a.available - b.available)[0] ?? null;
  return amount > 0 ? (fit(casePots) ?? fit(giftPots)) : null;
}

// what is still to pay on a case if every remaining billable sitting is held in full: the
// suggested "pay ahead for the rest" amount on a sponsor's page
export function remainingTotal(sittings: { billable: boolean; status: string; minutes: number; experts: RateLine[] }[], paidSittingIds: Set<string>, ids: string[]): number {
  return sittings.reduce((n, s, i) => (s.billable && !paidSittingIds.has(ids[i]) && ["planned", "proposing", "scheduled"].includes(s.status) ? n + priceSitting(s.minutes, s.experts) : n), 0);
}

// Indian mobiles as 10 digits; numbers abroad in international form (+971…, +44…)
export function normalizePayerPhone(raw: string): string | null {
  const t = raw.trim();
  if (t.startsWith("+")) {
    const d = t.slice(1).replace(/[\s-]/g, "");
    if (!/^\d{8,15}$/.test(d)) return null;
    return d.startsWith("91") && d.length === 12 ? d.slice(2) : `+${d}`;
  }
  const d = t.replace(/\D/g, "").slice(-10);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}
