import ProviderCatalog from "@/components/ProviderCatalog";
import ProviderKeys from "@/components/ProviderKeys";
import { liveFigures } from "@/lib/qci/machines";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { backendsForRequest } from "@/lib/qrouter/providerAccess";
import { loadPublicRoutingContext } from "@/lib/qrouter/routingContext";
import { compilerConfigured } from "@/lib/qrouter/transpiler";

/** What this workspace can reach: its own keys open machines the public list shows as locked. */
async function workspaceBackends() {
  const { backends } = await loadPublicRoutingContext();
  try {
    const principal = await resolvePrincipal(new Request("http://dashboard.local/providers"));
    return await backendsForRequest(principal, backends, "", { listing: true });
  } catch {
    return backends;
  }
}

export default async function ProvidersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const [backends, query] = await Promise.all([workspaceBackends(), searchParams]);
  const figures = await liveFigures(backends);
  return (
    <ProviderCatalog backends={backends} figures={figures} asOf={Date.now()} initialQuery={query.q ?? ""}>
      <ProviderKeys realMachines={compilerConfigured()} />
    </ProviderCatalog>
  );
}
