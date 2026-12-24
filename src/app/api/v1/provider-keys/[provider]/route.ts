import { NextResponse } from "next/server";
import { resolvePrincipal } from "@/lib/qrouter/auth";
import { apiError } from "@/lib/qrouter/http";
import { deleteOwnKey } from "@/lib/qrouter/providerAccess";
import { keySchemas, parseKeyProvider, requireKeyManager, storeKey } from "@/lib/qrouter/providerKeys";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ provider: string }> };

export async function PUT(request: Request, { params }: Context) {
  try {
    const principal = await resolvePrincipal(request);
    const provider = parseKeyProvider((await params).provider);
    const parsed = keySchemas[provider].safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      // Field names only: a validation message must never echo the key.
      const message = parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ");
      return NextResponse.json({ error: { type: "invalid_request", message } }, { status: 400 });
    }
    return NextResponse.json(await storeKey(principal, provider, parsed.data));
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  try {
    const principal = await resolvePrincipal(request);
    const provider = parseKeyProvider((await params).provider);
    await requireKeyManager(principal);
    const removed = await deleteOwnKey(principal.organizationId, provider);
    if (!removed) return NextResponse.json({ error: { type: "not_found", message: "No key is saved for this provider." } }, { status: 404 });
    return NextResponse.json({ provider, removed: true });
  } catch (error) {
    return apiError(error);
  }
}
