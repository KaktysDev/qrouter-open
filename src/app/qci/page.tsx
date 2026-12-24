import type { Metadata } from "next";
import QciChart from "@/components/QciChart";
import { REPOSITORY_URL } from "@/lib/publicConfig";
import { QCI_LICENSE, QCI_URL } from "@/lib/qci/public";
import { IBM_RATE_REVIEWED_ON } from "@/lib/qci/v2/collect";
import { getPublicQci, type PublicQci } from "@/lib/qci/v2/store";
import "./qci.css";

export const dynamic = "force-dynamic";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://qrouter.app";
const title = "Quantum Compute Index: what quantum computing costs";
const description = "A daily index of what quantum computing costs, adjusted for how good the machines are. Free data and open code.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: QCI_URL },
  openGraph: { title, description, url: QCI_URL },
};

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const usd = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;
const day = (value: string | number) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "America/New_York" }).format(
    new Date(value),
  );

/** "ibm_fez" reads as "IBM Fez"; other devices are prefixed with their maker. */
function machineName({ provider, device }: PublicQci["basket"][number]) {
  if (/^ibm[_-]/i.test(device)) return `IBM ${device.charAt(4).toUpperCase()}${device.slice(5)}`;
  return device.toLowerCase().startsWith(provider.toLowerCase()) ? device : `${provider} ${device}`;
}

