// Extension point: what the header and footer of the public pages link to. A
// deployment built on top of this repository can replace this file.

import { REPOSITORY_URL } from "@/lib/publicConfig";
import { QCI_URL } from "@/lib/qci/public";

export interface SiteLink {
  href: string;
  label: string;
}

export const SITE_NAV: SiteLink[] = [
  { href: "/#router", label: "Router" },
  { href: "/#agency", label: "Agency" },
  { href: "/#qci", label: "QCI" },
];

export const SITE_FOOTER: SiteLink[] = [
  { href: "/docs", label: "Docs" },
  { href: "/research", label: "Research" },
  { href: "/pricing", label: "Value" },
  { href: QCI_URL, label: "Price index" },
  { href: REPOSITORY_URL, label: "GitHub" },
  { href: "/history", label: "History" },
  { href: "/contact", label: "Contact" },
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
];

/** Shown in the header beside "Sign in"; null hides it. */
export const SITE_REPOSITORY: string | null = REPOSITORY_URL;

/** Whether the sign-in page takes waitlist requests as well as signing people in. */
export const SIGNIN_REQUEST_ACCESS: boolean = true;
