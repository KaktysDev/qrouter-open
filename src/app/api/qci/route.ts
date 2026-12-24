import { NextResponse } from "next/server";
import { QCI_LICENSE, qciCsv } from "@/lib/qci/public";
import { getPublicQci } from "@/lib/qci/v2/store";

export const dynamic = "force-dynamic";

/**
 * Public endpoint: the current index and its history, as JSON or `?format=csv`.
 *
 * Serves the SAME published v2 point as the public index page and the console
 * tab. It used to serve v1's snapshot table, which meant a caller polling this
 * endpoint got a different price than the page that linked them to it, and,
 * when v1 had no rows, a seeded random walk presented as history.
 *
 * `latest.source` is kept for compatibility with older clients, but it can now
 * only ever be "live": nothing here is generated.
 *
 * It is open data, so any origin may read it. No cookie or key changes the
 * answer.
 */
function requestedDays(url: URL, fallback: number) {
  const raw = Number(url.searchParams.get("days") ?? fallback);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(Math.max(Math.floor(raw), 1), 1200);
}

const OPEN_HEADERS = {
  "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
  "Access-Control-Allow-Origin": "*",
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  const csv = url.searchParams.get("format") === "csv";
  const qci = await getPublicQci(requestedDays(url, csv ? 1200 : 365));

  if (csv) {
    return new NextResponse(qciCsv(qci.series), {
      status: qci.hasData ? 200 : 503,
      headers: {
        ...(qci.hasData ? OPEN_HEADERS : { "Cache-Control": "no-store" }),
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="quantum-compute-index.csv"',
      },
    });
  }

  return NextResponse.json(
    {
      hasData: qci.hasData,
      unit: "USD per QPU-hour",
      license: QCI_LICENSE,
      latest: {
        ts: qci.ts,
        usdPerQpuHour: qci.usdPerQpuHour,
        changePct: qci.changePct,
        level: qci.level,
        costBasisPerHour: qci.costBasisPerHour,
        machines: qci.machines,
        providers: qci.providers,
        coverage: qci.coverage,
        status: qci.status,
        source: "live" as const,
      },
      basket: qci.basket,
      series: qci.series,
      ...(qci.emptyReason ? { emptyReason: qci.emptyReason } : {}),
    },
    { headers: OPEN_HEADERS },
  );
}
