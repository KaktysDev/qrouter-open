"use client";

import { Building2, Check, Loader2, User } from "lucide-react";
import { useState } from "react";

export default function SettingsForm({ initial }: { initial: { fullName: string; email: string; organization: string } }) {
  const [fullName, setFullName] = useState(initial.fullName);
  const [organization, setOrganization] = useState(initial.organization);
  const [savedName, setSavedName] = useState(initial.organization);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setSaved(false);
    setProblem(null);
    try {
      // The workspace name is sent only when edited, so members can still save their own name.
      const renamed = organization.trim() && organization.trim() !== savedName;
      const response = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ full_name: fullName, ...(renamed ? { organization_name: organization } : {}) }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(data?.error?.message ?? "Could not save.");
      }
      if (renamed) setSavedName(organization.trim());
      setSaved(true);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="console-grid settings-grid">
      <section className="console-panel settings-section">
        <div className="panel-title"><User size={16} /><h2>Profile</h2></div>
        <div className="form-grid two">
          <label><span>Full name</span><input value={fullName} maxLength={120} onChange={(event) => setFullName(event.target.value)} /></label>
          <label><span>Email</span><input value={initial.email} disabled /></label>
        </div>
      </section>
      <section className="console-panel settings-section">
        <div className="panel-title"><Building2 size={16} /><h2>Workspace</h2></div>
        <label><span>Workspace name</span><input value={organization} maxLength={80} onChange={(event) => setOrganization(event.target.value)} /></label>
      </section>
      {problem && <p className="form-error" role="alert">{problem}</p>}
      <button type="button" className="console-primary settings-save" onClick={save} disabled={busy}>
        {busy ? <Loader2 className="spin" size={15} /> : saved ? <Check size={15} /> : null}
        {saved ? "Saved" : "Save"}
      </button>
    </div>
  );
}
