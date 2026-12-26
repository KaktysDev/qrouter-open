import { pricingDate, type describeProviderPricing } from "@/components/providers/pricing-display";

/** The price block in plain words, leaving out rows that have nothing to tell a customer. */
export function priceWords(rate: ReturnType<typeof describeProviderPricing>) {
  const details: Array<[label: string, value: string]> = [];
  if (rate.observedAt) details.push(["Price checked", pricingDate(rate.observedAt)]);
  if (rate.validUntil) {
    const until = pricingDate(rate.validUntil);
    details.push(["Valid until", until]);
  }
  // qrouter:// names QRouter's own rate, not a page anyone can open.
  if (rate.source && !rate.source.startsWith("qrouter://")) details.push(["Source", rate.source]);
  return {
    rate: rate.known ? rate.label : "Price unavailable",
    estimate: rate.estimate != null ? `$${rate.estimate.toFixed(4)}` : "Unavailable",
    details,
  };
}
