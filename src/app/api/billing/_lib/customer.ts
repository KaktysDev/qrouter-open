import type Stripe from "stripe";

/**
 * The stored customer id, if Stripe agrees that customer belongs to this
 * workspace; otherwise null. The setup-intent route is the one place this app
 * creates customers, and it has always set metadata.organization_id.
 */
export async function workspaceCustomerId(stripe: Stripe, storedId: string, organizationId: string): Promise<string | null> {
  try {
    const customer = await stripe.customers.retrieve(storedId);
    if (!customer.deleted && customer.metadata?.organization_id === organizationId) return storedId;
  } catch (error) {
    // No such customer under this Stripe key.
    if ((error as { code?: string }).code !== "resource_missing") throw error;
  }
  console.warn(`Ignoring Stripe customer ${storedId}: its metadata does not name workspace ${organizationId}.`);
  return null;
}
