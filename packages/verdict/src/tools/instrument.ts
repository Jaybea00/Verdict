// get_instrumentation: exact SDK code for an experiment, generated from its real flag, variation keys and
// metric event names, so the app and Flagsmith can't drift apart. Read-only. The agent applies the code
// as a normal diff, which the human approves in their client.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { mvValue, type ExperimentMetricLink } from "../flagsmith.js";
import { clientOrError, environmentKeyArg, explain, text } from "./common.js";

const SDK_VERSION = "^12.6.0";

interface Spec {
  flag: string;
  control: string;
  variants: Array<{ key: string; value: string }>;
  events: string[];
  envVar: string;
  cookie: string;
}

const camel = (s: string) => s.replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase());
const pascal = (s: string) => camel(s).replace(/^\w/, (c) => c.toUpperCase());

function nextjs(s: Spec, component: string): string {
  const branches = s.variants
    .map((v) => `  if (flag?.enabled && flag.value === ${JSON.stringify(v.value)}) return <${pascal(v.key)}Variant />;`)
    .join("\n");
  const stubs = [{ key: "control" }, ...s.variants]
    .map((v) => `function ${pascal(v.key)}Variant() {\n  return <div>{/* ${v.key} version */}</div>;\n}`)
    .join("\n\n");
  const track = s.events
    .map((e) => `// ${e}:\nflagsmith.trackEvent(${JSON.stringify(e)});`)
    .join("\n");

  return `### 1. Install
\`\`\`
npm install @flagsmith/flagsmith@${SDK_VERSION}
\`\`\`
Add to \`.env.local\` (client-side environment key — safe to expose, NOT the organisation API key):
\`\`\`
${s.envVar}=<environment key>
\`\`\`

### 2. \`lib/anonymous-id.ts\` — a stable identity per browser (experiments need identified users)
\`\`\`ts
const COOKIE = ${JSON.stringify(s.cookie)};

export function getOrCreateAnonymousId(): string {
  const found = document.cookie.split("; ").find((c) => c.startsWith(COOKIE + "="));
  if (found) return decodeURIComponent(found.split("=")[1]);
  const id = crypto.randomUUID();
  document.cookie = \`\${COOKIE}=\${id}; Path=/; Max-Age=31536000; SameSite=Lax\${location.protocol === "https:" ? "; Secure" : ""}\`;
  return id;
}
\`\`\`

### 3. \`app/providers.tsx\` — init with events on, identify, flush on page hide
\`\`\`tsx
"use client";
import flagsmith from "@flagsmith/flagsmith";
import { FlagsmithProvider } from "@flagsmith/flagsmith/react";
import { useEffect, useState, type ReactNode } from "react";
import { getOrCreateAnonymousId } from "@/lib/anonymous-id";

export function Providers({ children }: { children: ReactNode }) {
  const [identity, setIdentity] = useState<string | null>(null);
  useEffect(() => setIdentity(getOrCreateAnonymousId()), []);

  // The SDK buffers events for ~10 s; flush when the tab is hidden or closed so none are lost.
  useEffect(() => {
    const flush = () => void flagsmith.flushEvents();
    const onHide = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  if (!identity) return null;
  return (
    <FlagsmithProvider
      flagsmith={flagsmith}
      options={{
        environmentID: process.env.${s.envVar}!,
        identity,            // experiments only enrol identified users
        enableEvents: true,  // required for exposures and metric events
      }}
    >
      {children}
    </FlagsmithProvider>
  );
}
\`\`\`
Wrap the app in \`app/layout.tsx\`: \`<body><Providers>{children}</Providers></body>\`.

### 4. \`${component}\` — read the flag WHERE THE VARIANT IS SHOWN (this records the exposure)
\`\`\`tsx
"use client";
import { useExperiment, useFlagsmithLoading } from "@flagsmith/flagsmith/react";

export function ${pascal(s.flag)}Experiment() {
  const flag = useExperiment(${JSON.stringify(s.flag)}); // records one $flag_exposure for enrolled users
  const loading = useFlagsmithLoading();
  if (loading?.isLoading) return null; // don't flash control before flags arrive
${branches}
  return <ControlVariant />; // ${JSON.stringify(s.control)}
}

${stubs}
\`\`\`

### 5. Conversions — fire the metric event(s) at the moment of success
\`\`\`tsx
import { useFlagsmith } from "@flagsmith/flagsmith/react";
const flagsmith = useFlagsmith();
${track}
\`\`\``;
}

