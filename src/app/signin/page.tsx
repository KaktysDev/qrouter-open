import type { Metadata } from "next";
import WaitlistAccess from "@/components/WaitlistAccess";
import TechnicalSite from "@/components/landing/TechnicalSite";
import "./signin.css";

export const metadata: Metadata = {
  title: "Join the QRouter pilot",
  description: "Request early access to QRouter’s quantum research and execution workspace.",
};

export default async function SigninPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const query = await searchParams;
  return (
    <TechnicalSite>
      <main id="main-content" className="qt-access-layout">
        <WaitlistAccess unauthorized={query.status === "not-authorized"} />
      </main>
    </TechnicalSite>
  );
}
