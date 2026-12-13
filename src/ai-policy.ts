import { AsyncLocalStorage } from "node:async_hooks";
import { listGeminiModelsForGenerateContent } from "./gemini-models";

export const freeGeminiModels = ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.1-flash-lite"];
const catalogs = new Map<string, { expires: number; models: ReturnType<typeof listGeminiModelsForGenerateContent> }>();
const stats = new Map<string, { attempts: number; failures: number; lastError?: string; lastSuccess?: string; lastFailure?: string; lastLatencyMs?: number }>();
const recent = new Map<string, number[]>();

type RequestTrace = { provider: string; model?: string; status?: number; outcome: "ok" | "erro" | "limite" };
const requestTrace = new AsyncLocalStorage<RequestTrace[]>();
export function withRequestTrace<T>(run: (trace: RequestTrace[]) => Promise<T>) {
  const trace: RequestTrace[] = [];
  return requestTrace.run(trace, () => run(trace));
}

export function apiUsage() {
  return Object.fromEntries(stats);
}

export async function availableFreeModels(key: string, refresh = false) {
  const now = Date.now();
  let entry = catalogs.get(key);
  if (!entry || entry.expires <= now || refresh) {
    const models = listGeminiModelsForGenerateContent(key).then(
      (items) => items.filter(({ id }) => freeGeminiModels.includes(id))
    );
    entry = { expires: now + 10 * 60_000, models };
    const current = entry;
    catalogs.set(key, entry);
    void models.catch(() => { if (catalogs.get(key) === current) catalogs.delete(key); });
  }
  return entry.models;
}

class LocalQuotaError extends Error {}

export async function trackedRequest<T>(provider: string, request: () => Promise<T>, limits?: { perMinute: number; perDay: number }, model?: string | (() => string | undefined)): Promise<T> {
  const selectedModel = () => typeof model === "function" ? model() : model;
  const now = Date.now();
  if (limits) {
    const window = (recent.get(provider) ?? []).filter((time) => time > now - 86_400_000);
    if (window.length >= limits.perDay || window.filter((time) => time > now - 60_000).length >= limits.perMinute) {
      requestTrace.getStore()?.push({provider,model:selectedModel(),outcome:"limite"});
      throw new LocalQuotaError("Limite local de requisições atingido para " + provider + ".");
    }
    window.push(now);
    recent.set(provider, window);
  }
  const entry = stats.get(provider) ?? { attempts: 0, failures: 0 };
  stats.set(provider, entry);
  entry.attempts++;
  const started = performance.now();
  try {
    const result = await request();
    entry.lastSuccess = new Date().toISOString();
    requestTrace.getStore()?.push({provider,model:selectedModel(),outcome:"ok"});
    return result;
  } catch (error) {
    entry.failures++;
    entry.lastFailure = new Date().toISOString();
    const status = errorStatus(error);
    requestTrace.getStore()?.push({provider,model:selectedModel(),outcome:"erro",status:status || undefined});
    entry.lastError = status ? "HTTP " + status : "Falha de conexão ou resposta";
    throw error;
  } finally {
    entry.lastLatencyMs = Math.round(performance.now() - started);
  }
}

function errorStatus(error: unknown): number {
  return Number((error as { status?: unknown } | null)?.status) || 0;
}

export async function withGeminiFallback<T>(key: string, selected: string, request: (model: string) => Promise<T>): Promise<T> {
  const available = await availableFreeModels(key);
  const models = [selected, ...freeGeminiModels].filter((model, i, all) =>
    all.indexOf(model) === i && available.some(({ id }) => id === model)
  );
  let lastError: unknown;
  let attempts = 0;
  for (const model of models) {
    for (const delay of [0, 500]) {
      if (++attempts > 3) break;

      if (delay) await Bun.sleep(delay + Math.random() * 250);
      try {
        return await trackedRequest("Gemini", () => request(model), { perMinute: 8, perDay: 100 }, model);
      } catch (error) {
        lastError = error;
        const status = errorStatus(error);
        if (error instanceof LocalQuotaError) throw error;
        if ([403, 404, 429].includes(status)) break;
        if (status !== 0 && ![408, 500, 502, 503, 504].includes(status)) throw error;
      }
    }
  }
  throw lastError ?? new Error("Nenhum modelo Gemini do plano gratuito está disponível para esta chave.");
}

export async function groqConversation(system: string, messages: Array<{ role: "user" | "assistant"; content: string }>): Promise<string> {
  const key = process.env.GROQ_API_KEY ?? process.env.groq_api_key;
  if (!key || process.env.ATLAS_GROQ_CHAT !== "true") throw new Error("Fallback de conversa Groq desativado.");
  return trackedRequest("Groq", async () => {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({
        model: "openai/gpt-oss-20b",
        messages: [{ role: "system", content: system }, ...messages],
        max_completion_tokens: 1024
      })
    });
    if (!response.ok) throw Object.assign(new Error("Groq HTTP " + response.status), { status: response.status });
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const reply = body.choices?.[0]?.message?.content?.trim();
    if (!reply) throw new Error("A Groq retornou uma resposta vazia.");
    return reply;
  }, { perMinute: 5, perDay: 50 });
}
