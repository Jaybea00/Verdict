"use client";
import { useFlagsmith } from "@flagsmith/flagsmith/react";
import { useState } from "react";
import type { Kit } from "@/lib/kit";

const TABS = [
  { id: "readme", label: "README", file: "README.md", type: "text/markdown" },
  { id: "demo_script", label: "Demo script", file: "demo-script.txt", type: "text/plain" },
  { id: "blurb", label: "Submission blurb", file: "blurb.txt", type: "text/plain" },
] as const;

export function OutputTabs({ kit }: { kit: Kit }) {
  const flagsmith = useFlagsmith();
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("readme");
  const [copied, setCopied] = useState(false);
  const current = TABS.find((t) => t.id === tab)!;
  const content = kit[tab];

  // Primary metric: the user actually took the output away.
  const used = (how: "copy" | "download") => flagsmith.trackEvent("output_used", { metadata: { how, tab } });

  const copy = async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(content);
      ok = true;
    } catch {
      // Clipboard API blocked (permissions, insecure context): fall back to a hidden textarea.
      const ta = document.createElement("textarea");
      ta.value = content;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand("copy");
      ta.remove();
    }
    if (!ok) return;
    used("copy");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([content], { type: current.type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = current.file;
    a.click();
    URL.revokeObjectURL(url);
    used("download");
  };

  return (
    <section className="card output">
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "tab active" : "tab"} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
        <span className="spacer" />
        <button className="secondary" onClick={copy}>
          {copied ? "Copied ✓" : "Copy"}
        </button>
        <button className="secondary" onClick={download}>
          Download
        </button>
      </div>
      <pre>{content}</pre>
      {kit.source === "template" && <p className="hint">Generated with the built-in template.</p>}
    </section>
  );
}
