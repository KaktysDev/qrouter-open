import type { Metadata } from "next";
import WaitlistAccess from "@/components/WaitlistAccess";
import TechnicalSite from "@/components/landing/TechnicalSite";
import { SIGNIN_REQUEST_ACCESS } from "@/extensions/site";
import "./signin.css";

export const metadata: Metadata = SIGNIN_REQUEST_ACCESS
  ? { title: "Join the QRouter pilot", description: "Request early access to QRouter’s quantum research and execution workspace." }
  : { title: "Sign in to QRouter" };

export default async function SigninPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const query = await searchParams;
  return (
    <TechnicalSite>
      <main id="main-content" className="qt-access-layout">
        <WaitlistAccess unauthorized={query.status === "not-authorized"} requestAccess={SIGNIN_REQUEST_ACCESS} />
      </main>
    </TechnicalSite>
  );
}
