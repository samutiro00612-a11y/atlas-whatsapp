import { imageLog, imageNetworkCode, imageTrace, safeImageCode, safeRequestId } from "./image-studio-log";
import { trackedRequest } from "./ai-policy";
import { createHash } from "node:crypto";

const endpoint = "https://imajinarium.com/api/v1/images";
let pending = 0;
let imageQueue: Promise<unknown> = Promise.resolve();
export type ImageGenerationUpdate = { phase: "queued"; position: number } | { phase: "generating" | "downloading" };
type ImageObserver = (update: ImageGenerationUpdate) => void;
const waiting = new Set<{ observer?: ImageObserver }>();
export const imageQueueSnapshot = () => ({ waiting: waiting.size, admitted: pending, capacity: 6 });

function notify(observer: ImageObserver | undefined, update: ImageGenerationUpdate) {
  try { observer?.(update); } catch { /* A status observer must not interrupt generation. */ }
}

function notifyQueue() {
  let position = 1;
  for (const entry of waiting) notify(entry.observer, { phase: "queued", position: position++ });
}

class ImageRequestError extends Error {
  constructor(message: string, readonly code = "request_error", readonly http?: number, readonly requestId?: string) {
    super(message);
  }
}

export function imageRequestMessage(error: unknown): string {
  return error instanceof ImageRequestError ? error.message : "Não consegui gerar ou enviar a imagem. Confira o histórico no painel do Atlas.";
}

type ImageRecord = {
  id: string;
  status: string;
  prompt: string;
  created_at: string;
  images?: Array<{ url: string }>;
  error?: { code?: string; message?: string } | null;
};

export function imageIntent(text: string): string | undefined {
  const command = text.match(/^\/(?:img|image)(?:\s+(.*))?$/iu);
  if (command) return command[1]?.trim() ?? "";
  const natural = text.match(/^(?:atlas[,\s:]+)?(?:por favor[,\s]+)?(?:gere?|gera|crie|cria|faça|faz|desenhe|desenha|edite|edita|altere|altera|modifique|modifica)\s+(?:(?:uma?|essa|esta|a)\s+)?(?:imagem|foto|ilustração|arte)\b[\s,:-]*(?:(?:de|do|da|com)\s+)?(.*)$/iu);
  return natural?.[1]?.trim().replace(/[.!?]+$/u, "");
}

export function imageEditingIntent(text: string): boolean {
  return /^(?:atlas[,\s:]+)?(?:por favor[,\s]+)?(?:edit|alter|modifi|remov|troqu|mud|melhor|ajust|transform)\p{L}*\b/iu.test(text);
}

async function request(path = "", init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
  return trackedRequest("Imajinarium", () => fetchApi(path, init, signal));
}

async function fetchApi(path: string, init: RequestInit, jobSignal?: AbortSignal): Promise<Response> {
  const key = process.env.IMAJINARIUM_API_KEY?.trim();
  if (!key) throw new ImageRequestError("Configure a chave da Imajinarium no painel do Atlas.", "missing_key");
  const timeout = AbortSignal.timeout(15_000);
  const signal = jobSignal ? AbortSignal.any([timeout, jobSignal]) : timeout;
  let response: Response;
  try {
    response = await fetch(endpoint + path, {
      ...init, redirect: "error", signal,
      headers: { Authorization: "Bearer " + key, ...init.headers }
    });
  } catch (error) {
    const code = signal.aborted ? "timeout" : imageNetworkCode(error);
    throw new ImageRequestError(code === "timeout" ? "A Imajinarium demorou para responder." :
      "A conexão com a Imajinarium falhou.", code);
  }
  if (response.ok) return response;
  const data = await response.json().catch(() => null) as { error?: { code?: string } } | null;
  const messages: Record<number, string> = {
    400: data?.error?.code === "prompt_blocked" ? "O prompt foi recusado pela Imajinarium." : "A Imajinarium recusou a solicitação.",
    401: "A chave da Imajinarium foi recusada.",
    403: "A chave ou a conta não tem permissão para esta operação.",
    429: "Limite da Imajinarium atingido. Tente novamente mais tarde."
  };
  const requestId = safeRequestId(response.headers.get("x-request-id"));
  throw new ImageRequestError((messages[response.status] ?? "A Imajinarium retornou HTTP " + response.status + ".") +
    (requestId ? " Referência " + requestId + "." : ""),
    safeImageCode(data?.error?.code) ?? "http_error", response.status, requestId);
}

