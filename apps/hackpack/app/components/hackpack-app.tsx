"use client";
import { useFlagsmith } from "@flagsmith/flagsmith/react";
import { useState } from "react";
import type { Kit, ProjectInput } from "@/lib/kit";
import { InputFlowExperiment } from "./input-flow-experiment";
import { OutputTabs } from "./output-tabs";

export function HackpackApp() {
  const flagsmith = useFlagsmith();
  const [kit, setKit] = useState<Kit | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = async (input: ProjectInput) => {
    flagsmith.trackEvent("generate_clicked"); // secondary metric
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      setKit(data as Kit);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <InputFlowExperiment onGenerate={generate} busy={busy} />
      {error && <p className="error">{error}</p>}
      {kit && <OutputTabs kit={kit} />}
    </>
  );
}
