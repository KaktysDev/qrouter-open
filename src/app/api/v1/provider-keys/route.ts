import { NextResponse } from "next/server";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { keyOverview } from "@/lib/qrouter/providerKeys";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    return NextResponse.json(await keyOverview(await resolvePrincipal(request)));
  } catch (error) {
    return apiError(error);
  }
}
