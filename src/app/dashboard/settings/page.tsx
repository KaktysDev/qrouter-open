import { Palette } from "lucide-react";
import SettingsForm from "@/components/SettingsForm";
import ThemeToggle from "@/components/ThemeToggle";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export default async function SettingsPage() {
  let initial = { fullName: "Local developer", email: "developer@local", organization: "Local workspace" };
  if (isSupabaseConfigured()) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: profile } = await supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle();
      const { data: member } = await supabase.from("organization_members").select("organizations(name)").eq("user_id", user.id).limit(1).maybeSingle();
      const organization = (Array.isArray(member?.organizations) ? member.organizations[0] : member?.organizations) as { name?: string } | null;
      initial = { fullName: profile?.full_name ?? "", email: user.email ?? "", organization: organization?.name ?? "" };
    }
  }
  return (
    <div className="console-page">
      <div className="console-page-heading compact"><div><h1>Settings</h1></div></div>
      <section className="console-panel theme-panel">
        <div className="panel-title"><Palette size={16} /><h2>Appearance</h2><ThemeToggle /></div>
      </section>
      <SettingsForm initial={initial} />
    </div>
  );
}
