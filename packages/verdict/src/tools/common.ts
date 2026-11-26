// Shared helpers for tool handlers.
import { loadConfig } from "../config.js";
import { FlagsmithClient, FlagsmithApiError } from "../flagsmith.js";

export type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

export function text(t: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) };
}

/** Returns a client, or a ready-to-return error result if Verdict isn't configured. */
export function clientOrError(): { client: FlagsmithClient } | { error: ToolResult } {
  const { config, missing } = loadConfig();
  if (missing.length) return { error: text(`Verdict is not configured. Missing: ${missing.join(", ")}. See .env.example.`, true) };
  return { client: new FlagsmithClient(config) };
}

/** Exact error text for the user — never guess or hide what Flagsmith said. */
export function explain(err: unknown): string {
  if (err instanceof FlagsmithApiError) {
    if (err.status === 401 || err.status === 403)
      return `Rejected (${err.status}) on ${err.method} ${err.path}. Check FLAGSMITH_API_TOKEN is an Organisation API key. Body: ${err.body.slice(0, 300)}`;
    if (err.status === 404) return `Not found (404) on ${err.method} ${err.path}. Check FLAGSMITH_PROJECT_ID / FLAGSMITH_ENVIRONMENT_KEY. Body: ${err.body.slice(0, 300)}`;
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}
