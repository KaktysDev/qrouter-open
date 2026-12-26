import { NextResponse } from "next/server";
import { isStripeConfigured } from "@/lib/stripe";

/** The answer while payments cannot be taken here; null once they can. */
export function billingUnavailable() {
  if (isStripeConfigured()) return null;
  return NextResponse.json(
    { error: { type: "billing_unavailable", message: "Buying credits is not available yet." } },
    { status: 503 },
  );
}
