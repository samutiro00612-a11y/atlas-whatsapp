import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";
import { apiUsage, availableFreeModels, trackedRequest } from "./ai-policy";

const providers = {
  Gemini: { env: "GEMINI_API_KEY", docs: "https://aistudio.google.com/apikey", rank: 1, limits: "Conforme o projeto no Google AI Studio." },
  OpenRouter: { env: "OPENROUTER_API_KEY", docs: "https://openrouter.ai/settings/keys", rank: 2, limits: "O catálogo gratuito está sujeito à cota da conta." },
  Groq: { env: "GROQ_API_KEY", docs: "https://console.groq.com/keys", rank: 3, limits: "O limite depende do modelo e da organização." },
  Cerebras: { env: "CEREBRAS_API_KEY", docs: "https://cloud.cerebras.ai/", rank: 4, limits: "O limite depende do modelo e da organização." },
  Cloudflare: { env: "CLOUDFLARE_API_TOKEN", docs: "https://dash.cloudflare.com/profile/api-tokens", rank: 5, limits: "Workers Free: 10.000 neurônios por dia." },
  Ollama: { env: "", docs: "https://ollama.com/download", rank: 6, limits: "Capacidade do computador local." }
} as const;

export type ProviderId = keyof typeof providers;
const ids = Object.keys(providers) as ProviderId[];
const settingsPath = join(DATA_DIR, "atlas-ai.json");
const secretsPath = join(DATA_DIR, "atlas-ai-keys.json");
type ProviderConfig = { enabled: boolean; model: string; freeAccount: boolean; rpm: number; rpd: number };
type Settings = { order: ProviderId[]; recoverySeconds: number; strategy: "manual" | "quality" | "speed" | "availability"; providers: Partial<Record<ProviderId, ProviderConfig>> };
const defaults: Settings = { order: ids, recoverySeconds: 60, strategy: "manual", providers: {} };
const events: Array<{ provider: ProviderId; at: string; status: string }> = [];
const health = new Map<ProviderId, { until: number; latency?: number; remaining?: number }>();
let active: ProviderId | undefined;

function read<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

function save(file: string, value: unknown) {
  const temp = file + "." + crypto.randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" });
  renameSync(temp, file);
}

function setting(id: ProviderId, config: Settings) {
  return config.providers[id] ?? { enabled: id === "Gemini", model: "", freeAccount: false, rpm: 5, rpd: 40 };
}

function credential(id: ProviderId): string | undefined {
  if (id === "Ollama") return undefined;
  return read<Partial<Record<ProviderId, string>>>(secretsPath, {})[id] || process.env[providers[id].env] ||
    (id === "Gemini" ? process.env.GOOGLE_GENERATIVE_AI_API_KEY : id === "Groq" ? process.env.groq_api_key : undefined);
}

function eligible(id: ProviderId, selected: ProviderConfig, key?: string): boolean {
  if (!selected.enabled) return false;
  if (id === "Ollama") return true;
  if (id === "Cloudflare" && !/^[a-f0-9]{32}$/i.test(process.env.CLOUDFLARE_ACCOUNT_ID ?? "")) return false;
  return !!key && (id === "OpenRouter" || selected.freeAccount);
}

export function verifiedFreeProvider(id: ProviderId): boolean {
  return eligible(id, setting(id, read(settingsPath, defaults)), credential(id));
}

export function providerStatus() {
  const config = read(settingsPath, defaults);
  return {
    strategy: config.strategy, order: config.order, recoverySeconds: config.recoverySeconds,
    freeOnly: true, active, events,
    providers: ids.map((id) => ({
      id, ...setting(id, config), configured: id === "Ollama" || !!credential(id),
      eligible: eligible(id, setting(id, config), credential(id)),
      docs: providers[id].docs, limits: providers[id].limits, ...health.get(id), usage: apiUsage()[id]
    }))
  };
}

