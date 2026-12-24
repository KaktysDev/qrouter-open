import Link from "next/link";

export const metadata = { title: "QRouter: page not found" };

export default function NotFound() {
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeContent: "center", justifyItems: "center", gap: "1.25rem", padding: "2rem", background: "#000", color: "#fff", textAlign: "center" }}>
      <h1 style={{ margin: 0, fontSize: "1.75rem", fontWeight: 600, letterSpacing: "-0.02em" }}>Page not found</h1>
      <Link href="/" style={{ color: "#42e59e", textDecoration: "none" }}>Go to QRouter →</Link>
    </main>
  );
}
