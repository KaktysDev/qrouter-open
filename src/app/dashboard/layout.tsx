import { redirect } from "next/navigation";
import ConsoleShell from "@/components/console/ConsoleShell";
import { consoleExtension } from "@/extensions/console-server";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { canAccessConsole, consoleDevBypassEnabled } from "@/lib/access";
import "./console.css";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let email: string | null = "developer@local";
  let organization = "Local workspace";
  let balance = 10;
  // Mirrors middleware.ts: the local bypass short-circuits before the auth
  // lookup so the console can be opened against a REAL database in dev.
  if (isSupabaseConfigured() && !consoleDevBypassEnabled()) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) redirect("/signin");
    email = user.email ?? null;
    const [allowed, profileRes, memberRes] = await Promise.all([
      canAccessConsole(supabase),
      supabase.from("profiles").select("onboarding_complete").eq("id", user.id).maybeSingle(),
      supabase.from("organization_members").select("organization_id, organizations(name)").eq("user_id", user.id).limit(1).maybeSingle(),
    ]);
    if (!allowed) redirect("/access-denied");
    if (profileRes.data && !profileRes.data.onboarding_complete) redirect("/onboarding");
    const member = memberRes.data;
    if (member) {
      const org = Array.isArray(member.organizations) ? member.organizations[0] : member.organizations;
      organization = (org as { name?: string } | null)?.name ?? organization;
      const { data: credits } = await supabase.from("credit_accounts").select("available").eq("organization_id", member.organization_id).maybeSingle();
      balance = Number(credits?.available ?? 0);
    }
  } else if (!consoleDevBypassEnabled()) redirect("/signin");

  const extension = await consoleExtension();

  return (
    <ConsoleShell email={email} organization={organization} balance={balance} links={extension.links} coreNav={extension.coreNav}>
      {children}
    </ConsoleShell>
  );
}
