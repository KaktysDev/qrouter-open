import { NextResponse } from "next/server";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { assembleJobReport, notFound } from "@/lib/qrouter/report";
import { requireScope } from "@/lib/qrouter/scopes";
import { addReportNarrative } from "./narrative";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const principal = await resolvePrincipal(request);
    requireScope(principal, "jobs:read");
    const { id } = await params;
    const assembled = await assembleJobReport({ principal, jobId: id, signal: request.signal, withNarrative: false });
    if (!assembled) return NextResponse.json(notFound(), { status: 404 });
    await addReportNarrative({ principal, context: assembled.context, cacheKey: assembled.cacheKey, signal: request.signal });
    return NextResponse.json(assembled.context);
  } catch (error) {
    return apiError(error);
  }
}
