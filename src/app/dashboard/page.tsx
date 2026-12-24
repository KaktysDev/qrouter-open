import { redirect } from "next/navigation";
import { consoleExtension } from "@/extensions/console-server";
import { resolveProviderLabel } from "@/lib/qrouter/providers";

// `/dashboard` stays the stable post-login URL; running a circuit is the default.
// Old provider links carrying `?route=` still land in Deploy with their selected
// target intact.
export default async function DashboardHomePage({
  searchParams,
}: {
  searchParams: Promise<{ route?: string }>;
}) {
  const { route } = await searchParams;
  const provider = resolveProviderLabel(route);
  redirect(
    provider
      ? `/dashboard/deploy?route=${encodeURIComponent(provider)}`
      : route
        ? "/dashboard/deploy"
        : (await consoleExtension()).home,
  );
}
