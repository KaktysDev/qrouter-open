// `qrouter keys`: your own IonQ and IBM keys, saved to your QRouter workspace so
// jobs can run on your provider account.
//
// A key is never taken from the command line: shell history and process lists
// would keep a copy. It is typed at a hidden prompt, piped in, or read from an
// environment variable you name.

import process from "node:process";
import { ApiError } from "./api.mjs";
import { authenticate, promptSecret } from "./auth.mjs";
import { createPrompter } from "./prompt.mjs";
import { accent, blank, data, failure, glyph, info, line, rows, spinner, style, success, warn } from "./ui.mjs";

export const PROVIDERS = { ionq: "IonQ", ibm: "IBM Quantum" };

const BILLING_NOTE = {
  ionq: "IonQ bills your IonQ account for these runs. QRouter adds no charge.",
  ibm: "IBM bills the runtime to your IBM account. QRouter adds no charge.",
};

async function ask(question) {
  const prompter = createPrompter();
  try {
    return ((await prompter.ask(question)) ?? "").trim();
  } finally {
    prompter.close();
  }
}

async function readKey(provider, flags) {
  const variable = flags["from-env"];
  if (variable !== undefined) {
    const value = typeof variable === "string" ? process.env[variable]?.trim() : "";
    if (!value) throw new Error(`The environment variable ${typeof variable === "string" ? variable : "named by --from-env"} is empty or not set.`);
    return value;
  }
  const value = await promptSecret(`  ${accent(glyph.caret)} Paste your ${PROVIDERS[provider]} API key: `);
  if (!value) throw new Error("No key entered. Nothing was saved.");
  return value;
}

async function readCrn(flags) {
  if (typeof flags.crn === "string" && flags.crn.trim()) return flags.crn.trim();
  if (!process.stdin.isTTY) throw new Error("IBM also needs the instance CRN. Pass it with --crn.");
  const value = await ask(`  ${accent(glyph.caret)} IBM instance CRN (starts with crn:): `);
  if (!value) throw new Error("No CRN entered. Nothing was saved.");
  return value;
}

function machineList(machines = []) {
  const shown = machines.slice(0, 6).join(", ");
  return machines.length > 6 ? `${shown} +${machines.length - 6} more` : shown || "none listed";
}

function explain(error, baseUrl) {
  if (error instanceof ApiError && error.status === 403 && /scope/i.test(error.message)) {
    return `${error.message} Create a key that may manage provider keys, or add this one at ${baseUrl}/dashboard/providers.`;
  }
  return error.message;
}

export async function commandKeys(flags, positional, options) {
  const [action = "list", provider, extra] = positional;
  if (!["list", "add", "test", "remove"].includes(action)) {
    failure("Use qrouter keys list, add, test or remove.");
    return 1;
  }
  if (extra !== undefined || flags["api-key"] !== undefined) {
    failure("Do not pass a key on the command line: your shell history keeps it. Run qrouter keys add and paste it when asked.");
    return 1;
  }
  if (action !== "list" && !Object.hasOwn(PROVIDERS, provider ?? "")) {
    failure(`Which provider? qrouter keys ${action} ionq, or qrouter keys ${action} ibm.`);
    return 1;
  }

  const { client } = await authenticate({ ...options, allowPrompt: Boolean(process.stdin.isTTY) });
  blank();
  try {
    if (action === "list") return await list(client, flags);
    if (action === "add") return await add(client, provider, flags);
    if (action === "test") return await test(client, provider, flags);
    await client.removeProviderKey(provider);
    success(`${PROVIDERS[provider]} key removed. Runs already sent to ${PROVIDERS[provider]} keep running there.`);
    blank();
    return 0;
  } catch (error) {
    failure(explain(error, client.baseUrl));
    blank();
    return 1;
  }
}

async function list(client, flags) {
  const response = await client.providerKeys();
  if (flags.json) {
    data(JSON.stringify(response));
    return 0;
  }
  const saved = new Map((response.data ?? []).map((key) => [key.provider, key]));
  rows(Object.entries(PROVIDERS).map(([id, name]) => {
    const key = saved.get(id);
    return [name, key ? `••••${key.last4}  ${style.gray(`checked ${String(key.verified_at ?? "").slice(0, 10) || "never"}`)}  ${machineList(key.machines)}` : style.gray(`not added — qrouter keys add ${id}`)];
  }), { indent: "  " });
  if (response.platform_hardware) info(style.gray("This workspace may also run on the deployment's own hardware accounts."));
  blank();
  return 0;
}

async function add(client, provider, flags) {
  const crn = provider === "ibm" ? await readCrn(flags) : undefined;
  const apiKey = await readKey(provider, flags);
  const checking = spinner(`checking the key with ${PROVIDERS[provider]}…`).start();
  let saved;
  try {
    saved = await client.saveProviderKey(provider, crn ? { api_key: apiKey, crn } : { api_key: apiKey });
  } finally {
    checking.stop();
  }
  if (flags.json) {
    data(JSON.stringify(saved));
    return 0;
  }
  success(`${PROVIDERS[provider]} key saved ${style.gray(`(••••${saved?.last4 ?? apiKey.slice(-4)})`)}`);
  if (saved?.machines?.length) {
    info(`Machines: ${machineList(saved.machines)}`);
    line(`  ${style.gray(`Run on one by naming it: qrouter run circuit.qasm --target ${saved.machines[0]}`)}`);
  }
  warn(BILLING_NOTE[provider]);
  blank();
  return 0;
}

async function test(client, provider, flags) {
  const checking = spinner(`checking the saved ${PROVIDERS[provider]} key…`).start();
  let checked;
  try {
    checked = await client.testProviderKey(provider);
  } finally {
    checking.stop();
  }
  if (flags.json) data(JSON.stringify(checked));
  else success(`${PROVIDERS[provider]} accepted the key. Machines: ${machineList(checked?.machines)}`);
  blank();
  return 0;
}
