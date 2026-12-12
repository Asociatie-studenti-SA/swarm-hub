import crypto from "node:crypto";
import type { ConnectivityMode } from "./types.js";

export interface InviteBundle {
  v: 2;
  u: string; // Hub base URL
  p: string; // Public pairing code (NOT admin token, NOT HMAC secret)
  n: string; // Session name
  r: string; // Repo slug or URL
  m: ConnectivityMode;
}

export function generateSecret(prefix: string, bytes = 20): string {
  return `${prefix}_${crypto.randomBytes(bytes).toString("base64url")}`;
}

export function generatePin(): string {
  const num = crypto.randomInt(0, 1_000_000);
  return String(num).padStart(6, "0");
}

export function timingSafeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Encodes a single-string SwarmHub Invite Code.
 * Contains ONLY hub URL + pairing code + metadata — never raw admin or HMAC secrets.
 */
export function encodeInviteCode(input: {
  hubUrl: string;
  pairingCode: string;
  sessionName: string;
  repo: string;
  mode: ConnectivityMode;
}): string {
  const cleanUrl = input.hubUrl.replace(/\/mcp\/?$/, "").replace(/\/+$/, "");
  const payload: InviteBundle = {
    v: 2,
    u: cleanUrl,
    p: input.pairingCode,
    n: input.sessionName || "SwarmHub",
    r: input.repo || "",
    m: input.mode || "lan"
  };
  return `swarmhub_${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

export function decodeInviteCode(code: string): {
  hubUrl: string;
  pairingCode: string;
  sessionName: string;
  repo: string;
  mode: ConnectivityMode;
} {
  const trimmed = code.trim();
  if (!trimmed.startsWith("swarmhub_")) {
    throw new Error("Invalid invite code: must start with 'swarmhub_'.");
  }
  let parsed: Partial<InviteBundle>;
  try {
    const jsonStr = Buffer.from(trimmed.slice("swarmhub_".length), "base64url").toString("utf8");
    parsed = JSON.parse(jsonStr) as Partial<InviteBundle>;
  } catch {
    throw new Error("Corrupted invite code: unable to decode payload.");
  }
  if (!parsed.u || !parsed.p) {
    throw new Error("Corrupted invite code: missing hub URL or pairing code.");
  }
  return {
    hubUrl: parsed.u.replace(/\/mcp\/?$/, "").replace(/\/+$/, ""),
    pairingCode: parsed.p,
    sessionName: parsed.n || "SwarmHub",
    repo: parsed.r || "",
    mode: parsed.m || "lan"
  };
}

export interface JobSignatureInput {
  jobId: string;
  agentId: string;
  model?: string;
  role?: string;
  paths?: string[] | null;
  prompt: string;
}

export function buildJobCanonicalString(input: JobSignatureInput): string {
  return [
    input.jobId,
    input.agentId,
    input.model || "",
    input.role || "",
    JSON.stringify(input.paths ?? null),
    input.prompt
  ].join("\n");
}

export function signJobPayload(hmacSecret: string, input: JobSignatureInput): string {
  return crypto
    .createHmac("sha256", hmacSecret)
    .update(buildJobCanonicalString(input))
    .digest("hex");
}

export function verifyJobSignature(
  hmacSecret: string,
  input: JobSignatureInput,
  signature: string
): boolean {
  if (!hmacSecret || typeof signature !== "string") return false;
  const expected = signJobPayload(hmacSecret, input);
  return timingSafeMatch(signature, expected);
}
