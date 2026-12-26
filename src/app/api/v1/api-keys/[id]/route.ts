import { NextResponse } from "next/server";
import { requireConsoleSession, resolvePrincipal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { createAdminClient } from "@/lib/supabase/admin";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const principal = await resolvePrincipal(request);
    requireConsoleSession(principal);
    const { id } = await params;
    // The demo key is fixed and keeps working, so do not report it as revoked.
    if (principal.demo) return NextResponse.json({ error: { type: "conflict", message: "The local development key cannot be revoked." } }, { status: 409 });
    const { error } = await createAdminClient().from("api_keys").update({ revoked_at: new Date().toISOString() }).eq("id", id).eq("organization_id", principal.organizationId);
    if (error) throw error;
    return new NextResponse(null, { status: 204 });
  } catch (error) { return apiError(error); }
}

