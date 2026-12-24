import { NextResponse } from "next/server";
import { isContactEmailConfigured, sendContactEmail } from "@/lib/contact/email";
import { CONTACT_EMAIL } from "@/lib/contactAddress";
import { logRedactedError } from "@/lib/security/log";
import { guardPublicForm } from "@/lib/security/public-form";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export const dynamic = "force-dynamic";

const MAX_MESSAGE = 2000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Points visitors at the published address when the form cannot take a message. */
function otherWay() {
  return ` Please email ${CONTACT_EMAIL} directly.`;
}

/** Public: submit the contact / "Request access" form. */
export async function POST(req: Request) {
  let body: { name?: string; email?: string; phone?: string; message?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body) ||
    [body.name, body.email, body.phone, body.message].some(value => typeof value !== "string")) {
    return NextResponse.json({ error: "All fields must be text." }, { status: 400 });
  }
  const name = (body.name ?? "").trim();
  const email = (body.email ?? "").trim();
  const phone = (body.phone ?? "").trim();
  const message = (body.message ?? "").trim();

  // All fields required.
  if (!name || !email || !phone || !message) {
    return NextResponse.json({ error: "All fields are required." }, { status: 400 });
  }
  if (!EMAIL_RE.test(email) || email.length > 200) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  if (name.length > 120) {
    return NextResponse.json({ error: "Name is too long." }, { status: 400 });
  }
  if (phone.length < 5 || phone.length > 40) {
    return NextResponse.json({ error: "Enter a valid phone number." }, { status: 400 });
  }
  if (message.length > MAX_MESSAGE) {
    return NextResponse.json(
      { error: `Message must be ${MAX_MESSAGE} characters or fewer.` },
      { status: 400 },
    );
  }

  // Validation is cheap and runs first so a malformed body cannot burn an
  // honest caller's budget; the limiter still gates the service-role write.
  const limited = await guardPublicForm(req, "contact");
  if (limited) return limited;

  // A message counts as received once it is in the dashboard inbox or the mail
  // provider has accepted it. Email is a notification when both are set up.
  const inbox = isSupabaseConfigured();
  const mail = isContactEmailConfigured();
  if (!inbox && !mail) {
    return NextResponse.json({ error: `The contact form is temporarily unavailable.${otherWay()}` }, { status: 503 });
  }

  if (inbox) {
    let admin;
    try { admin = createAdminClient(); }
    catch { return NextResponse.json({ error: "Server not configured" }, { status: 503 }); }
    const { error } = await admin.from("contact_submissions").insert({ name, email, phone, message });
    if (error) {
      logRedactedError("contact submission failed", error);
      return NextResponse.json({ error: "We could not save your message. Please try again." }, { status: 500 });
    }
  }
  if (mail) {
    try {
      await sendContactEmail({ name, email, phone, message });
    } catch {
      logRedactedError("contact email failed", new Error("Email delivery was not confirmed"));
      // A timeout can happen after provider acceptance; do not claim delivery
      // when there is no inbox copy.
      if (!inbox) return NextResponse.json({ error: `Email delivery could not be confirmed.${otherWay()}` }, { status: 502 });
    }
  }
  return NextResponse.json({ ok: true });
}

/** Viewer-only: mark a submission read / unread. RLS enforces who may update. */
export async function PATCH(req: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase not configured" }, { status: 503 });
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { id?: number; read?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  if (typeof body.id !== "number" || typeof body.read !== "boolean") {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const { error } = await supabase
    .from("contact_submissions")
    .update({ read: body.read })
    .eq("id", body.id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
