import Link from "next/link";
import { ArrowLeft, LockKeyhole } from "lucide-react";
import LogoMark from "@/components/LogoMark";
import { SIGNIN_REQUEST_ACCESS } from "@/extensions/site";
import "../landing.css";

export default function AccessDeniedPage() {
  return (
    <main className="access-page">
      <section className="access-panel">
        <header><LogoMark size={30} /><span>QROUTER</span></header>
        <LockKeyhole size={24} />
        <p className="ql-kicker">CONSOLE ACCESS</p>
        <h1>This account is not authorized.</h1>
        <p>{SIGNIN_REQUEST_ACCESS ? "QRouter is in a closed pilot. Join the waitlist and we will contact you as console seats open." : "Ask the owner for access, or sign in with an approved account."}</p>
        <div>
          <Link href="/signin" className="ql-btn primary">{SIGNIN_REQUEST_ACCESS ? "Join the waitlist" : "Sign in"}</Link>
          <Link href="/" className="ql-btn ghost"><ArrowLeft /> Back home</Link>
        </div>
      </section>
    </main>
  );
}
