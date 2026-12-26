import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, Clock3, Cpu, GitBranch, Gauge } from "lucide-react";
import { loadPublicRoutingContext } from "@/lib/qrouter/routingContext";
import { accuracyText, queueText } from "@/lib/qci/figures";
import { liveFigures } from "@/lib/qci/machines";
import { describeProviderPricing } from "@/components/providers/pricing-display";
import { priceWords } from "./price";
import { githubAppConfigured } from "@/lib/qrouter/github";

export default async function ProviderPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, { backends }] = await Promise.all([params, loadPublicRoutingContext()]);
  const backend = backends.find((item) => item.id === id);
  if (!backend) notFound();
  const price = priceWords(describeProviderPricing(backend, Date.now()));
  const figures = (await liveFigures([backend]))[backend.id];
  return <div className="console-page provider-detail-page">
    <Link className="provider-back" href="/dashboard/providers"><ArrowLeft size={13} /> All providers</Link>
    <header className="provider-detail-hero"><div className="provider-mark large">{backend.displayName.slice(0, 2).toUpperCase()}</div><div><p>{backend.provider} / {backend.kind}</p><h1>{backend.displayName}</h1><span>{backend.description}</span></div><div><span className={backend.available ? "catalog-live" : "catalog-standby"}><i />{backend.available ? "Configured" : "Unavailable"}</span><Link href={`/dashboard/deploy?target=${backend.id}`}>Run a circuit <ArrowRight size={13} /></Link></div></header>
    <nav className="provider-detail-tabs"><a href="#overview" className="active">Overview</a><a href="#pricing">Pricing</a><a href="#capabilities">Capabilities</a><a href="#routing">Routing</a></nav>
    {backend.capabilityNote && <div className="console-note">{backend.capabilityNote}</div>}
    <section className="provider-detail-stats" id="overview"><div><Clock3 size={14} /><span>Queue now</span><b>{queueText(figures)}</b></div><div><Cpu size={14} /><span>Capacity</span><b>{backend.qubits} qubits</b></div><div><Gauge size={14} /><span>Two-qubit accuracy</span><b>{accuracyText(figures)}</b></div></section>
    <div className="provider-detail-grid">
      <section className="provider-detail-section" id="pricing"><header><h2>Price</h2></header><div className="provider-price-line"><span><b>{backend.displayName}</b><small>{backend.region ?? "Provider cloud"}</small></span><span><small>Rate</small><b>{price.rate}</b></span><span><small>1,024 shots · fees not included</small><b>{price.estimate}</b></span></div>{price.details.length > 0 && <dl>{price.details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}</section>
      <section className="provider-detail-section" id="routing"><header><h2>Routing contract</h2><span>QRouter API v1</span></header><dl><div><dt>Target ID</dt><dd><code>{backend.id}</code></dd></div><div><dt>Provider</dt><dd>{backend.provider}</dd></div><div><dt>Connectivity</dt><dd>{backend.connectivity}</dd></div><div><dt>Fallbacks</dt><dd>Policy controlled</dd></div></dl></section>
    </div>
    <section className="provider-detail-section" id="capabilities"><header><h2>Capabilities</h2><span>{backend.nativeGates.length} catalog operations · subject to adapter support</span></header><div className="provider-capabilities"><div><h3>Execution</h3><p><Check size={13} /> OpenQASM 2 input</p><p><Check size={13} /> Supported OpenQASM 3 subset</p><p><Check size={13} /> Normalized counts and probabilities</p><p><Check size={13} /> Commit-pinned repository source</p></div><div><h3>Compilation</h3><p><Check size={13} /> Hardware-aware transpilation</p><p><Check size={13} /> {backend.connectivity} topology</p><p><Check size={13} /> Optimization levels 0–3</p><p><Check size={13} /> Before/after metrics</p></div><div><h3>Native gates</h3><div className="provider-gates">{backend.nativeGates.map((gate) => <code key={gate}>{gate}</code>)}</div></div></div></section>
    <section className="provider-detail-cta"><GitBranch size={17} /><div><b>Run this target from a repository</b><p>{githubAppConfigured() ? "Connect GitHub" : "Import a public repository"}, choose a QASM entrypoint, and set <code>target</code> to <code>{backend.id}</code>.</p></div><Link href="/dashboard/github">{githubAppConfigured() ? "Connect repository" : "Repositories"} <ArrowRight size={13} /></Link></section>
  </div>;
}
