// Approval tokens: the server-side gate between a preview and a Flagsmith change.
//
// A preview tool calls issueApproval() with the exact payload it is about to apply and returns the
// token to the agent. The apply tool recomputes the payload and calls consumeApproval(). The token is
// random, single use, expires after 10 minutes, and is bound to a SHA-256 hash of the payload — so the
// agent cannot skip the preview, reuse an old approval, or change the plan after the human said yes.
import { createHash, randomBytes } from "node:crypto";

export type ApprovalKind = "create" | "start" | "ship";

export const APPROVAL_TTL_MS = 10 * 60 * 1000;

interface Entry {
  kind: ApprovalKind;
  hash: string;
  expiresAt: number;
  used: boolean;
}

const store = new Map<string, Entry>();

/** JSON with object keys sorted at every level, so equal values always hash the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as object)
        .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

export function hashPayload(payload: unknown): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export function issueApproval(kind: ApprovalKind, payload: unknown, now = Date.now()) {
  // Drop expired entries so the map can't grow without bound.
  for (const [t, e] of store) if (e.expiresAt < now) store.delete(t);

  const token = `vrd_${kind}_${randomBytes(16).toString("hex")}`;
  const hash = hashPayload(payload);
  const expiresAt = now + APPROVAL_TTL_MS;
  store.set(token, { kind, hash, expiresAt, used: false });
  return { token, hash, expiresAt: new Date(expiresAt).toISOString() };
}

export type ConsumeResult = { ok: true } | { ok: false; reason: string };

/** Validates and burns a token. Only a fully valid token is marked used. */
export function consumeApproval(
  kind: ApprovalKind,
  token: string | undefined,
  payload: unknown,
  now = Date.now(),
): ConsumeResult {
  if (!token) return { ok: false, reason: "No approval token. Run the preview tool, show it to the human, and pass the token they approved." };
  const e = store.get(token);
  if (!e)
    return {
      ok: false,
      reason: "Unknown approval token. It was not issued by this server (or the server restarted). Run the preview again.",
    };
  if (e.kind !== kind) return { ok: false, reason: `This token approves "${e.kind}", not "${kind}".` };
  if (e.used) return { ok: false, reason: "This approval token was already used. Each approval works once; run the preview again." };
  if (e.expiresAt < now) return { ok: false, reason: "This approval token expired (10 minutes). Run the preview again and get a fresh approval." };
  if (e.hash !== hashPayload(payload))
    return {
      ok: false,
      reason:
        "The changes no longer match what was approved (the plan was edited, or Flagsmith changed since the preview). Run the preview again and get a fresh approval.",
    };
  e.used = true;
  return { ok: true };
}

/** Test helper. */
export function _resetApprovals() {
  store.clear();
}
