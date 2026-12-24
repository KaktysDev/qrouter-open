import { NextResponse } from "next/server";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { slimResult } from "@/lib/qrouter/encoding";
import { apiError } from "@/lib/qrouter/http";
import { loadOwnedJob, loadOwnedResult } from "@/lib/qrouter/report";
import { requireScope } from "@/lib/qrouter/scopes";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const principal = await resolvePrincipal(request);
    requireScope(principal, "jobs:read");
    const { id } = await params;
    const job = await loadOwnedJob(principal, id);
    if (!job) return NextResponse.json({ error: { message: "Job not found." } }, { status: 404 });
    const result = await loadOwnedResult(principal, job);
    if (!result) return NextResponse.json({ error: { message: "Result is not available." } }, { status: 409 });
    const body = JSON.stringify(slimResult(result));
    return new NextResponse(body, {
      headers: {
        "content-type": "application/json",
        "content-disposition": `attachment; filename="${id}-result.json"`,
      },
    });
  } catch (error) {
    return apiError(error);
  }
}
