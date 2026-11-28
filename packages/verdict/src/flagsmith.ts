// Thin typed client for the Flagsmith Admin API. Shapes recorded in docs/API_NOTES.md.
import type { VerdictConfig } from "./config.js";

const REQUEST_TIMEOUT_MS = 20_000;

export class FlagsmithApiError extends Error {
  constructor(
    public status: number,
    public method: string,
    public path: string,
    public body: string,
  ) {
    super(`Flagsmith API ${status} on ${method} ${path}: ${body.slice(0, 800)}`);
  }
}

export interface Paginated<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface MvOption {
  id: number;
  type?: string | null;
  string_value?: string | null;
  integer_value?: number | null;
  boolean_value?: boolean | null;
  key?: string | null;
  default_percentage_allocation?: number;
}

export interface Feature {
  id: number;
  name: string;
  type: "STANDARD" | "MULTIVARIATE" | string;
  initial_value: string | null;
  default_enabled?: boolean;
  multivariate_options: MvOption[];
}

export interface Metric {
  id: number;
  name: string;
  description?: string;
  aggregation: "count" | "sum" | "mean" | "occurrence";
  direction: "up" | "down" | "informational";
  definition: { version?: number; event?: string; [k: string]: unknown };
}

export type ExperimentStatus = "created" | "running" | "paused" | "completed";

export interface ExperimentRollout {
  enabled: boolean;
  rollout_percentage: number;
  feature_state_value: { type: string; value: string };
  multivariate_feature_state_values: Array<{ multivariate_feature_option: number; percentage_allocation: number }>;
  audience?: { match: string; segments?: unknown[]; segment_ids?: number[] };
}

export interface ExperimentMetricLink {
  id: number;
  metric: number;
  metric_name: string;
  aggregation: string;
  direction: string;
  expected_direction: string;
}

export interface Experiment {
  id: number;
  feature: number | { id: number; name: string; type?: string; initial_value?: string | null; multivariate_options?: MvOption[] };
  experiment_rollout?: ExperimentRollout | null;
  metrics?: ExperimentMetricLink[] | Array<{ metric: string | number; expected_direction: string }>;
  name: string;
  hypothesis: string;
  status: ExperimentStatus;
  started_at?: string | null;
  ended_at?: string | null;
  [k: string]: unknown;
}

export interface WarehouseConnection {
  id: number;
  name?: string;
  warehouse_type?: string;
  status?: string;
  total_events_received?: number;
  last_event_received_at?: string | null;
}

export interface Environment {
  id: number;
  name: string;
  api_key: string;
  project: number;
}

/**
 * The managed "flagsmith" warehouse reports status "pending_connection" even while it ingests events and
 * computes results (seen 26 Nov), so judge health by events received rather than the status label.
 */
export function warehouseHealth(w: WarehouseConnection): { ok: boolean; detail: string } {
  const events = w.total_events_received ?? 0;
  const label = `${w.name ?? w.warehouse_type}: status "${w.status}", ${events} events received, last event ${w.last_event_received_at ?? "never"}`;
  if (w.status === "connected" || events > 0) return { ok: true, detail: label };
  return { ok: false, detail: `${label}. No events yet: the first real or simulated event will show whether it is receiving.` };
}

export function featureIdOf(e: Experiment): number {
  return typeof e.feature === "number" ? e.feature : e.feature.id;
}

export function mvValue(o: MvOption): string {
  return String(o.string_value ?? o.integer_value ?? o.boolean_value ?? "");
}

export class FlagsmithClient {
  constructor(private config: VerdictConfig) {}

