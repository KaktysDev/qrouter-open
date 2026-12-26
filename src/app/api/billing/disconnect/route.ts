import { NextResponse } from "next/server";
import { BILLING_ROLES, requireWorkspaceRole, resolvePrincipal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { getStripe } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { workspaceCustomerId } from "../_lib/customer";
import { billingUnavailable } from "../_lib/unavailable";

export async function DELETE(request: Request) {
  try {
    const principal = await resolvePrincipal(request);
    await requireWorkspaceRole(principal, BILLING_ROLES);
    if (principal.demo) return new NextResponse(null, { status: 204 });
    const unavailable = billingUnavailable();
    if (unavailable) return unavailable;
    const admin = createAdminClient();
    const { data: org } = await admin.from("organizations").select("stripe_customer_id").eq("id", principal.organizationId).single();
    if (org?.stripe_customer_id) {
      const stripe = getStripe();
      const customerId = await workspaceCustomerId(stripe, org.stripe_customer_id, principal.organizationId);
      if (customerId) {
        const methods = await stripe.paymentMethods.list({ customer: customerId, type: "card" });
        await Promise.all(methods.data.map((method) => stripe.paymentMethods.detach(method.id)));
      }
    }
    await admin.from("organizations").update({ billing_setup_complete: false }).eq("id", principal.organizationId);
    if (principal.userId) await admin.from("profiles").update({ billing_setup_complete: false }).eq("id", principal.userId);
    return new NextResponse(null, { status: 204 });
  } catch (error) { return apiError(error); }
}

