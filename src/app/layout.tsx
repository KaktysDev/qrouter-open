import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import "./globals.css";

export const metadata: Metadata = {
  // Needed so per-page canonical URLs and Open Graph assets resolve absolutely.
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://qrouter.app"),
  title: "QRouter: the right computer for your quantum program",
  description: "Open-source routing for quantum programs: pick a machine or a simulator, see the price first, and use your own provider keys.",
  openGraph: {
    title: "QRouter: the right computer for your quantum program",
    description: "Open-source routing for quantum programs, and a public index of what quantum computing costs.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        {/* Replay the saved appearance choice before first paint, so switching
            themes never flashes the previous one. Dark is the default. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem("qrouter-theme");document.documentElement.setAttribute("data-theme",t==="light"?"light":"dark")}catch(e){}`,
          }}
        />
      </head>
      <body suppressHydrationWarning>
        <div className="curtain" />
        {children}
      </body>
    </html>
  );
}