export function saveProviderSettings(body: Record<string, unknown>) {
  const config = read(settingsPath, defaults);
  if (body.strategy !== undefined) {
    if (!["manual", "quality", "speed", "availability"].includes(String(body.strategy))) throw new Error("Estratégia inválida.");
    config.strategy = body.strategy as Settings["strategy"];
  }
  if (body.order !== undefined) {
    if (!Array.isArray(body.order) || new Set(body.order).size !== ids.length || body.order.length !== ids.length ||
        body.order.some((id) => !ids.includes(id))) throw new Error("Ordem de provedores inválida.");
    config.order = body.order;
  }
  if (body.recoverySeconds !== undefined) config.recoverySeconds = validatedInt(body.recoverySeconds, 5, 3600);
  if (body.id !== undefined) {
    const id = providerId(body.id);
    const old = setting(id, config);
    const next = { ...old };
    if (typeof body.enabled === "boolean") next.enabled = body.enabled;
    if (typeof body.freeAccount === "boolean") next.freeAccount = body.freeAccount;
    if (typeof body.model === "string" && body.model.length <= 180) next.model = body.model.trim();
    if (body.rpm !== undefined) next.rpm = validatedInt(body.rpm, 1, 120);
    if (body.rpd !== undefined) next.rpd = validatedInt(body.rpd, 1, 10000);
    if (typeof body.key === "string" && body.key) {
      if (id === "Gemini" || id === "Ollama" || !/^[!-~]{10,512}$/.test(body.key)) {
        throw new Error("Chave inválida. A chave Gemini original é configurada no arquivo .env.");
      }
      const secrets = read<Partial<Record<ProviderId, string>>>(secretsPath, {});
      secrets[id] = body.key;
      save(secretsPath, secrets);
    }
    config.providers = { ...config.providers, [id]: next };
    health.delete(id);
  }
  save(settingsPath, config);
}

function validatedInt(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Error("Limite inválido.");
  return value;
}

function providerId(value: unknown): ProviderId {
  if (typeof value !== "string" || !ids.includes(value as ProviderId)) throw new Error("Provedor desconhecido.");
  return value as ProviderId;
}

function base(id: ProviderId) {
  switch (id) {
    case "OpenRouter": return "https://openrouter.ai/api/v1";
    case "Groq": return "https://api.groq.com/openai/v1";
    case "Cerebras": return "https://api.cerebras.ai/v1";
    case "Cloudflare": return "https://api.cloudflare.com/client/v4/accounts/" + process.env.CLOUDFLARE_ACCOUNT_ID + "/ai";
    case "Ollama": return "http://127.0.0.1:11434";
    default: throw new Error("URL não aplicável.");
  }
}

