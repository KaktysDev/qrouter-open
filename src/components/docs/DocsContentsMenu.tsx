"use client";

import { Menu } from "lucide-react";
import type { ReactNode } from "react";

/** The phone contents menu. It closes once a link is chosen, so it never covers the section it opened. */
export default function DocsContentsMenu({ children }: { children: ReactNode }) {
  return (
    <details
      className="docs-menu"
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("a")) event.currentTarget.open = false;
      }}
    >
      <summary><Menu size={16} aria-hidden="true" /> Contents</summary>
      <div className="docs-menu-panel">{children}</div>
    </details>
  );
}
