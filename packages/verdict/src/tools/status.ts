// verdict_status: checks config, credentials, project and warehouse in one call.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadConfig, isCloud } from "../config.js";
import { FlagsmithClient, FlagsmithApiError, warehouseHealth } from "../flagsmith.js";
import { environmentKeyArg } from "./common.js";

type Check = { name: string; status: "pass" | "warn" | "fail"; detail: string };

function explain(err: unknown): string {
  if (err instanceof FlagsmithApiError) {
    if (err.status === 401 || err.status === 403)
      return `Rejected (${err.status}). Check FLAGSMITH_API_TOKEN is an Organisation API key.`;
    if (err.status === 404) return `Not found (404) at ${err.path}. Check the ID or key.`;
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

export function registerStatus(server: McpServer) {
  server.registerTool(
    "verdict_status",
    {
      title: "Verdict status",
      description:
        "Checks that Verdict can reach Flagsmith: configuration, API key, project, features, and whether the environment's experiment warehouse is connected. Read-only.",
      inputSchema: {
        verbose: z.boolean().optional().describe("Include raw API responses"),
        environment_key: environmentKeyArg,
      },
    },
    async ({ verbose, environment_key }) => {
      const { config, missing } = loadConfig();
      if (environment_key) {
        config.environmentKey = environment_key;
        const i = missing.indexOf("FLAGSMITH_ENVIRONMENT_KEY");
        if (i >= 0) missing.splice(i, 1);
      }
      const checks: Check[] = [];
      const raw: Record<string, unknown> = {};

      if (missing.length) {
        return {
          content: [{ type: "text", text: `Verdict is not configured. Missing: ${missing.join(", ")}. See .env.example.` }],
          isError: true,
        };
      }
      checks.push({
        name: "Config",
        status: "pass",
        detail: `${isCloud(config) ? "Flagsmith Cloud" : "Self-hosted"} at ${config.apiUrl}`,
      });

      const client = new FlagsmithClient(config);

      try {
        const env = await client.getEnvironment();
        const same = String(env.project) === String(config.projectId);
        checks.push({
          name: "Environment",
          status: same ? "pass" : "fail",
          detail: same ? `"${env.name}" (${env.api_key})` : `"${env.name}" belongs to project ${env.project}, not ${config.projectId}`,
        });
      } catch (e) {
        checks.push({ name: "Environment", status: "fail", detail: explain(e) });
      }

      try {
        const p = await client.getProject();
        checks.push({ name: "API key + project", status: "pass", detail: `Project "${p.name}" (id ${p.id})` });
      } catch (e) {
        checks.push({ name: "API key + project", status: "fail", detail: explain(e) });
      }

      try {
        const f = await client.listFeatures();
        raw.features = f.map((x) => ({ id: x.id, name: x.name, type: x.type, multivariate_options: x.multivariate_options }));
        const names = f.map((x) => `${x.name} (${x.type})`).join(", ") || "none";
        checks.push({ name: "Features", status: "pass", detail: `${f.length}: ${names}` });
      } catch (e) {
        checks.push({ name: "Features", status: "fail", detail: explain(e) });
      }

      try {
        const w = await client.listWarehouseConnections();
        raw.warehouse = w;
        if (!w.length) {
          checks.push({ name: "Warehouse", status: "fail", detail: "No warehouse connection. Enable one in Environment Settings > Warehouse." });
        } else {
          for (const c of w) {
            const h = warehouseHealth(c);
            checks.push({ name: "Warehouse", status: h.ok ? "pass" : "warn", detail: h.detail });
          }
        }
      } catch (e) {
        checks.push({ name: "Warehouse", status: "fail", detail: explain(e) });
      }

      const icon = { pass: "✅", warn: "⚠️", fail: "❌" } as const;
      let text = checks.map((c) => `${icon[c.status]} ${c.name}: ${c.detail}`).join("\n");
      if (verbose) text += `\n\nRaw:\n${JSON.stringify(raw, null, 2)}`;

      return {
        content: [{ type: "text", text }],
        isError: checks.some((c) => c.status === "fail"),
      };
    },
  );
}
