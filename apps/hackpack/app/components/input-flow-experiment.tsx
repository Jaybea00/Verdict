"use client";
// Experiment point (from Verdict get_instrumentation): the flag is read HERE, where the variant is shown,
// so the $flag_exposure matches what the user actually saw.
import { useExperiment, useFlagsmithLoading } from "@flagsmith/flagsmith/react";
import { useState, type FormEvent } from "react";
import type { ProjectInput } from "@/lib/kit";

export const FLAG = "input_flow";

type Props = { onGenerate: (input: ProjectInput) => void; busy: boolean };

export function InputFlowExperiment(props: Props) {
  const flag = useExperiment(FLAG); // records one $flag_exposure for enrolled users
  const loading = useFlagsmithLoading();
  if (loading?.isLoading) return <p className="muted">Loading…</p>; // don't flash control before flags arrive
  if (flag?.enabled && flag.value === "guided") return <GuidedVariant {...props} />;
  return <ControlVariant {...props} />; // "control"
}

/** control: one big free-text form */
function ControlVariant({ onGenerate, busy }: Props) {
  const [description, setDescription] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onGenerate({ flow: "control", description });
  };
  return (
    <form className="card" onSubmit={submit} data-variant="control">
      <label htmlFor="desc">Describe your project</label>
      <p className="hint">What it does, who it&apos;s for, what you built it with — anything that helps.</p>
      <textarea
        id="desc"
        rows={9}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="e.g. Verdict is an MCP server that lets coding agents run Flagsmith A/B experiments end to end, with a human approving every risky step…"
        maxLength={2000}
        required
      />
      <button type="submit" disabled={busy || description.trim().length < 10}>
        {busy ? "Generating…" : "Generate my kit"}
      </button>
    </form>
  );
}

/** guided: three short questions */
function GuidedVariant({ onGenerate, busy }: Props) {
  const [what, setWhat] = useState("");
  const [who, setWho] = useState("");
  const [tech, setTech] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onGenerate({ flow: "guided", what, who, tech });
  };
  return (
    <form className="card" onSubmit={submit} data-variant="guided">
      <div className="step">
        <label htmlFor="what">
          <span className="num">1</span> What does it do?
        </label>
        <input id="what" value={what} onChange={(e) => setWhat(e.target.value)} placeholder="Runs A/B tests from your coding agent" maxLength={600} required />
      </div>
      <div className="step">
        <label htmlFor="who">
          <span className="num">2</span> Who is it for?
        </label>
        <input id="who" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Developers shipping features behind flags" maxLength={400} required />
      </div>
      <div className="step">
        <label htmlFor="tech">
          <span className="num">3</span> What did you build it with?
        </label>
        <input id="tech" value={tech} onChange={(e) => setTech(e.target.value)} placeholder="TypeScript, MCP SDK, Flagsmith" maxLength={400} required />
      </div>
      <button type="submit" disabled={busy || !what.trim() || !who.trim() || !tech.trim()}>
        {busy ? "Generating…" : "Generate my kit"}
      </button>
    </form>
  );
}
