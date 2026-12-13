import { createStaticSticker } from "./stickers/convert";
import { stickerCommands } from "./atlas-stickers";
import { directAddress } from "./atlas-natural";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { DATA_DIR } from "./config";

export const groupHelp = [
  "!atlas [pergunta] — converse com o Atlas.",
  "!img [descrição] — gere uma imagem na Imajinarium.",
  "!fig ou !figurinha — transforme uma foto, um vídeo ou um GIF em figurinha.",
  "!som — faça uma figurinha com o áudio do vídeo.",
  "!foto, !video, !gif, !renomear e !extrair-audio — converta ou personalize.",
  "!cancelar-figurinha — cancele seu pedido.",
  "!resumo — resuma as mensagens das últimas 24 horas.",
  "!pesquisa [assunto] ou !search [assunto] — pesquise na internet.",
  "!noticias [assunto] — encontre notícias recentes.",
  "!preco [produto] — consulte fontes de preços.",
  "!site [URL] — leia uma página pública.",
  "!vision, !ler, !resolver e !meme — analise uma imagem recebida.",
  "!transcrever, !documento e !resumir — use a mídia anexada ou citada.",
  "!cancelar-midia — cancele a análise e apague o contexto temporário.",
  "!help — veja os comandos.",
  "!ping — verifique se o Atlas está online."
].join("\n");

const groupCommandPattern = new RegExp(String.raw`^!(atlas|img|resumo|pesquisa|search|not[ií]cias|pre[çc]o|site|vision|ler|resolver|meme|transcrever|documento|resumir|cancelar-midia|cancelar|help|ping|reagir|enviar-figurinha|${stickerCommands})(?:\s+([\s\S]*))?$`, "iu");

export function parseGroupCommand(text: string, mentioned: boolean, botName: string) {
  const match = groupCommandPattern.exec(text.trim());

  if (match?.[1]) return { name: match[1].toLowerCase(), input: match[2]?.trim() ?? "" };
  const addressed = /^([^,:\s]+)[,:]\s*([\s\S]*)$/u.exec(text.trim());
  if (addressed?.[1] && new Set(["atlas", botName.toLowerCase()]).has(addressed[1].toLowerCase())) {
    return { name: "atlas", input: addressed[2]?.trim() ?? "" };
  }
  const namedSearch = /^atlas\s+((?:pesquise|pesquisa|procure|busque|encontre|consulte|leia)\b[\s\S]*)$/iu.exec(text.trim());
  if (namedSearch?.[1]) return { name: "atlas", input: namedSearch[1] };
  const named = directAddress(text,botName);
  if (named !== undefined) return { name:"atlas",input:named };
  if (mentioned) return { name: "atlas", input: text.replace(/@\d+/gu, "").trim() };
  return undefined;
}

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Bahia", year: "numeric", month: "2-digit", day: "2-digit"
});
let quotaDb: Database | undefined;

export function reserveGroupImage(group: string, participant: string, limits: { participant: number; group: number }, day = dayFormat.format(new Date())) {
  if (!limits.participant || !limits.group) return "A geração de imagens está desativada para grupos.";
  if (!quotaDb) {
    quotaDb = new Database(join(DATA_DIR, "atlas-group-images.sqlite"));
    quotaDb.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS group_images (day TEXT, chat TEXT, sender TEXT, count INTEGER, PRIMARY KEY (day, chat, sender))");
  }
  const db = quotaDb;
  return db.transaction(() => {
    const counts = db.query<{ groupCount: number; participantCount: number }, [string, string, string]>(
      "SELECT COALESCE(SUM(count), 0) AS groupCount, COALESCE(SUM(CASE WHEN sender = ? THEN count ELSE 0 END), 0) AS participantCount FROM group_images WHERE chat = ? AND day = ?"
    ).get(participant, group, day);
    if ((counts?.participantCount ?? 0) >= limits.participant) return "Você atingiu seu limite de imagens neste grupo hoje.";
    if ((counts?.groupCount ?? 0) >= limits.group) return "Este grupo atingiu o limite de imagens de hoje.";
    db.query("INSERT INTO group_images VALUES (?, ?, ?, 1) ON CONFLICT (day, chat, sender) DO UPDATE SET count = count + 1").run(day, group, participant);
    db.query("DELETE FROM group_images WHERE day < ?").run(day);
  }).immediate();
}


export async function imageToSticker(bytes: Buffer): Promise<Buffer> {
  return (await createStaticSticker(bytes,"inteiro",undefined,65)).sticker;
}