  get projectId() {
    return this.config.projectId;
  }
  get environmentKey() {
    return this.config.environmentKey;
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const url = /^https?:\/\//.test(path) ? path : `${this.config.apiUrl}/${path.replace(/^\/+/, "")}`;
    let res: Response;
    try {
      res = await this.send(url, method, body);
    } catch (e) {
      const why = e instanceof Error && e.name === "TimeoutError" ? `no response after ${REQUEST_TIMEOUT_MS / 1000}s` : String(e);
      throw new FlagsmithApiError(0, method, path.replace(this.config.apiUrl, ""), `Network error: ${why}`);
    }
    const text = await res.text();
    if (!res.ok) throw new FlagsmithApiError(res.status, method, path.replace(this.config.apiUrl, ""), text);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private send(url: string, method: string, body?: unknown) {
    return fetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      method,
      headers: {
        Authorization: `Api-Key ${this.config.apiToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  get<T = unknown>(path: string) {
    return this.request<T>("GET", path);
  }
  post<T = unknown>(path: string, body?: unknown) {
    return this.request<T>("POST", path, body);
  }
  patch<T = unknown>(path: string, body?: unknown) {
    return this.request<T>("PATCH", path, body);
  }
  delete<T = unknown>(path: string) {
    return this.request<T>("DELETE", path);
  }

  /** Follows DRF `next` links and returns every result. */
  async listAll<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = path;
    while (next) {
      const page: Paginated<T> | T[] = await this.get<Paginated<T> | T[]>(next);
      if (Array.isArray(page)) return page;
      out.push(...page.results);
      next = page.next;
    }
    return out;
  }

  // --- Project & environment ---
  getProject() {
    return this.get<{ id: number; name: string }>(`projects/${this.projectId}/`);
  }

  getEnvironment() {
    return this.get<Environment>(`environments/${this.environmentKey}/`);
  }

  listFeatures() {
    return this.listAll<Feature>(`projects/${this.projectId}/features/`);
  }

  createFeature(body: { name: string; type: "MULTIVARIATE"; initial_value: string; default_enabled: boolean; description?: string }) {
    return this.post<Feature>(`projects/${this.projectId}/features/`, body);
  }

  createMvOption(featureId: number, body: { type: "unicode"; string_value: string; key: string; default_percentage_allocation: number }) {
    return this.post<MvOption>(`projects/${this.projectId}/features/${featureId}/mv-options/`, { feature: featureId, ...body });
  }

  // --- Experimentation (environment-scoped) ---
  listWarehouseConnections() {
    return this.get<WarehouseConnection[]>(`environments/${this.environmentKey}/warehouse-connections/`);
  }

  listExperiments() {
    return this.listAll<Experiment>(`environments/${this.environmentKey}/experiments/`);
  }

  listMetrics() {
    return this.listAll<Metric>(`environments/${this.environmentKey}/experiment-metrics/`);
  }

  createMetric(body: { name: string; description?: string; aggregation: Metric["aggregation"]; direction: Metric["direction"]; definition: { version: 1; event: string } }) {
    return this.post<Metric>(`environments/${this.environmentKey}/experiment-metrics/`, body);
  }

  createExperiment(body: unknown) {
    return this.post<Experiment>(`environments/${this.environmentKey}/experiments/`, body);
  }

  getExperiment(id: number) {
    return this.get<Experiment>(`environments/${this.environmentKey}/experiments/${id}/`);
  }

  startExperiment(id: number) {
    return this.post<Experiment>(`environments/${this.environmentKey}/experiments/${id}/start/`);
  }

  completeExperiment(id: number, body: { rollout_decision: "control" | "variant" | "disable"; rollout_variant?: number }) {
    return this.post<Experiment>(`environments/${this.environmentKey}/experiments/${id}/complete/`, body);
  }

  getResults<T = unknown>(id: number) {
    return this.get<{ results: T | null }>(`environments/${this.environmentKey}/experiments/${id}/results/`);
  }

  refreshResults(id: number) {
    return this.post(`environments/${this.environmentKey}/experiments/${id}/results/refresh/`);
  }

  listWarehouseEvents(connectionId: number) {
    return this.get<{ events: string[]; is_truncated: boolean }>(`environments/${this.environmentKey}/warehouse-connections/${connectionId}/events/`);
  }

  getExposures(id: number) {
    return this.get<{
      exposures: {
        as_of: string;
        payload: { excluded_identities?: number; timeseries?: { points: Array<{ bucket: string; new_identities: Record<string, number> }> } };
      } | null;
    }>(
      `environments/${this.environmentKey}/experiments/${id}/exposures/`,
    );
  }

  refreshExposures(id: number) {
    return this.post(`environments/${this.environmentKey}/experiments/${id}/exposures/refresh/`);
  }

  deleteExperiment(id: number) {
    return this.delete(`environments/${this.environmentKey}/experiments/${id}/`);
  }

  /** Dashboard link. Cloud: app.flagsmith.com. Self-hosted: the dashboard is served by the API's own host. */
  experimentUrl(id: number) {
    const app = this.config.apiUrl.includes("api.flagsmith.com") ? "https://app.flagsmith.com" : new URL(this.config.apiUrl).origin;
    return `${app}/project/${this.projectId}/environment/${this.environmentKey}/experiments/${id}`;
  }
}