export default async function QciPage() {
  const qci = await getPublicQci(1200);
  // On the subdomain the rest of QRouter lives on another host.
  const home = QCI_URL.startsWith("http") ? SITE_URL : "/";
  const dearest = Math.max(...qci.basket.map((machine) => machine.usdPerHour), 1);
  const providers = new Set(qci.basket.map((machine) => machine.provider)).size;
  const carried = qci.basket.filter((machine) => !machine.reportedToday).length;
  const levels = qci.series.flatMap((point) => (point.level == null ? [] : [{ ...point, value: point.level }]));
  // Name the start date only when the history still reaches back to the 1,000 point.
  const startedOn = levels.length && Math.abs(levels[0].value - 1000) < 0.5 ? day(levels[0].time * 1000) : null;
  // A flat line tells a reader nothing, so the chart waits until the index has moved.
  const moved = levels.some((point) => point.value !== levels[0].value);

  return (
    <div className="qi-page">
      <header className="qi-nav">
        <a className="qi-brand" href={home}>QRouter</a>
        <nav aria-label="Index links">
          <a href="#data">Get the data</a>
          <a href={REPOSITORY_URL}>GitHub</a>
        </nav>
      </header>

      <main>
        <section className="qi-intro" aria-labelledby="qi-title">
          <h1 id="qi-title">Quantum Compute Index</h1>
          <p className="qi-lead">What quantum computing costs, adjusted for how good the machines are.</p>
          {qci.hasData ? (
            <div className="qi-headline">
              <p className="qi-price">{qci.level.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</p>
              <p className="qi-facts">
                <span>It started at 1,000{startedOn ? ` on ${startedOn}` : ""}. Higher means you get less for your money.</span>
                <span>
                  Typical list price: {usd(qci.usdPerQpuHour)} an hour, across {count(qci.basket.length, "machine")}.
                </span>
                {qci.ts ? <span>Updated {day(qci.ts)}</span> : null}
              </p>
              {qci.status === "provisional" ? (
                <p className="qi-provisional">
                  <strong>Provisional.</strong>{" "}
                  {carried > 0
                    ? `${carried} of the ${qci.basket.length} machines (marked *) were not reported this time, so their last price is used.`
                    : "Too few prices could be compared with the update before."}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="qi-provisional">The price is not available right now.</p>
          )}
        </section>

        {qci.hasData ? (
          <section aria-labelledby="qi-machines-title">
            <h2 id="qi-machines-title">
              {count(qci.basket.length, "machine")} from {count(providers, "provider")}
            </h2>
            <table className="qi-table">
              <thead>
                <tr>
                  <th scope="col">Machine</th>
                  <td className="qi-bar-cell" />
                  <th scope="col">Per hour</th>
                </tr>
              </thead>
              <tbody>
                {qci.basket.map((machine) => (
                  <tr key={`${machine.provider}:${machine.device}`} data-carried={!machine.reportedToday}>
                    <th scope="row">
                      {machineName(machine)}
                      {machine.reportedToday ? null : <abbr title="Not reported in this update"> *</abbr>}
                    </th>
                    <td className="qi-bar-cell" aria-hidden="true">
                      <span className="qi-bar" style={{ width: `${(machine.usdPerHour / dearest) * 100}%` }} />
                    </td>
                    <td>{usd(machine.usdPerHour)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {carried > 0 ? <p className="qi-note">* Not reported in this update. Its last price is shown.</p> : null}
          </section>
        ) : null}

        {moved ? (
          <section aria-labelledby="qi-history-title">
            <h2 id="qi-history-title">The index over time</h2>
            <QciChart points={levels} height={180} ariaLabel="Quantum Compute Index level over time, starting at 1,000" />
          </section>
        ) : null}

        <section aria-labelledby="qi-method-title">
          <h2 id="qi-method-title">How it is calculated</h2>
          <p>
            Each machine&apos;s published price is divided by a quality score, mostly how many qubits it can use before errors take over.
            The index follows how that changes, machine by machine. A better machine at the same price moves it down.
          </p>
          <details>
            <summary>Read the full method</summary>
            <p>
              The prices are reservation rates from the AWS Braket price list and IBM’s pay-as-you-go starting rate. The index compares
              each machine only with itself, so a machine joining or leaving cannot move it.
            </p>
            <p>
              The typical list price is a weighted geometric mean of the hourly rates. Dearer machines count for more, capped at 25% for
              one machine and 40% for one provider where the numbers allow. It can move when the list of machines changes.
            </p>
            <p>
              A machine that is not reported keeps its last price for up to 45 updates. A point is marked provisional when less than
              60% of the machines, weighted by price, can be compared with the update before. Per-shot prices are not converted
              into hourly ones. IBM’s rate is entered by hand and was last checked on {day(`${IBM_RATE_REVIEWED_ON}T12:00:00Z`)}.
            </p>
            {qci.costBasisPerHour ? (
              <p>
                We also estimate what it costs to provide one hour, mostly paying off the machine: {usd(qci.costBasisPerHour)}. It
                rests on assumed hardware costs, so read it as a scenario, not a measurement.
              </p>
            ) : null}
            <p>This is a research measure. It is not audited and does not set the price of any job.</p>
          </details>
        </section>

        <section id="data" aria-labelledby="qi-data-title">
          <h2 id="qi-data-title">Get the data</h2>
          <p>
            Free to reuse under <a href={QCI_LICENSE.url}>{QCI_LICENSE.id}</a>. Credit it as “{QCI_LICENSE.attribution}”.
          </p>
          <p className="qi-actions">
            <a className="qi-button" href="/api/qci?format=csv">Download CSV</a>
            <a className="qi-button qi-button-quiet" href="/api/qci">Open JSON</a>
          </p>
          <details>
            <summary>Use it from code, or check our math</summary>
            <p>Fetch the current price and history:</p>
            <pre><code>curl {SITE_URL}/api/qci</code></pre>
            <p>Recompute the price from the public data, inside the repository:</p>
            <pre><code>QCI_SOURCE={SITE_URL}/api/qci npx vitest run tests/qci-reproduce.test.ts</code></pre>
            <p><a href={`${REPOSITORY_URL}/tree/main/src/lib/qci/v2`}>Read the code that calculates the index</a></p>
          </details>
        </section>
      </main>

      <footer className="qi-footer">The code is MIT licensed.</footer>
    </div>
  );
}
