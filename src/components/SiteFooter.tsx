import Link from "next/link";
import Wordmark from "@/components/landing/Wordmark";
import { SITE_FOOTER } from "@/extensions/site";

export default function SiteFooter() {
  return (
    <footer className="qt-footer">
      <div className="qt-footer-top">
        <Wordmark />
        <nav aria-label="Footer navigation">
          {SITE_FOOTER.map(({ href, label }) => <Link key={label} href={href}>{label}</Link>)}
        </nav>
      </div>
      <p>© 2026 QRouter</p>
    </footer>
  );
}
