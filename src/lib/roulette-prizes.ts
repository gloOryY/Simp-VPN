/** Public odds: integer weights out of 100,000, not a client-side draw. */
export const ROULETTE_PRIZES = [
  {kind:"empty",value:0,weight:70000},
  {kind:"discount",value:1,weight:9000}, {kind:"discount",value:3,weight:5000},
  {kind:"discount",value:5,weight:2500}, {kind:"discount",value:10,weight:1000},
  {kind:"discount",value:15,weight:300}, {kind:"discount",value:20,weight:100},
  {kind:"cash",value:1,weight:6000}, {kind:"cash",value:2,weight:2800},
  {kind:"cash",value:3,weight:1400}, {kind:"cash",value:4,weight:700},
  {kind:"cash",value:5,weight:600}, {kind:"cash",value:10,weight:300},
  {kind:"cash",value:15,weight:150}, {kind:"cash",value:20,weight:100},
  {kind:"cash",value:50,weight:40}, {kind:"cash",value:100,weight:10},
] as const;
export const TOTAL_WEIGHT = 100_000;
export const SPIN_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const DISCOUNT_DURATION_MS = 10 * 60 * 60 * 1000;
export function prizeForTicket(ticket: number) {
  if (!Number.isInteger(ticket) || ticket < 0 || ticket >= TOTAL_WEIGHT) throw new Error("invalid_ticket");
  let remaining = ticket;
  for (const prize of ROULETTE_PRIZES) { if (remaining < prize.weight) return prize; remaining -= prize.weight; }
  throw new Error("invalid_weights");
}
export function discountPrice(kopecks: number, percent: number) {
  return Math.floor(kopecks * (100 - percent) / 100);
}