export async function imageHistory() {
  return (await (await request("?limit=20")).json()) as { data?: ImageRecord[] };
}

export async function generateImage(prompt: string, messageKey: string, canStart?: () => boolean, observer?: ImageObserver): Promise<Buffer> {
  const trace = imageTrace(messageKey);
  if (!prompt || Array.from(prompt).length > 2000) {
    imageLog(trace, "admission", { event: "error", code: "invalid_prompt_length" });
    throw new ImageRequestError("Descreva a imagem em até 2.000 caracteres. Exemplo /img um cachorro astronauta");
  }
  if (pending >= 6) {
    imageLog(trace, "admission", { event: "error", code: "queue_full" });
    throw new ImageRequestError("A fila de imagens está cheia. Tente novamente em instantes.");
  }
  const entry = { observer };
  if (pending) {
    waiting.add(entry);
    notify(observer, { phase: "queued", position: waiting.size });
  }
  pending++;
  const job = imageQueue.then(async () => {
    if (waiting.delete(entry)) notifyQueue();
    try {
      if (canStart && !canStart()) {
        imageLog(trace, "admission", { event: "error", code: "not_authorized" });
        throw new ImageRequestError("Solicitação pausada ou não autorizada.");
      }
      notify(observer, { phase: "generating" });
      return await executeImageJob(prompt, messageKey, trace, observer, canStart);
    } finally {
      pending--;
    }
  });
  imageQueue = job.catch(() => undefined);
  return job;
}

