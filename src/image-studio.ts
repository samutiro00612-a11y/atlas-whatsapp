import { imageLog, imageNetworkCode, imageTrace } from "./image-studio-log";
import type { WAMessageKey } from "baileys";
import { generateImage, imageRequestMessage, type ImageGenerationUpdate } from "./imajinarium";

type Stage = ImageGenerationUpdate | { phase: "preparing" | "sending" | "complete" } | { phase: "failed"; detail: string };
const labels = {
  preparing: "Preparando solicitação",
  queued: "Aguardando na fila",
  generating: "Gerando imagem",
  downloading: "Baixando resultado",
  sending: "Enviando imagem",
  complete: "Geração concluída",
  failed: "Não foi possível concluir"
};
export const loadingFrames = ["▓▓▓░░░░░░░", "░▓▓▓░░░░░░", "░░▓▓▓░░░░░", "░░░▓▓▓░░░░",
  "░░░░▓▓▓░░░", "░░░░░▓▓▓░░", "░░░░░░▓▓▓░", "░░░░░░░▓▓▓"];

export function elapsedLabel(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? seconds + " s" : Math.floor(seconds / 60) + " min " + (seconds % 60) + " s";
}

function panel(stage: Stage, elapsed: number, frame: number): string {
  const done = stage.phase === "complete";
  const failed = stage.phase === "failed";
  return [
    "*ATLAS IMAGE STUDIO*",
    done ? "██████████" : failed ? "░░░░░░░░░░" : loadingFrames[frame % loadingFrames.length],
    "*Status* · " + labels[stage.phase],
    (done || failed ? "*Tempo total*" : "*Tempo decorrido*") + " · " + elapsedLabel(elapsed),
    "*Provedor* · Imajinarium AI",
    ...(stage.phase === "queued" ? ["*Posição na fila* · " + stage.position + "ª"] : []),
    ...(failed ? [stage.detail] : [])
  ].join("\n");
}

export type ImageStudioTransport = {
  allowed: () => boolean;
  open: (text: string) => Promise<WAMessageKey | undefined>;
  edit: (key: WAMessageKey, text: string) => Promise<void>;
  sendImage: (image: Buffer, caption?: string) => Promise<void>;
  sendError: (text: string) => Promise<void>;
};

const panelTimeoutMs = 5_000;

export async function panelOperation<T>(run: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException("Panel update timed out", "TimeoutError")), panelTimeoutMs);
  });
  try {
    return await Promise.race([deadline, run()]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runImageStudio(
  prompt: string,
  messageKey: string,
  transport: ImageStudioTransport,
  generate = generateImage
): Promise<void> {
  if (!transport.allowed()) return;
  const trace = imageTrace(messageKey);
  const began = performance.now();
  const elapsed = () => performance.now() - began;
  const report = (stage: string, error: unknown) => imageLog(trace, stage, {
    event: "error", code: imageNetworkCode(error), elapsedMs: Math.round(elapsed())
  });
  let stage: Stage = { phase: "preparing" };
  let frame = 0;
  let key: WAMessageKey | undefined;
  let finished = false;
  let editingUnavailable = false;
  let editTimedOut = false;
  let queuedEdit = false;
  let chain = Promise.resolve();

  function refresh() {
    if (finished || editingUnavailable || queuedEdit || !key?.id || !transport.allowed()) return;
    queuedEdit = true;
    chain = chain.then(async () => {
      queuedEdit = false;
      if (finished || editingUnavailable || !key?.id || !transport.allowed()) return;
      const target = key;
      try {
        await panelOperation(() => transport.edit(target, panel(stage, elapsed(), frame)));
      } catch (error) {
        editingUnavailable = true;
        editTimedOut = imageNetworkCode(error) === "timeout";
        report("panel_edit", error);
      }
    });
  }

  // Start the panel independently. Its network operations never gate the queue or media upload.
  const opening = panelOperation(() => transport.open(panel(stage, elapsed(), frame))).then((target) => {
    key = target;
    if (key?.id) refresh();
    else imageLog(trace, "panel_open", { event: "error", code: "missing_message_key" });
  }).catch((error) => report("panel_open", error));
  const timer = setInterval(() => {
    frame++;
    refresh();
  }, 4_000);
  timer.unref();

  let total = 0;
  try {
    const image = await generate(prompt, messageKey, transport.allowed, (update) => {
      stage = update;
      refresh();
    });
    if (!transport.allowed()) return;
    stage = { phase: "sending" };
    refresh();
    try {
      await transport.sendImage(image, !key?.id || editingUnavailable ? "Imagem gerada pela Imajinarium AI." : undefined);
      stage = { phase: "complete" };
      imageLog(trace, "whatsapp_image", { event: "complete", bytes: image.length, elapsedMs: Math.round(elapsed()) });
    } catch (error) {
      report("whatsapp_image", error);
      stage = { phase: "failed", detail: "Não consegui enviar a imagem pelo WhatsApp. Ela está no histórico da Imajinarium no painel do Atlas." };
    }
  } catch (error) {
    stage = { phase: "failed", detail: imageRequestMessage(error) };
  } finally {
    total = elapsed();
    finished = true;
    clearInterval(timer);
  }

  await opening;
  await chain;
  if (!transport.allowed()) return;
  if (key?.id && !editTimedOut) {
    const target = key;
    try {
      await panelOperation(() => transport.edit(target, panel(stage, total, frame)));
      return;
    } catch (error) {
      report("panel_finish", error);
    }
  }
  if (stage.phase === "failed") {
    try { await panelOperation(() => transport.sendError(panel(stage, total, frame))); }
    catch (error) { report("whatsapp_error_notice", error); }
  }
}
