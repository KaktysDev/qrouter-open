import Link from "next/link";
import Wordmark from "@/components/landing/Wordmark";
import { REPOSITORY_URL } from "@/lib/publicConfig";
import { QCI_URL } from "@/lib/qci/public";

export default function SiteFooter() {
  return (
    <footer className="qt-footer">
      <div className="qt-footer-top">
        <Wordmark />
        <nav aria-label="Footer navigation">
          <Link href="/docs">Docs</Link><Link href="/research">Research</Link><Link href="/pricing">Value</Link><Link href={QCI_URL}>Price index</Link><a href={REPOSITORY_URL}>GitHub</a><Link href="/history">History</Link><Link href="/contact">Contact</Link><Link href="/terms">Terms</Link><Link href="/privacy">Privacy</Link>
        </nav>
      </div>
      <p>© 2026 QRouter</p>
    </footer>
  );
}