async function abortable<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let cancel: () => void = () => {};
  const timeout = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([timeout, operation()]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

async function executeImageJob(
  prompt: string, messageKey: string, trace: string, observer?: ImageObserver, canStart?: () => boolean
): Promise<Buffer> {
  const began = performance.now();
  const generationTimeout = AbortSignal.timeout(180_000);
  let stage = "create";
  let attempt = 1;
  let latestRequest: string | undefined;
  let image: ImageRecord | undefined;
  const report = (error: unknown, event = "error") => {
    const known = error instanceof ImageRequestError ? error : undefined;
    imageLog(trace, stage, {
      event, attempt, code: known?.code ?? imageNetworkCode(error), http: known?.http,
      requestId: known?.requestId ?? (stage === "download" ? undefined : latestRequest), providerStatus: safeImageCode(image?.status),
      elapsedMs: Math.round(performance.now() - began)
    });
  };
  const read = async (path: string, init?: RequestInit) => {
    const signal = AbortSignal.any([generationTimeout, AbortSignal.timeout(15_000)]);
    return abortable(signal, async () => {
      latestRequest = undefined;
      const response = await request(path, init, signal);
      latestRequest = safeRequestId(response.headers.get("x-request-id"));
      let body: ImageRecord;
      try { body = await response.json() as ImageRecord; }
      catch {
        if (signal.aborted) throw signal.reason;
        throw new ImageRequestError("A Imajinarium retornou uma resposta inválida.", "invalid_json", response.status);
      }
      if (!body || typeof body.id !== "string" || !body.id || typeof body.status !== "string" || !body.status) {
        throw new ImageRequestError("A Imajinarium retornou uma tarefa sem identificador ou status.", "invalid_job", response.status);
      }
      return body;
    }).catch((error: unknown) => {
      if (signal.aborted && !generationTimeout.aborted) {
        throw new ImageRequestError("A Imajinarium demorou para responder.", "timeout");
      }
      throw error;
    });
  };

  try {
    for (;;) {
      stage = "create";
      image = undefined;
      const attemptKey = attempt === 1 ? messageKey : messageKey + ":refunded-render-retry";
      const idempotencyKey = createHash("sha256").update(attemptKey).digest("hex");
      image = await read("", {
        method: "POST",
        headers: { "Content-Type": "application/json", Prefer: "wait=0", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ prompt })
      });
      stage = "poll";
      let pollFailures = 0;
      while (!["succeeded", "failed", "canceled", "cancelled"].includes(image.status)) {
        await abortable(generationTimeout, () => Bun.sleep(3_000));
        try {
          image = await read("/" + encodeURIComponent(image.id));
          pollFailures = 0;
        } catch (error) {
          const retry = error instanceof ImageRequestError && (
            ["timeout", "transport_error", "ECONNRESET", "ETIMEDOUT", "ConnectionClosed"].includes(error.code) ||
            [502, 503, 504].includes(error.http ?? 0)
          );
          if (generationTimeout.aborted || !retry || ++pollFailures > 2) throw error;
          report(error, "poll_retry");
        }
      }
      if (image.status === "succeeded") break;
      const refunded = image.status === "failed" && image.error?.code === "render" &&
        /\ballowance was refunded\b/i.test(image.error.message ?? "");
      const failure = new ImageRequestError(refunded ?
        "A renderização falhou na Imajinarium. A API informou que a cota foi devolvida." :
        "A Imajinarium não concluiu a geração.", safeImageCode(image.error?.code) ?? "render_incomplete");
      if (refunded && attempt === 1 && !generationTimeout.aborted && (!canStart || canStart())) {
        report(failure, "refunded_render_retry");
        attempt++;
        continue;
      }
      throw failure;
    }
    stage = "download";
    notify(observer, { phase: "downloading" });
    let file: URL;
    try { file = new URL(image.images?.[0]?.url ?? ""); }
    catch { throw new ImageRequestError("A geração terminou sem um endereço de arquivo válido.", "invalid_download_url"); }
    if (file.protocol !== "https:" || file.username || file.password) {
      throw new ImageRequestError("Endereço de imagem inválido.", "invalid_download_url");
    }
    const signal = AbortSignal.timeout(30_000);
    const bytes = await abortable(signal, async () => {
      const response = await fetch(file, { redirect: "error", signal });
      if (!response.ok) throw new ImageRequestError("A imagem foi gerada, mas o servidor recusou o download.", "download_http", response.status);
      if (!response.body || !/^image\/(?:jpeg|png|webp)(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
        throw new ImageRequestError("A imagem foi gerada, mas o arquivo veio em um formato inesperado.", "download_type", response.status);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) throw new ImageRequestError("A imagem excede o limite de envio de 16 MB.", "download_size");
        chunks.push(chunk);
      }
      if (!size) throw new ImageRequestError("O arquivo da imagem está vazio.", "download_empty");
      return Buffer.concat(chunks);
    });
    imageLog(trace, stage, { event: "complete", attempt, bytes: bytes.length, elapsedMs: Math.round(performance.now() - began) });
    return bytes;
  } catch (error) {
    let failure = error;
    if (!(error instanceof ImageRequestError)) {
      const code = generationTimeout.aborted ? "timeout" : imageNetworkCode(error);
      failure = new ImageRequestError(stage === "download"
        ? (code === "timeout" ? "A imagem foi gerada, mas o download demorou demais." : "A imagem foi gerada, mas não consegui baixar o arquivo.")
        : (code === "timeout" ? "A geração demorou demais. Confira o histórico da Imajinarium." : "Não consegui consultar a geração na Imajinarium."),
      code);
    }
    report(failure);
    throw failure;
  }
}
