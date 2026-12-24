import { NextResponse } from "next/server";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { publicBackend } from "@/lib/qrouter/catalog";
import { apiError } from "@/lib/qrouter/http";
import { accessLabel, backendsForRequest } from "@/lib/qrouter/providerAccess";
import { loadPublicRoutingContext } from "@/lib/qrouter/routingContext";
import { requireScope } from "@/lib/qrouter/scopes";

export const dynamic = "force-dynamic";

/** Public without credentials; with them, shows what the caller's keys open. */
export async function GET(request: Request) {
  try {
    let { backends } = await loadPublicRoutingContext();
    if (request.headers.get("authorization")) {
      const principal = await resolvePrincipal(request);
      requireScope(principal, "jobs:read");
      backends = await backendsForRequest(principal, backends, "", { listing: true });
    }
    return NextResponse.json({
      object: "list",
      data: backends.map((backend) => ({ ...publicBackend(backend), access: accessLabel(backend) })),
      qci: null,
      pricingMethod: "native-v2",
      automaticExecutionIntent: "simulate",
      updated_at: new Date().toISOString(),
    });
  } catch (error) {
    return apiError(error);
  }
}
