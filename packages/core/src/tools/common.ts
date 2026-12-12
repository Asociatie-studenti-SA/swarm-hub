import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export function jsonResult(payload: unknown, isError = false): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload)
      }
    ],
    isError
  };
}

export function fromEngineResult(payload: { ok?: boolean; valid?: boolean } & Record<string, unknown>): CallToolResult {
  const failed = payload.ok === false || payload.valid === false;
  return jsonResult(payload, failed);
}
