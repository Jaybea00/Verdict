// Shared helpers for tool handlers.
import { z } from "zod";
import { loadConfig, type VerdictConfig } from "../config.js";
import { FlagsmithClient, FlagsmithApiError } from "../flagsmith.js";

export type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

export function text(t: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) };
}

/** Optional per-call environment. Approval tokens are bound to the environment, so a token issued
 * for one environment can never apply changes in another. */
export const environmentKeyArg = z
  .string()
  .regex(/^[A-Za-z0-9]{10,64}$/, "an environment key (letters and digits)")
  .optional()
  .describe(
    "Flagsmith environment key to act on (it must belong to the configured project). Default: FLAGSMITH_ENVIRONMENT_KEY. " +
      "Only target a production environment when the user asked for it.",
  );

/**
 * Returns a client for the configured environment, or for `environmentKey` when given (after checking
 * that environment belongs to the configured project). On failure returns a ready-to-return error.
 */
export async function clientOrError(
  environmentKey?: string,
): Promise<{ client: FlagsmithClient; config: VerdictConfig } | { error: ToolResult }> {
  const { config, missing } = loadConfig();
  if (environmentKey) {
    config.environmentKey = environmentKey;
    const i = missing.indexOf("FLAGSMITH_ENVIRONMENT_KEY");
    if (i >= 0) missing.splice(i, 1);
  }
  if (missing.length) return { error: text(`Verdict is not configured. Missing: ${missing.join(", ")}. See .env.example.`, true) };
  const client = new FlagsmithClient(config);
  if (environmentKey) {
    try {
      const env = await client.getEnvironment();
      if (String(env.project) !== String(config.projectId))
        return { error: text(`Environment "${env.name}" belongs to project ${env.project}, not the configured project ${config.projectId}. Refused.`, true) };
    } catch (e) {
      return { error: text(`Couldn't use environment key ${environmentKey}: ${explain(e)}`, true) };
    }
  }
  return { client, config };
}

/** Exact error text for the user — never guess or hide what Flagsmith said. */
export function explain(err: unknown): string {
  if (err instanceof FlagsmithApiError) {
    if (err.status === 401 || err.status === 403)
      return `Rejected (${err.status}) on ${err.method} ${err.path}. Check FLAGSMITH_API_TOKEN is an Organisation API key. Body: ${err.body.slice(0, 300)}`;
    if (err.status === 404) return `Not found (404) on ${err.method} ${err.path}. Check FLAGSMITH_PROJECT_ID / the environment key. Body: ${err.body.slice(0, 300)}`;
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}
