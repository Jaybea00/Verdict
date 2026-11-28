#!/usr/bin/env node
// Verdict: an MCP server for the Flagsmith Experimentation lifecycle.
// IMPORTANT: stdout carries the MCP protocol. Log with console.error only.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerStatus } from "./tools/status.js";
import { registerPlan } from "./tools/plan.js";
import { registerCreate } from "./tools/create.js";
import { registerStart } from "./tools/start.js";
import { registerSimulate } from "./tools/simulate.js";
import { registerResults } from "./tools/results.js";
import { registerInstrument } from "./tools/instrument.js";
import { registerShip } from "./tools/ship.js";
import { registerDiagnose } from "./tools/diagnose.js";

const server = new McpServer({ name: "verdict", version: "0.1.0" });

registerStatus(server);
registerPlan(server);
registerCreate(server);
registerStart(server);
registerSimulate(server);
registerResults(server);
registerInstrument(server);
registerShip(server);
registerDiagnose(server);

await server.connect(new StdioServerTransport());
console.error("Verdict MCP server running on stdio");
