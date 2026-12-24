// Extension point. A deployment built on top of this repository can add pages to
// the console by replacing this file and console-server.ts. This build adds none.

import type { LucideIcon } from "lucide-react";

export interface ExtensionLink {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const EXTENSION_LINKS: ExtensionLink[] = [];

/** Page titles for extension routes that are not in the menu. */
export const EXTENSION_TITLES: Record<string, string> = {};
