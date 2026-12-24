"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { KeyRound, Loader2 } from "lucide-react";

type Provider = "ionq" | "ibm";
type SavedKey = { provider: Provider; last4: string; verified_at: string | null; machines: string[] };

const PROVIDERS: Array<{ id: Provider; name: string; billing: string; where: string }> = [
  { id: "ionq", name: "IonQ", billing: "IonQ bills your IonQ account.", where: "cloud.ionq.com" },
  { id: "ibm", name: "IBM Quantum", billing: "IBM bills the runtime to your IBM account.", where: "quantum.cloud.ibm.com" },
];

async function call(path: string, init?: RequestInit) {
  const response = await fetch(path, init);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error?.message ?? "The request failed. Try again.");
  return body;
}

/** Your own IonQ and IBM keys. A saved key is never sent back to the browser. */
export default function ProviderKeys({ realMachines }: { realMachines: boolean }) {
  const router = useRouter();
  const [keys, setKeys] = useState<SavedKey[] | null>(null);
  const [editing, setEditing] = useState<Provider | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [crn, setCrn] = useState("");
  const [busy, setBusy] = useState<Provider | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setKeys((await call("/api/v1/provider-keys")).data);
    } catch (problem) {
      setKeys([]);
      setError((problem as Error).message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  function open(provider: Provider | null) {
    setEditing(provider);
    setApiKey("");
    setCrn("");
    setError(null);
    setNote(null);
  }

  async function run(provider: Provider, action: () => Promise<string>) {
    setBusy(provider);
    setError(null);
    setNote(null);
    try {
      const message = await action();
      await load();
      router.refresh();
      setNote(message);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function save(event: FormEvent, provider: Provider, name: string) {
    event.preventDefault();
    run(provider, async () => {
      await call(`/api/v1/provider-keys/${provider}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(provider === "ibm" ? { api_key: apiKey, crn } : { api_key: apiKey }),
      });
      setEditing(null);
      setApiKey("");
      return `${name} key saved and checked.`;
    });
  }

  return (
    <section className="console-panel provider-keys">
      <div className="panel-title">
        <KeyRound size={16} />
        <div>
          <h2>Your provider keys</h2>
          <small>{realMachines ? "Run on real machines with your own account. QRouter adds no charge." : "Keys run the IonQ simulator. Real machines are not switched on here yet."}</small>
        </div>
      </div>

      {PROVIDERS.map(({ id, name, billing, where }) => {
        const saved = keys?.find((key) => key.provider === id);
        return (
          <div className="provider-key" key={id}>
            <div className="provider-key-line">
              <b>{name}</b>
              <span>
                {keys === null ? "Checking…" : saved
                  ? `Saved ••••${saved.last4}${saved.machines.length ? ` · ${saved.machines.slice(0, 4).join(", ")}${saved.machines.length > 4 ? ` +${saved.machines.length - 4}` : ""}` : ""}`
                  : "Not added"}
              </span>
              <div>
                {busy === id && <Loader2 className="spin" size={15} />}
                {saved && <button type="button" disabled={busy !== null} onClick={() => run(id, async () => {
                  await call(`/api/v1/provider-keys/${id}/test`, { method: "POST" });
                  return `${name} accepted the saved key.`;
                })}>Test</button>}
                <button type="button" disabled={busy !== null} onClick={() => open(editing === id ? null : id)}>
                  {editing === id ? "Cancel" : saved ? "Replace" : "Add key"}
                </button>
                {saved && <button type="button" disabled={busy !== null} onClick={() => {
                  if (!confirm(`Remove your ${name} key? Jobs already sent keep running at ${name}.`)) return;
                  run(id, async () => {
                    await call(`/api/v1/provider-keys/${id}`, { method: "DELETE" });
                    return `${name} key removed.`;
                  });
                }}>Remove</button>}
              </div>
            </div>

            {editing === id && (
              <form onSubmit={(event) => save(event, id, name)}>
                <label className="modal-field">
                  <span>API key from {where}</span>
                  <input type="password" autoComplete="new-password" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} required minLength={8} />
                </label>
                {id === "ibm" && (
                  <label className="modal-field">
                    <span>Instance CRN</span>
                    <input autoComplete="off" spellCheck={false} placeholder="crn:v1:bluemix:public:quantum-computing:…" value={crn} onChange={(event) => setCrn(event.target.value)} required />
                  </label>
                )}
                <p>{billing} The key is encrypted and only used for your workspace&apos;s jobs.</p>
                <button className="console-primary" type="submit" disabled={busy !== null}>Check and save</button>
              </form>
            )}
          </div>
        );
      })}

      {error && <p className="provider-key-message error" role="alert">{error}</p>}
      {note && <p className="provider-key-message" role="status">{note}</p>}
    </section>
  );
}
