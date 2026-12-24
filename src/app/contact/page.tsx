import type { Metadata } from "next";
import ContactForm from "@/components/ContactForm";
import TechnicalSite from "@/components/landing/TechnicalSite";

export const metadata: Metadata = {
  title: "Talk to QRouter",
  description: "Tell QRouter about your software, workload and quantum research questions.",
};

export default function ContactPage() {
  return (
    <TechnicalSite>
      <main id="main-content" className="qt-contact qt-shell">
        <header>
          <h1>Talk to us</h1>
          <p className="qt-lead">Tell us what your software needs to solve. We’ll discuss a sensible place to start.</p>
        </header>
        <ContactForm />
      </main>
    </TechnicalSite>
  );
}