async function request(url: string, key?: string, payload?: object, timeout = 8000) {
  const response = await fetch(url, {
    method: payload ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(timeout),
    headers: { ...(key ? { Authorization: "Bearer " + key } : {}), ...(payload ? { "Content-Type": "application/json" } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {})
  });
  if (!response.ok) {
    const retry = response.headers.get("retry-after");
    const retryMs = retry ? (/^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 0;
    throw Object.assign(new Error("HTTP " + response.status), { status: response.status, retryMs: Math.max(0, retryMs || 0) });
  }
  return response;
}

const modelCache = new Map<ProviderId, { at: number; key: string | undefined; models: string[] }>();

export async function providerModels(value: unknown, refresh = true): Promise<string[]> {
  const id = providerId(value);
  const key = credential(id);
  const cached = modelCache.get(id);
  if (!refresh && cached?.key === key && cached && Date.now() - cached.at < 300_000) return cached.models;
  let models: string[];
  if (id === "Gemini" && !key) throw new Error("Chave não configurada.");
  if (id === "Gemini") models = (await availableFreeModels(key ?? "", refresh)).map(({ id }) => id);
  else if (id === "Ollama") {
    const data = await (await request(base(id) + "/api/tags")).json() as { models?: Array<{ name: string; size?: number; remote_host?: string; remote_model?: string }> };
    models = (data.models ?? []).filter((m) => !!m.size && !m.remote_host && !m.remote_model && !/cloud/i.test(m.name)).map((m) => m.name);
  } else if (id === "Cloudflare") {
    if (!key || !/^[a-f0-9]{32}$/i.test(process.env.CLOUDFLARE_ACCOUNT_ID ?? "")) throw new Error("Configure o token e CLOUDFLARE_ACCOUNT_ID.");
    // Published Workers AI chat model eligible on Workers Free.
    const result = await (await request(base(id) + "/models/search?search=gpt-oss-20b", key)).json() as { result?: Array<{ name: string }> };
    models = (result.result ?? []).map((model) => model.name).filter((name) => name === "@cf/openai/gpt-oss-20b");
  } else {
    if (id !== "OpenRouter" && !key) throw new Error("Chave não configurada.");
    const result = await (await request(base(id) + "/models", key)).json() as { data?: Array<{ id: string; pricing?: { prompt: string; completion: string; request?: string }; architecture?: { input_modalities?: string[]; output_modalities?: string[] } }> };
    models = (result.data ?? []).filter((model) => {
      if (id === "OpenRouter") return model.id === "openrouter/free" || Boolean(model.id.endsWith(":free") &&
        model.pricing && Number(model.pricing.prompt) === 0 && Number(model.pricing.completion) === 0 &&
        Number(model.pricing.request ?? 0) === 0 && model.architecture?.input_modalities?.includes("text") &&
        model.architecture?.output_modalities?.includes("text"));
      if (id === "Cerebras") return ["gpt-oss-120b", "qwen-3.8-27b"].includes(model.id);
      return ["openai/gpt-oss-20b", "openai/gpt-oss-120b"].includes(model.id);
    }).map(({id}) => id);
    if (id === "OpenRouter" && !models.includes("openrouter/free")) models.unshift("openrouter/free");
  }
  modelCache.set(id, { at: Date.now(), key, models });
  return models;
}

type TextRequest = { temperature?: number; onlyProvider?: ProviderId; systemInstruction?: string; text: string; maxOutputTokens?: number; localOnlyContext?: () => string };

async function generate(id: ProviderId, selected: ProviderConfig, input: TextRequest): Promise<{text:string; remaining?:number}> {
  const key = credential(id);
  const models = await providerModels(id, false);
  const ordered = [...models].sort((a,b) => Number(b === selected.model) - Number(a === selected.model));
  const model = ordered[0];
  if (!model) throw new Error("Modelo gratuito ou local indisponível.");
  const system = id === "Ollama" && input.localOnlyContext
    ? [input.systemInstruction, input.localOnlyContext()].filter(Boolean).join("\n")
    : input.systemInstruction;
  const messages = [
    ...(system ? [{ role: "system", content: system }] : []),
    { role: "user", content: input.text }
  ];
  const max = Math.max(128, input.maxOutputTokens ?? 512);
  const path = id === "Ollama" ? "/api/chat" : id === "Cloudflare" ? "/v1/chat/completions" : "/chat/completions";
  const payload = id === "Ollama" ? { model, messages, stream: false, options: { num_predict: max, temperature:input.temperature } } :
    { model, messages, stream: false, temperature:input.temperature, ...(id === "Groq" ? { max_completion_tokens: /^openai\/gpt-oss-/u.test(model) ? Math.max(400,max) : max, ...(/^openai\/gpt-oss-/u.test(model) ? {reasoning_effort:"low"} : {}) } : { max_tokens: max }) };
  let effectiveModel = model;
  return trackedRequest(id, async () => {
    const response = await request(base(id) + path, key, payload, 18_000);
    type ProviderMessage = {content?:string; tool_calls?:Array<{function?:{name?:string;arguments?:unknown}}>};
    const body = await response.json() as { model?: string; choices?: Array<{message?:ProviderMessage}>; message?:ProviderMessage };
    if (typeof body.model === "string" && /^[\w./:-]{1,180}$/u.test(body.model)) effectiveModel = body.model;
    const message=body.message ?? body.choices?.[0]?.message;
    const call=message?.tool_calls?.find(item=>item.function?.name==="send_sticker")?.function;
    const content=typeof message?.content==="string" ? message.content.trim() : "";
    const text=[content,call ? JSON.stringify({action:call.name,params:call.arguments}) : ""].filter(Boolean).join("\n");
    if (!text) throw new Error("Resposta de texto vazia.");
    const remaining = response.headers.get("x-ratelimit-remaining-requests");
    return { text, remaining: remaining && /^\d+$/.test(remaining) ? Number(remaining) : undefined };
  }, { perMinute: selected.rpm, perDay: selected.rpd }, () => effectiveModel).catch(error => {
    if (id === "OpenRouter" && model !== "openrouter/free" && [400,404,422].includes(Number(error?.status))) {
      return generate(id,{...selected,model:"openrouter/free"},input);
    }
    throw error;
  });
}

export async function routeText(input: TextRequest, gemini?: (model?: string) => Promise<string>): Promise<string> {
  const config = read(settingsPath, defaults);
  const order = input.onlyProvider ? [input.onlyProvider] : [...config.order];
  if (config.strategy === "quality") order.sort((a, b) => providers[a].rank - providers[b].rank);
  if (config.strategy === "speed") order.sort((a, b) => (health.get(a)?.latency ?? Infinity) - (health.get(b)?.latency ?? Infinity));
  if (config.strategy === "availability") order.sort((a, b) => (health.get(b)?.remaining ?? -1) - (health.get(a)?.remaining ?? -1));
  const deadline = Date.now() + 55_000;
  for (const id of order) {
    if (Date.now() >= deadline) break;
    const selected = setting(id, config);
    if ((id === "Gemini" && !gemini) || !eligible(id, selected, credential(id)) || (health.get(id)?.until ?? 0) > Date.now()) continue;
    const start = Date.now();
    try {
      const result = id === "Gemini" ? { text: await gemini!(selected.model || undefined), remaining: undefined } : await generate(id, selected, input);
      if (!result.text) throw new Error("Resposta de texto vazia.");
      health.set(id, { until: 0, latency: Date.now() - start, remaining: result.remaining });
      if (active !== id) log(id, active ? "Troca de " + active + " para " + id : "Provedor selecionado");
      active = id;
      return result.text;
    } catch (error) {
      const retry = Number((error as { retryMs?: number } | undefined)?.retryMs ?? 0);
      const summary = error instanceof Error && /^HTTP \d{3}$/.test(error.message) ? error.message : "Falha ou limite";
      health.set(id, { ...health.get(id), until: Date.now() + Math.max(config.recoverySeconds * 1000, retry) });
      log(id, summary);
    }
  }
  throw new Error("Os provedores gratuitos e locais disponíveis estão indisponíveis no momento.");
}

function log(provider: ProviderId, status: string) {
  events.unshift({ provider, status, at: new Date().toISOString() });
  if (events.length > 80) events.pop();
}

type VisionInput = { systemInstruction: string; text: string; mimeType: string; data: string };
type VisionModel = { id: string; pricing?: Record<string, string>; architecture?: { input_modalities?: string[]; output_modalities?: string[] } };
let visionCatalog: { expires: number; models: VisionModel[] } | undefined;

async function openRouterVisionModels(key: string) {
  if (visionCatalog && visionCatalog.expires > Date.now()) return visionCatalog.models;
  const { data } = await (await request(base("OpenRouter") + "/models", key)).json() as { data?: VisionModel[] };
  const isZero = (value?: string) => typeof value === "string" && /^0(?:\.0+)?$/u.test(value);
  const models = (data ?? []).filter(model => model.id.endsWith(":free") &&
    model.architecture?.input_modalities?.includes("image") && model.architecture.output_modalities?.includes("text") &&
    isZero(model.pricing?.prompt) && isZero(model.pricing?.completion) &&
    ["image", "request", "web_search"].every(item => model.pricing?.[item] === undefined || isZero(model.pricing[item])));
  visionCatalog = { expires: Date.now() + 300_000, models };
  return models;
}

export async function routeVision(input: VisionInput, gemini?: (model?: string) => Promise<string>, cloud = true, check = () => {}) {
  const config = read(settingsPath, defaults);
  for (const id of config.order) {
    check();
    if (!cloud && id !== "Ollama") continue;
    const selected = setting(id, config);
    const key = credential(id);
    if (!eligible(id, selected, key) || !["Gemini", "OpenRouter", "Ollama"].includes(id)) continue;
    try {
      if (id === "Gemini") {
        if (!gemini) continue;
        const text = await gemini(selected.model || undefined);
        if (text.trim()) return { text, provider: id };
      }
      if (id === "OpenRouter" && key) {
        const models = await openRouterVisionModels(key);
        const ordered = [...models].sort((a,b) => Number(b.id === selected.model) - Number(a.id === selected.model));
        for (const model of ordered.slice(0, 2)) {
          check();
          try {
            const text = await trackedRequest(id, async () => {
              const response = await request(base(id) + "/chat/completions", key, { model: model.id,
                messages: [{ role: "system", content: input.systemInstruction }, { role: "user", content: [
                  { type: "text", text: input.text }, { type: "image_url", image_url: { url: "data:" + input.mimeType + ";base64," + input.data } }
                ] }], max_tokens: 850 }, 15_000);
              const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
              const result = body.choices?.[0]?.message?.content?.trim();
              if (!result) throw new Error("Resposta visual vazia.");
              return result;
            }, { perMinute: selected.rpm, perDay: selected.rpd });
            return { text, provider: id };
          } catch (error) {
            const status = error instanceof Error && /^HTTP \d{3}$/u.test(error.message) ? error.message : "Falha ou limite de visão";
            log(id, status);
            if (/401|403|429|Limite local/iu.test(error instanceof Error ? error.message : "")) break;
          }
        }
      }
      if (id === "Ollama" && selected.model) {
        const installed = await providerModels(id, false);
        if (!installed.includes(selected.model)) continue;
        const metadata = await (await request(base(id) + "/api/show", undefined, { model: selected.model })).json() as { capabilities?: string[] };
        if (!metadata.capabilities?.includes("vision")) continue;
        const text = await trackedRequest(id, async () => {
          const response = await request(base(id) + "/api/chat", undefined, { model: selected.model, stream: false,
            messages: [{ role: "system", content: input.systemInstruction }, { role: "user", content: input.text, images: [input.data] }],
            options: { num_predict: 850 } }, 20_000);
          const body = await response.json() as { message?: { content?: string } };
          if (!body.message?.content?.trim()) throw new Error("Resposta visual vazia.");
          return body.message.content;
        }, { perMinute: selected.rpm, perDay: selected.rpd });
        return { text, provider: id };
      }
    } catch (error) {
      log(id, error instanceof Error && /^HTTP \d{3}$/u.test(error.message) ? error.message : "Falha ou limite de visão");
    }
  }
  throw new Error("Nenhum provedor gratuito de visão respondeu.");
}

export function freeVoiceGroq(fallback?: string) {
  const selected = setting("Groq", read(settingsPath, defaults));
  const key = credential("Groq") ?? fallback;
  return eligible("Groq", selected, key) && key ? { key, limits: { perMinute: selected.rpm, perDay: selected.rpd } } : undefined;
}

export function providerCapabilities() {
  return providerStatus().providers.map(({id, eligible}) => ({
    id, eligible, conversation: true,
    vision: id === "Gemini" ? "Modelos Gemini gratuitos compatíveis" :
      id === "OpenRouter" ? "Somente modelos :free com entrada de imagem e preços zerados" :
      id === "Ollama" ? "Modelo local selecionado com capacidade vision" : undefined,
    transcription: id === "Gemini" || id === "Groq",
    documents: id === "Gemini",
    tools: id === "Gemini"
  }));
}
