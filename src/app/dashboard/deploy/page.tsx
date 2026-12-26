import type { Metadata } from "next";
import { redirect } from "next/navigation";
import AssistantPage from "@/components/chat/AssistantPage";
import { getBackend } from "@/lib/qrouter/catalog";
import { resolveProviderLabel } from "@/lib/qrouter/providers";
import "../chat.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "QRouter Console — Deploy" };

export default async function DeployPage({
  searchParams,
}: {
  searchParams: Promise<{ route?: string; target?: string }>;
}) {
  const { route, target } = await searchParams;
  const provider = resolveProviderLabel(route);
  if (route && !provider) redirect("/dashboard/deploy");
  return <AssistantPage routeProvider={provider} startTarget={target && getBackend(target) ? target : undefined} />;
}
