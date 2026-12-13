import { guardianEvent } from "./guardian";
import { appendFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { LOG_DIR } from "./config";

export function imageTrace(messageKey: string): string {
  return createHash("sha256").update(messageKey).digest("hex").slice(0, 16);
}

export function safeImageCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9_-]{1,48}$/i.test(value) ? value : undefined;
}

export function safeRequestId(value: string | null): string | undefined {
  return value && /^req_[a-z0-9]{8,48}$/i.test(value) ? value : undefined;
}

export function imageNetworkCode(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
    const code = (error as { code?: unknown }).code;
    if (["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "ENETUNREACH",
      "ConnectionClosed", "ConnectionRefused", "FailedToOpenSocket", "UnexpectedRedirect"].includes(String(code))) {
      return String(code);
    }
  }
  return "transport_error";
}

export function imageLog(trace: string, stage: string, fields: {
  event: string; code?: string; http?: number; requestId?: string; elapsedMs?: number;
  providerStatus?: string; attempt?: number; bytes?: number
}): void {
  if (fields.event === "error" || fields.event.endsWith("_retry")) guardianEvent("imagens", stage + " · " + fields.event, fields.http ?? fields.code);
  const line = JSON.stringify({ at: new Date().toISOString(), trace, stage, ...fields });
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(join(LOG_DIR, "image-studio.jsonl"), line + "\n", "utf8");
  } catch {
    // File logging must not block image delivery.
    try { console.warn(line); } catch { /* No additional logging sink. */ }
  }
}
