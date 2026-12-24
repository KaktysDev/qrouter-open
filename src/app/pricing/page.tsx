import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import TechnicalSite from "@/components/landing/TechnicalSite";

export const metadata: Metadata = {
  title: "Value — QRouter",
  description: "Published quantum-enabled planning examples, and a clearer way to evaluate the value for your business.",
};

export default function PricingPage() {
  return (
    <TechnicalSite>
      <main id="main-content">
        <header className="qt-page-head qt-shell">
          <h1>What could quantum save?</h1>
          <p className="qt-lead">Published examples show what is possible. Your saving needs a test on your own job.</p>
        </header>
        <section className="qt-values qt-shell" aria-label="Published results from other organizations">
          <article className="qt-value">
            <div className="qt-value-photo"><Image src="/landing/hero-model.webp" alt="" fill priority sizes="(max-width: 860px) 100vw, 500px" /></div>
            <div className="qt-value-copy">
              <strong>12.1%</strong>
              <h2>Shorter truck visits</h2>
              <p>Port of Los Angeles, with SavantX. Visits fell from 66 to 58 minutes after the whole planning system was rolled out; quantum’s separate part wasn’t measured.</p>
              <a className="qt-text-link" href="https://www.dwavesys.com/media/y3hl22va/dwave_port_of_la_case_story_v7.pdf" target="_blank" rel="noopener noreferrer">Read the reported result <ArrowUpRight size={15} /></a>
            </div>
          </article>
          <article className="qt-value">
            <div className="qt-value-photo"><Image src="/landing/energy.webp" alt="Illustrative wind turbines in a mountain landscape" fill priority sizes="(max-width: 860px) 100vw, 500px" /></div>
            <div className="qt-value-copy">
              <strong>43.8%</strong>
              <h2>Lower planning cost score</h2>
              <p>Grid planning, Quantum Quants and TNO. A quantum-hybrid solver beat the best of four classical methods in one nine-partition test with equal time limits. This is not a cash saving.</p>
              <a className="qt-text-link" href="https://arxiv.org/pdf/2212.01625#page=10" target="_blank" rel="noopener noreferrer">Read the comparison <ArrowUpRight size={15} /></a>
            </div>
          </article>
        </section>
        <section className="qt-section qt-shell" aria-labelledby="value-title">
          <div className="qt-band">
            <div>
              <h2 id="value-title">Find the value in your software</h2>
              <p>A reliable average money-saving figure isn’t established yet. We start with your job and test the case for quantum.</p>
            </div>
            <Link className="qt-button qt-button-dark" href="/contact">Talk to us</Link>
          </div>
        </section>
      </main>
    </TechnicalSite>
  );
}
