import { NextResponse } from "next/server";
import { getMachines } from "@/lib/qci/machines";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Public endpoint: qubits, gate accuracy and the current queue for each machine
 * in the index. It takes no input, so there is nothing a caller can steer, and
 * the answer is cached so that traffic does not turn into provider requests.
 */
export async function GET() {
  const body = await getMachines();
  // An answer with no live status in it is worth keeping only briefly.
  const seconds = body.machines.some((m) => m.state !== null) ? 300 : 60;
  return NextResponse.json(
    body,
    {
      headers: {
        "Cache-Control": body.machines.length ? `public, s-maxage=${seconds}, stale-while-revalidate=${seconds * 2}` : "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}
