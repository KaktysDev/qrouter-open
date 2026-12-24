// The index subdomain (qci.qrouter.app) serves the public index and nothing
// else. It is the same deployment, so this decides per request.

export type QciHostAction =
  | { kind: "pass" }
  | { kind: "rewrite"; pathname: string }
  | { kind: "redirect"; location: string }
  | { kind: "not_found" };

export function isQciHost(host: string | null) {
  return Boolean(host?.toLowerCase().startsWith("qci."));
}

export function qciHostAction(input: { pathname: string; search: string; method: string; siteUrl: string }): QciHostAction {
  const { pathname, search, method, siteUrl } = input;
  if (pathname === "/") return { kind: "rewrite", pathname: "/qci" };
  if (pathname === "/qci" || pathname === "/api/qci") return { kind: "pass" };
  // No other API answers on this host; pages belong to the main site.
  if (pathname.startsWith("/api/") || (method !== "GET" && method !== "HEAD")) return { kind: "not_found" };
  const location = new URL(siteUrl);
  location.pathname = pathname;
  location.search = search;
  // A site URL that is itself the index host would redirect to itself forever.
  return isQciHost(location.host) ? { kind: "not_found" } : { kind: "redirect", location: location.toString() };
}
