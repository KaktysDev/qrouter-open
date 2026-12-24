import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import TechnicalSite from "@/components/landing/TechnicalSite";

export const metadata: Metadata = { title: "Business applications — QRouter", description: "Published quantum-enabled results in production scheduling, mobile networks and power-grid planning." };

const CASES = [
  {
    id: "manufacturing", industry: "Manufacturing", company: "Ford Otosan · D-Wave", title: "Production plans in minutes",
    goal: "Rebuild vehicle production schedules when parts or priorities change.",
    value: "~65–80%", metric: "less scheduling time", comparison: "Conservatively rounded from ~67% and >83% in two reports",
    finding: "The published comparisons use different baselines and schedule quality. These are hybrid-system results, not an isolated quantum speedup.",
    source: "https://www.dwavesys.com/media/5v4axazz/production-scheduling-data-sheet.pdf",
    cost: "Ford reports comparable cost to its proprietary classical approach.",
    costSource: "https://quantumapplicationhub.ford.com.tr/presentation.html",
  },
  {
    id: "networks", industry: "Networks", company: "NTT DOCOMO", title: "Less signalling, more room for data",
    goal: "Reduce the background traffic used to locate phones and deliver calls.",
    value: "7–15%", metric: "fewer paging signals at peak", comparison: "Reported across two DOCOMO implementations",
    finding: "DOCOMO reports 7% in its later rollout and 15% in an earlier pilot. These measure reduced signalling, not faster calculation or computing-cost savings.",
    source: "https://www.docomo.ne.jp/english/corporate/technology/rd/service/022/",
    cost: "Read the earlier 15% pilot result.", costSource: "https://www.dwavequantum.com/company/newsroom/press-release/ntt-docomo-and-d-wave-improve-mobile-network-performance-by-15-with-quantum-optimization-technology/",
  },
  {
    id: "energy", industry: "Energy", company: "Quantum Quants · TNO", title: "A better plan for the power grid",
    goal: "Find better ways to group areas of a power network.",
    value: "1–7%", metric: "lower grid-planning cost score", comparison: "Rounded down from ~1.4–7.5% in the 2–5-partition tests",
    finding: "These lower-end results compare hybrid with the best of four tested classical methods under equal solver time limits. They measure plan quality, not money saved or faster calculation.",
    source: "https://arxiv.org/pdf/2212.01625#page=10",
    cost: null, costSource: null,
  },
];

export default function ResearchPage() {
  return (
    <TechnicalSite>
      <main id="main-content">
        <header className="qt-page-head qt-shell">
          <h1>Real examples</h1>
          <p className="qt-lead">Published results from other organizations that used quantum-enabled systems. Each depends on the job and on what it was compared with.</p>
        </header>
        <div className="qt-shell">
          {CASES.map((item) => (
            <article className="qt-case" id={item.id} key={item.id}>
              <div className="qt-case-photo"><Image src={"/landing/" + item.id + ".webp"} alt={"Illustrative " + item.industry.toLowerCase() + " scene"} fill sizes="(max-width: 860px) 100vw, 300px" /></div>
              <div className="qt-case-body">
                <h2>{item.title}</h2>
                <p className="qt-case-who">{item.industry} · {item.company}</p>
                <p className="qt-case-goal">{item.goal}</p>
                <div className="qt-result"><strong>{item.value}</strong><span>{item.metric}</span><small>{item.comparison}</small></div>
                <p>{item.finding}</p>
                <div className="qt-case-links">
                  <a className="qt-text-link" href={item.source} target="_blank" rel="noopener noreferrer">Read the source <ArrowUpRight size={15} /></a>
                  {item.cost && item.costSource && <a className="qt-inline-link" href={item.costSource} target="_blank" rel="noopener noreferrer">{item.cost}</a>}
                </div>
              </div>
            </article>
          ))}
        </div>
        <section className="qt-section qt-shell" aria-labelledby="save-title">
          <div className="qt-band">
            <div>
              <h2 id="save-title">What could your business save?</h2>
              <p>These are single published results, not industry averages or QRouter customer outcomes. Your saving needs a test on your own job.</p>
              <p><a className="qt-inline-link" href="/research/evidence-summary.json" download>Download QRouter’s own test results</a></p>
            </div>
            <Link href="/contact" className="qt-button qt-button-dark">Talk to us</Link>
          </div>
        </section>
      </main>
    </TechnicalSite>
  );
}
