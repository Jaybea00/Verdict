// Shared types for the generated submission kit.
export interface ProjectInput {
  /** control flow: one free-text description */
  description?: string;
  /** guided flow: three short answers */
  what?: string;
  who?: string;
  tech?: string;
  /** which flow produced it (for logging only) */
  flow: "control" | "guided";
}

export interface Kit {
  readme: string;
  demo_script: string;
  blurb: string;
  source: "gemini" | "template";
}

export const MAX_INPUT = 2000;

export function describeInput(p: ProjectInput): string {
  if (p.flow === "guided")
    return [`What it does: ${p.what ?? ""}`, `Who it's for: ${p.who ?? ""}`, `Tech used: ${p.tech ?? ""}`].join("\n");
  return p.description ?? "";
}
