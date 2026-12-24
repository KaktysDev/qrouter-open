import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { canAccessConsole, consoleDevBypassEnabled } from "@/lib/access";
import { isQciHost, qciHostAction } from "@/lib/qci/host";
import { surfaceResponse } from "@/extensions/surface";

// Security response headers (HSTS, CSP, frame protection, …) are set in
// next.config.mjs headers(), which — unlike the matcher below — also covers
// static assets. This file stays responsible for x-request-id, auth and the
// same-origin rule for cookie-authenticated API writes.

type CookieToSet = { name: string; value: string; options: CookieOptions };

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

function hasSupabaseSessionCookie(request: NextRequest) {
  return request.cookies.getAll().some((cookie) => cookie.name.includes("-auth-token"));
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The session cookie also travels with requests from sibling subdomains, so an
 * API write that relies on it must come from this app's own origin. Bearer and
 * signature-authenticated callers (CLI, SDKs, cron, Stripe) carry no session
 * cookie dependency and are not affected.
 */
function isForeignSessionWrite(request: NextRequest) {
  if (!request.nextUrl.pathname.startsWith("/api/") || SAFE_METHODS.has(request.method)) return false;
  if (request.headers.get("authorization")?.startsWith("Bearer ")) return false;
  if (!hasSupabaseSessionCookie(request)) return false;

  // Set by the browser and not forgeable by page script; unaffected by proxies.
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite !== "same-origin" && fetchSite !== "none";

  // Older browsers, and plain-HTTP development hosts, send Origin only.
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const ownHosts = [request.headers.get("host"), request.headers.get("x-forwarded-host")?.split(",")[0]?.trim(), request.nextUrl.host];
  try {
    return !ownHosts.includes(new URL(origin).host);
  } catch {
    return true;
  }
}

/**
 * Session refresh is an Auth network round-trip. Dashboard and onboarding
 * documents need it (RSC cannot persist refreshed cookies). API routes and
 * anonymous marketing traffic do not: cookie-auth APIs call getUser()
 * themselves, and Bearer/cron callers have no session to refresh.
 */
function shouldRefreshSession(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith("/dashboard") || pathname.startsWith("/onboarding")) return true;
  if (pathname.startsWith("/api/")) return false;
  if (request.headers.get("authorization")?.startsWith("Bearer ")) return false;
  return hasSupabaseSessionCookie(request);
}

/** Public, read-only and session-free: nothing on this host signs anyone in. */
function serveQciHost(request: NextRequest, requestId: string, forwardedHeaders: Headers) {
  const action = qciHostAction({
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
    method: request.method,
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? "https://qrouter.app",
  });
  let response: NextResponse;
  if (action.kind === "redirect") {
    response = NextResponse.redirect(action.location);
  } else if (action.kind === "not_found") {
    response = NextResponse.json({ error: { type: "not_found", message: "Not found on this host." } }, { status: 404 });
  } else if (action.kind === "rewrite") {
    const url = request.nextUrl.clone();
    url.pathname = action.pathname;
    response = NextResponse.rewrite(url, { request: { headers: forwardedHeaders } });
  } else {
    response = NextResponse.next({ request: { headers: forwardedHeaders } });
  }
  response.headers.set("x-request-id", requestId);
  return response;
}

export async function middleware(request: NextRequest) {
  const requestId = request.headers.get("x-request-id")?.slice(0, 128) || crypto.randomUUID();
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set("x-request-id", requestId);
  let response = NextResponse.next({ request: { headers: forwardedHeaders } });

  const limited = surfaceResponse(request, requestId);
  if (limited) return limited;

  if (isQciHost(request.headers.get("host"))) return serveQciHost(request, requestId, forwardedHeaders);

  if (isForeignSessionWrite(request)) {
    return NextResponse.json(
      { error: { type: "cross_origin_request", message: "This request must come from the QRouter site itself." } },
      { status: 403, headers: { "x-request-id": requestId } },
    );
  }

  // The home page is the 3D landing, a self-contained file in public/home.
  if (request.nextUrl.pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/home/index.html";
    const home = NextResponse.rewrite(url, { request: { headers: forwardedHeaders } });
    home.headers.set("x-request-id", requestId);
    return home;
  }

  const isDashboard = request.nextUrl.pathname.startsWith("/dashboard");

  // The dev bypass used to be reachable only when Supabase was UNCONFIGURED,
  // which meant the only way to open the console locally was with an empty
  // database — exactly the configuration in which the index has no points to
  // draw. Honour it whenever it is set; `consoleDevBypassEnabled()` is itself
  // gated on NODE_ENV !== "production", so this cannot open a deployed console.
  if (isDashboard && consoleDevBypassEnabled()) {
    response.headers.set("x-request-id", requestId);
    return response;
  }

  if (!/^https?:\/\/.+\..+/.test(SUPABASE_URL) || SUPABASE_ANON_KEY.length <= 20) {
    if (isDashboard && !consoleDevBypassEnabled()) {
      const url = request.nextUrl.clone();
      url.pathname = "/signin";
      url.searchParams.set("next", request.nextUrl.pathname);
      return NextResponse.redirect(url);
    }
    response.headers.set("x-request-id", requestId);
    return response;
  }

  if (!shouldRefreshSession(request)) {
    response.headers.set("x-request-id", requestId);
    return response;
  }

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: CookieToSet[]) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request: { headers: forwardedHeaders } });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
      },
    },
  });

  // Refresh the session (also writes refreshed cookies onto `response`).
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (isDashboard && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/signin";
    url.searchParams.set("next", request.nextUrl.pathname);
    const redirect = NextResponse.redirect(url);
    redirect.headers.set("x-request-id", requestId);
    return redirect;
  }
  if (isDashboard && !(await canAccessConsole(supabase))) {
    const url = request.nextUrl.clone();
    url.pathname = "/access-denied";
    url.search = "";
    const redirect = NextResponse.redirect(url);
    redirect.headers.set("x-request-id", requestId);
    return redirect;
  }

  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  matcher: [
    // Every API path, including ones whose last segment looks like a file name.
    "/api/:path*",
    // Otherwise everything except static assets & images.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
