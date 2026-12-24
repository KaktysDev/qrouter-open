import { SUBMITTING_MESSAGE, submissionInFlight } from "@/app/api/_lib/submission";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { requireScopeV2 } from "@/lib/qrouter/scopes";
import { V2ApiError, v2Json } from "@/lib/qrouter/v2-http";
import { v2Route } from "@/lib/qrouter/v2-route";
import { cancelExecution } from "@/lib/qrouter/v2-service";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return v2Route(request, async (requestId) => {
    const principal = await resolvePrincipal(request);
    requireScopeV2(principal, "jobs:write");
    const { id } = await params;
    if (!principal.demo) {
      const { data, error } = await createAdminClient().from("jobs").select("status,lease_expires_at").eq("id", id).eq("organization_id", principal.organizationId).maybeSingle();
      if (error) throw error;
      if (data && submissionInFlight(data)) throw new V2ApiError(409, "execution_changed", SUBMITTING_MESSAGE);
    }
    return v2Json({ object: "execution", data: await cancelExecution(principal, id) }, requestId, { status: 202 });
  });
}
