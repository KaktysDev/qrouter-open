// Server wrapper for the console assistant: resolves the credit balance.
// Rendered by the /dashboard/deploy route.

import QuantumChat from "@/components/chat/QuantumChat";
import { isAssistantConfigured } from "@/lib/ai/assistant";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { backendsForRequest } from "@/lib/qrouter/providerAccess";
import { loadPublicRoutingContext } from "@/lib/qrouter/routingContext";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { isStripeConfigured } from "@/lib/stripe";

export default async function AssistantPage({
  routeProvider = null,
  startTarget,
}: {
  /** Provider the user pressed on the routing tab, already validated. */
  routeProvider?: string | null;
  /** Machine the user pressed "Run a circuit" on, already validated. */
  startTarget?: string;
}) {
  let balance: number | null = 10;

  if (isSupabaseConfigured()) {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    balance = null;
    if (user) {
      const { data: member } = await supabase
        .from("organization_members")
        .select("organization_id")
        .eq("user_id", user.id)
        .limit(1)
        .maybeSingle();
      if (member) {
        const { data: credits } = await supabase
          .from("credit_accounts")
          .select("available")
          .eq("organization_id", member.organization_id)
          .maybeSingle();
        if (credits) balance = Number(credits.available);
      }
    }
  }

  return (
    <div className="console-page qc-page">
      <QuantumChat balance={balance} routeProvider={routeProvider} lockedMachines={await lockedMachines()} assistant={isAssistantConfigured()} canBuy={isStripeConfigured() || !isSupabaseConfigured()} startTarget={startTarget} />
    </div>
  );
}

/** Best effort: without it the picker still works and the price check explains the lock. */
async function lockedMachines(): Promise<string[]> {
  try {
    const principal = await resolvePrincipal(new Request("http://dashboard.local/deploy"));
    const { backends } = await loadPublicRoutingContext();
    const mine = await backendsForRequest(principal, backends, "", { listing: true });
    return mine.filter((backend) => backend.available === false).map((backend) => backend.id);
  } catch {
    return [];
  }
}
