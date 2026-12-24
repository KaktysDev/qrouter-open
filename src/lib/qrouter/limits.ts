// Bounds how much work one workspace can have in flight, so a single account
// cannot fill the simulator's queue or flood a provider.

import { createAdminClient } from "@/lib/supabase/admin";
import { RateLimitError } from "./auth";

const IN_FLIGHT = ["queued", "dispatching", "submitted", "processing"];

export const maxActiveJobs = () => Number(process.env.QROUTER_MAX_ACTIVE_JOBS) || 50;

export async function assertJobCapacity(organizationId: string, adding = 1): Promise<void> {
  const { count, error } = await createAdminClient().from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .in("status", IN_FLIGHT);
  if (error) throw error;
  if ((count ?? 0) + adding > maxActiveJobs()) {
    throw new RateLimitError(`This workspace already has ${count ?? 0} runs queued or running (limit ${maxActiveJobs()}). Wait for some to finish, or cancel them.`);
  }
}
