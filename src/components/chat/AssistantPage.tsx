// Server wrapper for the console assistant: resolves the credit balance.
// Rendered by the /dashboard/deploy route.

import QuantumChat from "@/components/chat/QuantumChat";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export default async function AssistantPage({
  routeProvider = null,
}: {
  /** Provider the user pressed on the routing tab, already validated. */
  routeProvider?: string | null;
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
      <QuantumChat balance={balance} routeProvider={routeProvider} />
    </div>
  );
}
