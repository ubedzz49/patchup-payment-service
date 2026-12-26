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
