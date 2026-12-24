import { NextResponse } from "next/server";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { parseKeyProvider, recheckKey } from "@/lib/qrouter/providerKeys";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  try {
    const principal = await resolvePrincipal(request);
    return NextResponse.json(await recheckKey(principal, parseKeyProvider((await params).provider)));
  } catch (error) {
    return apiError(error);
  }
}
