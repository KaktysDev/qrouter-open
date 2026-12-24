import Link from "next/link";
import ApiKeyManager from "@/components/ApiKeyManager";
import { PUBLIC_CONFIG } from "@/lib/publicConfig";

export const metadata = { title: "QRouter Console — API keys" };

// The endpoint reference used to live at /dashboard/playground/api, one tab
// away from the keys it authenticates with. It belongs here: you mint a key and
// immediately need the base URL, the header shape, and the limits.
//
// What it did NOT belong above is the curl block. A reader landing on this tab
// has just created a key and wants to know what to DO with it, and the first
// answer we gave them was a nine-line request body with an escaped OpenQASM
// string in it. The terminal client answers the same question in one line, so
// that goes first and curl stays as the second option.
const command = `curl ${PUBLIC_CONFIG.apiBaseUrl}/api/v1/jobs \\
  -H "Authorization: Bearer $QROUTER_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "circuit": "OPENQASM 2.0; include \\"qelib1.inc\\"; qreg q[2]; creg c[2]; h q[0]; cx q[0],q[1]; measure q -> c;",
    "format": "openqasm2",
    "shots": 1024,
    "routing_mode": "balanced"
  }'`;

export default function ApiKeysPage() {
  return (
    <div className="console-page">
      <div className="console-page-heading compact">
        <div>
          <h1>API keys</h1>
        </div>
      </div>

      <ApiKeyManager />

      <section className="console-panel api-use-panel">
        <h2>Use your key</h2>
        <p>Run this in your terminal and paste the key when asked.</p>
        <pre><code>npx qrouter.app</code></pre>
        <details>
          <summary>Call it over HTTP instead</summary>
          <pre><code>{command}</code></pre>
          <p>
            Base URL <code>{PUBLIC_CONFIG.apiBaseUrl}</code> · <Link href="/docs">Full documentation</Link>
          </p>
        </details>
      </section>
    </div>
  );
}
