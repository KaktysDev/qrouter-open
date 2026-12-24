import { NextResponse } from "next/server";
import { z } from "zod";
import { canAccessConsole } from "@/lib/access";
import { logRedactedError } from "@/lib/security/log";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export const dynamic = "force-dynamic";

const REPORTS_PER_HOUR = 5;
const SAVE_FAILED = "We could not send your report. Please try again.";

const ReportSchema = z.object({
  category: z.enum(["bug", "billing", "provider", "account", "other"]),
  subject: z.string().trim().min(3).max(200),
  message: z.string().trim().min(10).max(5000),
});

/** POST: a signed-in console user files a support report. */
export async function POST(req: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase not configured" }, { status: 503 });
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!await canAccessConsole(supabase)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let parsed: z.infer<typeof ReportSchema>;
  try {
    parsed = ReportSchema.parse(await req.json());
  } catch {
    return NextResponse.json(
      { error: "Invalid report — check subject (3+ chars) and message (10+ chars)." },
      { status: 400 },
    );
  }

  try {
    const limit = await consumeRateLimit(`support:${user.id}`, REPORTS_PER_HOUR, 3600);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "You have sent several reports recently. Please try again later." },
        { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
      );
    }
    // Written with the service role; the author comes from the verified session.
    const { data, error } = await createAdminClient()
      .from("user_reports")
      .insert({
        user_id: user.id,
        email: user.email,
        category: parsed.category,
        subject: parsed.subject,
        message: parsed.message,
      })
      .select("id, category, subject, message, status, created_at")
      .single();
    if (error) throw error;
    return NextResponse.json({ report: data });
  } catch (error) {
    logRedactedError("support report failed", error);
    return NextResponse.json({ error: SAVE_FAILED }, { status: 500 });
  }
}