function javascript(s: Spec): string {
  return `### 1. Install
\`\`\`
npm install @flagsmith/flagsmith@${SDK_VERSION}
\`\`\`

### 2. Init, identify, expose, convert
\`\`\`js
import flagsmith from "@flagsmith/flagsmith";

const identity = getOrCreateAnonymousId(); // stable per user/browser; see cookie helper below

await flagsmith.init({
  environmentID: ENVIRONMENT_KEY, // client-side environment key
  identity,
  enableEvents: true,
});

// Call this where the variant is actually displayed: it records the exposure.
const flag = flagsmith.getExperimentFlag(${JSON.stringify(s.flag)});
${s.variants.map((v) => `if (flag?.enabled && flag.value === ${JSON.stringify(v.value)}) { /* show ${v.key} */ }`).join("\nelse ")}
else { /* show control (${JSON.stringify(s.control)}) */ }

// Conversions:
${s.events.map((e) => `flagsmith.trackEvent(${JSON.stringify(e)});`).join("\n")}

// Events are buffered ~10 s — flush before the page goes away:
window.addEventListener("pagehide", () => flagsmith.flushEvents());

function getOrCreateAnonymousId() {
  const c = document.cookie.split("; ").find((x) => x.startsWith(${JSON.stringify(s.cookie + "=")}));
  if (c) return decodeURIComponent(c.split("=")[1]);
  const id = crypto.randomUUID();
  document.cookie = \`${s.cookie}=\${id}; Path=/; Max-Age=31536000; SameSite=Lax\`;
  return id;
}
\`\`\``;
}

export function registerInstrument(server: McpServer) {
  server.registerTool(
    "get_instrumentation",
    {
      title: "Get SDK instrumentation code",
      description:
        "Returns exact Flagsmith SDK code for an experiment, generated from its real flag name, variation values and metric event names: " +
        "init with events enabled, a stable anonymous identity, exposure recorded where the variant is displayed, conversion events, and flush " +
        "on page hide. Read-only. Apply it as a normal code change the user reviews.",
      inputSchema: {
        environment_key: environmentKeyArg,
        experiment_id: z.number().int().positive(),
        stack: z.enum(["nextjs", "javascript"]).default("nextjs").describe("nextjs = Next.js App Router / React; javascript = plain browser JS"),
        component_path: z.string().default("app/components/experiment.tsx").describe("Where the variant UI lives (nextjs)"),
        env_var: z.string().default("NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY"),
        cookie_name: z.string().default("fs_anon_id"),
      },
    },
    async ({ experiment_id, stack, component_path, env_var, cookie_name, environment_key }) => {
      const c = await clientOrError(environment_key);
      if ("error" in c) return c.error;
      let exp, metrics;
      try {
        [exp, metrics] = await Promise.all([c.client.getExperiment(experiment_id), c.client.listMetrics()]);
      } catch (e) {
        return text(`Couldn't read experiment ${experiment_id}: ${explain(e)}`, true);
      }
      const feature = typeof exp.feature === "object" ? exp.feature : undefined;
      if (!feature) return text("Experiment response had no feature details.", true);

      const inRollout = new Set((exp.experiment_rollout?.multivariate_feature_state_values ?? []).map((v) => v.multivariate_feature_option));
      const opts = (feature.multivariate_options ?? []).filter((o) => inRollout.has(o.id));
      const unkeyed = opts.filter((o) => !o.key);
      const links = (exp.metrics ?? []) as ExperimentMetricLink[];
      const events = links.map((l) => metrics.find((m) => m.id === l.metric)?.definition?.event).filter((e): e is string => !!e);

      const spec: Spec = {
        flag: feature.name,
        control: exp.experiment_rollout?.feature_state_value?.value ?? feature.initial_value ?? "control",
        variants: opts.map((o) => ({ key: o.key ?? mvValue(o), value: mvValue(o) })),
        events,
        envVar: env_var,
        cookie: cookie_name,
      };

      const lines = [
        `## Instrumentation for "${exp.name}" (${stack})`,
        "",
        `Flag \`${spec.flag}\` · control "${spec.control}" · variants ${spec.variants.map((v) => `\`${v.key}\` = "${v.value}"`).join(", ")}`,
        `Metric events (case-sensitive, copy exactly): ${events.map((e) => `\`${e}\``).join(", ") || "none"}`,
        "",
        ...(unkeyed.length ? [`⚠️ ${unkeyed.length} variation(s) have no key — their exposures won't count. Fix in Flagsmith first.`, ""] : []),
        stack === "nextjs" ? nextjs(spec, component_path) : javascript(spec),
        "",
        "### Checklist",
        "- [ ] Every visitor is identified before the flag is read (anonymous id is fine)",
        "- [ ] The flag is read in the component that displays the variant, not earlier (exposure = what the user saw)",
        `- [ ] Event names match exactly: ${events.map((e) => `\`${e}\``).join(", ")}`,
        "- [ ] enableEvents: true; events flushed on page hide",
        "- [ ] Uses the environment key of the environment the experiment runs in",
        "",
        "Agent: apply this as a normal code change and let the user review the diff.",
      ];
      return text(lines.join("\n"));
    },
  );
}
