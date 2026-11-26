// Reads Verdict's configuration from environment variables.
// Never log the token.

export interface VerdictConfig {
  apiUrl: string;
  apiToken: string;
  projectId: string;
  environmentKey: string;
  /** Flag evaluation API used by SDKs (ends with /). Cloud: edge API. Self-hosted: same host as the Admin API. */
  sdkUrl: string;
  /** Experimentation events API base (ends with /); events are POSTed to `${eventsUrl}v1/events`. */
  eventsUrl: string;
}

const slash = (u: string) => (u.endsWith("/") ? u : `${u}/`);

export function loadConfig(): { config: VerdictConfig; missing: string[] } {
  const apiUrl = (process.env.FLAGSMITH_API_URL ?? "https://api.flagsmith.com/api/v1").replace(/\/+$/, "");
  const apiToken = process.env.FLAGSMITH_API_TOKEN ?? "";
  const projectId = process.env.FLAGSMITH_PROJECT_ID ?? "";
  const environmentKey = process.env.FLAGSMITH_ENVIRONMENT_KEY ?? "";
  const cloud = apiUrl.includes("api.flagsmith.com");

  // Self-hosted: SDK URL is the API URL; events URL is the API URL ending in /api/ (SDK appends v1/events).
  const sdkUrl = slash(process.env.FLAGSMITH_SDK_URL ?? (cloud ? "https://edge.api.flagsmith.com/api/v1/" : apiUrl));
  const eventsUrl = slash(process.env.FLAGSMITH_EVENTS_URL ?? (cloud ? "https://events.api.flagsmith.com/" : apiUrl.replace(/\/v1$/, "")));

  const missing: string[] = [];
  if (!apiToken) missing.push("FLAGSMITH_API_TOKEN");
  if (!projectId) missing.push("FLAGSMITH_PROJECT_ID");
  if (!environmentKey) missing.push("FLAGSMITH_ENVIRONMENT_KEY");

  return { config: { apiUrl, apiToken, projectId, environmentKey, sdkUrl, eventsUrl }, missing };
}

export function isCloud(config: VerdictConfig): boolean {
  return config.apiUrl.includes("api.flagsmith.com");
}
