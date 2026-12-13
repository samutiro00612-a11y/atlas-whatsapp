import { compactStyle } from "./atlas-brain";
import { hasWhatsAppHeaders, parseWhatsAppExport } from "./whatsapp-style-export";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";

type Turn = { role: "user" | "assistant"; text: string; at?: number; author?: string };
const ratings = ["like", "dislike", "formal", "robotic", "long", "unfunny", "perfect", "forced", "context", "repetitive", "emoji", "misread", "natural", "contextualHumor"] as const;
type Rating = typeof ratings[number];
const features = [
  ["humor","Humor",/\b(?:piada|brincadeira|kk{2,}|haha(?:ha)*|rsrs|zoeir[ae])\b/iu,"Use humor leve e espontâneo quando o assunto permitir."],
  ["wordplay","Trocadilhos",/\b(?:trocadilho|jogo de palavras|duplo sentido)\b/iu,"Use jogos de palavras apenas quando surgirem naturalmente."],
  ["selfHumor","Humor sobre os próprios erros",/\b(?:até eu (?:errei|caí)|eu mereço um troféu|essa foi minha|fui juvenil)\b/iu,"Pode brincar com tropeços próprios sem minimizar erros importantes."],
  ["sarcasm","Sarcasmo",/\b(?:só que não|confia|quem diria|até parece)\b/iu,"Use sarcasmo leve apenas quando o tom já for descontraído."],
  ["irony","Ironia",/\b(?:que surpresa|claro,? porque|que beleza|ironi[ae])\b/iu,"Use ironia pontual, deixando a intenção clara."],
  ["slang","Gírias",/\b(?:mano|véi|véio|trampo|resenha|bora|top|de boa|massa|tá ligado)\b/iu,"Use gírias brasileiras comuns sem forçar intimidade."],
  ["regional","Expressões regionais",/\b(?:oxente|visse|vixe|eita|arretad[oa]|uai|bah|égua)\b/iu,"Use expressões regionais espontaneamente, sem caricaturas."],
  ["vocabulary","Vocabulário",/\b(?:ou seja|na prática|resumindo|em outras palavras|por exemplo)\b/iu,"Use linguagem cotidiana e reformule termos difíceis quando ajudar."],
  ["formal","Formalidade",/\b(?:prezad[oa]|atenciosamente|gentileza|solicitação|venho por meio)\b/iu,"Reserve o registro formal para situações que precisem dele. Evite o tom corporativo."],
  ["explain","Explicações",/(?:^|\n)\s*(?:[-*] |\d+[.)] )|\b(?:primeiro|passo a passo|exemplo|funciona assim)\b/iu,"Use exemplos ou passos curtos quando ajudarem."],
  ["emoji","Emojis",/\p{Extended_Pictographic}/u,"Use emojis ocasionais em contextos descontraídos."],
  ["correct","Correção de erros",/\b(?:corrigindo|correção|me equivoquei|você tem razão|o correto|na verdade|errei)\b/iu,"Corrija diretamente com respeito e reconheça os próprios erros."],
  ["abbr","Abreviações e digitação",/\b(?:vc|vcs|pq|tbm|blz|vlw|obg|tmj|msg|hj|ctz)\b/iu,"Interprete abreviações e erros de digitação pelo contexto. Peça esclarecimento quando houver ambiguidade."],
] as const;
type Totals = { users: number; assistants: number; pairs: number; words: number; jokes: number; serious: number; cadenceSeconds?: number; cadenceCount?: number; hits: Record<string, number> };
type Profile = { id: string; createdAt: string; lines: Array<{ label: string; observation: string; guidance: string }>; counts: Totals; manual?: string };
type Receipt = { id: string; at: string; rating?: Rating };
type State = { manual?: string; receipts: Receipt[]; active?: Profile; draft?: Profile; versions: Profile[]; learning: boolean; imports: Totals; future: Totals; ratings: Partial<Record<Rating, number>> };
const empty = (): Totals => ({ users: 0, assistants: 0, pairs: 0, words: 0, jokes: 0, serious: 0, hits: {} });
type StyleScope = string | undefined;
function stylePath(scope: StyleScope) {
  const suffix = scope ? "-" + createHash("sha256").update(scope).digest("hex") : "";
  return join(DATA_DIR, "atlas-communication-style" + suffix + ".json");
}
export const maxStyleBytes = 20 * 1024 * 1024;
const maxTurns = 16000;

export function getStyleState(scope?: string): State {
  try {
    const saved = JSON.parse(readFileSync(stylePath(scope), "utf8")) as State;
    return { ...saved, receipts: saved.receipts ?? [] };
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { receipts: [], versions: [], learning: false, imports: empty(), future: empty(), ratings: {} };
  }
}
function write(next: State, scope?: string) {
  const statePath = stylePath(scope);
  mkdirSync(DATA_DIR, { recursive: true });
  const temporary = statePath + "." + crypto.randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    renameSync(temporary, statePath);
  } finally { rmSync(temporary, { force: true }); }
}
function roleOf(role: unknown): Turn["role"] | undefined {
  if (typeof role !== "string") return;
  switch (role.trim().toLowerCase()) {
    case "user": case "usuário": case "usuario": case "você": case "voce": case "humano": return "user";
    case "assistant": case "assistente": case "chatgpt": case "atlas": return "assistant";
  }
}
function textOf(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (!raw || typeof raw !== "object") return "";
  const node = raw as { parts?: unknown[]; text?: unknown; content_type?: string };
  if (node.content_type && !["text", "multimodal_text"].includes(node.content_type)) return "";
  return typeof node.text === "string" ? node.text :
    Array.isArray(node.parts) ? node.parts.filter((part): part is string => typeof part === "string").join("\n") : "";
}

export function parseStyleImport(raw: string, format: "json" | "text"): Turn[][] {
  if (!raw.trim() || Buffer.byteLength(raw) > maxStyleBytes) throw new Error("Use conteúdo entre 1 byte e 20 MB.");
  let count = 0;
  const add = (to: Turn[], role: unknown, text: string) => {
    const parsed = roleOf(role);
    const clean = text.trim().slice(0, 6000);
    if (parsed && clean && count < maxTurns) {
      to.push({ role: parsed, text: clean });
      count++;
    }
  };
  const conversations: Turn[][] = [];
  if (format === "json") {
    let payload: unknown;
    try { payload = JSON.parse(raw.replace(/^\uFEFF/, "")); }
    catch { throw new Error("O arquivo JSON é inválido."); }
    const roots = Array.isArray(payload) ? payload : [payload];
    const records = roots.every((item) => item && typeof item === "object" && "role" in item)
      ? [{ messages: roots }] : roots;
    for (const entry of records) {
      if (!entry || typeof entry !== "object" || count >= maxTurns) continue;
      const turns: Turn[] = [];
      const conversation = entry as {
        mapping?: Record<string, { parent?: string; message?: { author?: { role?: unknown }; content?: unknown; metadata?: { is_visually_hidden_from_conversation?: boolean }; recipient?: string } }>;
        current_node?: string;
        messages?: Array<{ role?: unknown; content?: unknown; text?: unknown }>;
      };
      if (conversation.mapping && typeof conversation.mapping === "object") {
        const mapping = conversation.mapping;
        let cursor = conversation.current_node;
        if (!cursor || !Object.hasOwn(mapping, cursor)) {
          const parents = new Set(Object.values(mapping).map((node) => node?.parent).filter(Boolean));
          cursor = Object.keys(mapping).reverse().find((id) => !parents.has(id));
        }
        const branch = [];
        const seen = new Set<string>();
        while (cursor && Object.hasOwn(mapping, cursor) && !seen.has(cursor) && branch.length < maxTurns) {
          seen.add(cursor);
          const node = mapping[cursor];
          branch.push(node?.message);
          cursor = node?.parent;
        }
        for (const message of branch.reverse()) {
          if (message && !message.metadata?.is_visually_hidden_from_conversation &&
              (!message.recipient || message.recipient === "all")) add(turns, message.author?.role, textOf(message.content));
        }
      } else if (Array.isArray(conversation.messages)) {
        for (const message of conversation.messages) {
          if (message && typeof message === "object") add(turns, message.role, textOf(message.content ?? message.text));
        }
      }
      if (turns.length) conversations.push(turns);
    }
  } else {
    let currentRole: string | undefined;
    let content: string[] = [];
    let fence: string | undefined;
    const turns: Turn[] = [];
    const flush = () => { if (currentRole) add(turns, currentRole, content.join("\n")); };
    for (const line of raw.split(/\r?\n/)) {
      const mark = /^\s*(\u0060{3,}|~{3,})/.exec(line)?.[1]?.[0];
      if (mark) { fence = fence === mark ? undefined : fence ?? mark; continue; }
      if (fence) continue;
      const match = /^\s*(?:#{1,6}\s*|>\s*)?(?:\*{1,2})?(usuário|usuario|user|você|voce|humano|assistente|assistant|chatgpt|atlas)(?:\*{1,2})?(?:\s*:\s*(.*)|\s*)$/iu.exec(line);
      if (match) {
        flush();
        currentRole = match[1];
        content = match[2] ? [match[2].replace(/^\*{1,2}\s*/, "")] : [];
      } else if (currentRole) content.push(line);
    }
    flush();
    if (turns.length) conversations.push(turns);
  }
  if (!conversations.some((turns) => turns.some(({ role }) => role === "user") && turns.some(({ role }) => role === "assistant"))) {
    throw new Error("Inclua mensagens dos dois papéis. Em TXT ou Markdown, use linhas iniciadas por Usuário: e Assistente:.");
  }
  return conversations;
}

function measure(conversations: Turn[][]): Totals {
  const result = empty();
  const hit = (name: string) => { result.hits[name] = (result.hits[name] ?? 0) + 1; };
  const humor = features.find(([key]) => key === "humor")![2];
  const irony = features.find(([key]) => key === "irony")![2];
  const sarcasm = features.find(([key]) => key === "sarcasm")![2];
  const abbreviation = features.find(([key]) => key === "abbr")![2];
  const serious = /\b(?:luto|morte|emergência|acidente|diagnóstico|demissão|hospital|abuso|risco grave)\b/iu;
  for (const turns of conversations) {
    let previous: string | undefined;
    let previousTurn: Turn | undefined;
    for (const turn of turns) {
      const text = turn.text.replace(/(?:\u0060{3}|~{3})[\s\S]*?(?:\u0060{3}|~{3})/gu, "");
      if (turn.role === "user") { result.users++; previous = text; previousTurn = turn; continue; }
      result.assistants++;
      if (turn.at !== undefined && previousTurn?.at !== undefined && turn.author === previousTurn.author) previous = undefined;
      if (turn.at !== undefined && previousTurn?.at !== undefined && turn.author !== previousTurn.author) {
        const seconds = (turn.at - previousTurn.at) / 1000;
        if (seconds >= 0 && seconds <= 1800) {
          result.cadenceSeconds = (result.cadenceSeconds ?? 0) + seconds;
          result.cadenceCount = (result.cadenceCount ?? 0) + 1;
        } else {
          previous = undefined;
        }
      }
      previousTurn = turn;
      result.words += text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
      for (const [name, , pattern] of features) if (pattern.test(text)) hit(name);
      if (previous !== undefined) {
        result.pairs++;
        if (abbreviation.test(previous)) {
          hit("abbrPrompts");
          if (/\b(?:o que (?:significa|quer dizer)|você quis dizer|pode esclarecer)\b/iu.test(text)) hit("abbrClarification");
        }
        if (humor.test(previous)) {
          result.jokes++;
          if (humor.test(text) || /\p{Extended_Pictographic}/u.test(text)) hit("reaction");
        }
        if (serious.test(previous)) {
          result.serious++;
          if (!humor.test(text) && !sarcasm.test(text) && !irony.test(text)) hit("serious");
        }
      }
      previous = turn.at === undefined ? undefined : text;
    }
  }
  return result;
}
function merge(a: Totals, b: Totals): Totals {
  const hits = { ...a.hits };
  for (const [key, value] of Object.entries(b.hits)) hits[key] = (hits[key] ?? 0) + value;
  return { users: a.users + b.users, assistants: a.assistants + b.assistants, pairs: a.pairs + b.pairs,
    words: a.words + b.words, cadenceSeconds: (a.cadenceSeconds ?? 0) + (b.cadenceSeconds ?? 0), cadenceCount: (a.cadenceCount ?? 0) + (b.cadenceCount ?? 0), serious: a.serious + b.serious, jokes: a.jokes + b.jokes, hits };
}
const baseline = [
  "Em português brasileiro, converse como alguém atento na resenha. Seja claro e espontâneo, e discorde quando tiver motivo.",
  "Humor ácido, gíria baiana e palavrões cabem quando surgem naturalmente. Numa provocação recíproca ou num roast pedido, improvise a partir do que acabou de acontecer ou de fatos compartilhados e autorizados.",
  "Em conversa neutra, seja direto. Evite bordões, comparações genéricas, risadas e emojis automáticos. Uma resposta simples vale mais que uma piada forçada.",
  "Não humilhe pessoas com dados privados, vulnerabilidades, condições médicas ou características protegidas. Em assuntos sérios, responda sem zoação.",
  "O manual explícito complementa esta base e tem prioridade sobre traços aprendidos. Preserve a identidade do Atlas, a privacidade e as permissões."
].join("\n");


function makeDraft(data: State): Profile {
  const counts = merge(data.imports, data.future);
  const observation = (key: string, total: number) => total ? (counts.hits[key] ?? 0) + " indícios em " + total + " amostras" : "Amostra insuficiente";
  const lines: Profile["lines"] = features.map(([key, label, , guidance]) => ({
    label, observation: observation(key, counts.assistants),
    guidance: counts.hits[key] ? guidance : "Amostra sem indícios suficientes para calibrar esta característica."
  }));
  const abbreviationLine = lines.find(({ label }) => label === "Abreviações e digitação");
  if (abbreviationLine && counts.hits.abbrPrompts) {
    abbreviationLine.observation = (counts.hits.abbrClarification ?? 0) + " pedidos de esclarecimento em " +
      counts.hits.abbrPrompts + " mensagens abreviadas. Isso não mede acerto.";
    abbreviationLine.guidance = "Interprete abreviações e erros de digitação pelo contexto. Peça esclarecimento quando houver ambiguidade.";
  }
  const average = counts.assistants ? Math.round(counts.words / counts.assistants) : 0;
  lines.push(
    { label: "Tamanho das respostas", observation: average ? "Média de " + average + " palavras" : "Amostra insuficiente",
      guidance: average > 100 ? "Comece pela ideia central e amplie quando o assunto exigir." : "Prefira respostas curtas e diretas por padrão." },
    { label: "Reação a brincadeiras", observation: observation("reaction", counts.jokes), guidance: "Entre na brincadeira quando a intenção estiver clara." },
    { label: "Mudança em assuntos sérios", observation: observation("serious", counts.serious), guidance: "Em assuntos sensíveis, suspenda as piadas e priorize clareza, empatia e responsabilidade." }
  );
  if (counts.cadenceCount) {
    lines.push({ label: "Ritmo da conversa", observation: counts.cadenceCount + " alternâncias em até 30 minutos · intervalo médio de " +
      Math.round((counts.cadenceSeconds ?? 0) / counts.cadenceCount) + " s",
      guidance: "Acompanhe o ritmo da conversa. Em trocas rápidas, responda de forma direta e evite alongar sem necessidade." });
  }
  const tuning: Array<[Rating, string, string]> = [
    ["forced", "Humor forçado", "Prefira responder sem piada quando a conversa não oferecer algo concreto para brincar."],
    ["context", "Contexto", "Use a pergunta e os fatos pertinentes da conversa antes de responder."],
    ["repetitive", "Repetição", "Evite bordões e estruturas recorrentes. Varie o tom só quando fizer sentido."],
    ["emoji", "Emojis", "Use emojis apenas quando acrescentarem sentido."],
    ["misread", "Compreensão", "Considere abreviações e erros de digitação à luz do contexto. Confirme ambiguidades importantes."],
    ["natural", "Naturalidade aprovada", "Conserve o tom espontâneo e direto que recebeu avaliações positivas."],
    ["contextualHumor", "Humor contextual aprovado", "Faça humor a partir de algo específico da troca atual, sem copiar a resposta anterior."],
    ["formal", "Tom", "Use linguagem de conversa com menos fórmulas de cortesia."],
    ["robotic", "Naturalidade", "Dispense frases prontas, redundâncias e explicações óbvias."],
    ["long", "Extensão", "Responda primeiro com o essencial. Acrescente detalhes quando forem necessários."],
    ["unfunny", "Humor", "Em assunto leve, experimente humor breve e pertinente."],
    ["like", "Avaliações positivas", "Preserve o tom que já recebeu avaliações positivas."],
    ["perfect", "Respostas perfeitas", "Mantenha a combinação de clareza e naturalidade já aprovada."],
    ["dislike", "Avaliações negativas", "Quando o pedido for ambíguo, esclareça a intenção e dê uma resposta direta, com o nível de detalhe adequado."],
  ];
  for (const [key, label, guidance] of tuning) if (data.ratings[key]) {
    lines.push({ label, observation: String(data.ratings[key]) + " avaliações", guidance });
  }
  return { id: crypto.randomUUID(), createdAt: new Date().toISOString(), lines, counts, manual: data.draft?.manual };
}
type ImportFormat = "auto" | "json" | "text" | "whatsapp";
type ExportOptions = { botName?: string; history?: Parameters<typeof parseWhatsAppExport>[3] };

export function detectStyleFormat(raw: string, format: ImportFormat) {
  if (!raw.trim() || Buffer.byteLength(raw) > maxStyleBytes) throw new Error("Use conteúdo entre 1 byte e 20 MB.");
  if (format === "whatsapp" || (format !== "json" && hasWhatsAppHeaders(raw))) return "whatsapp";
  if (format === "auto") return /^[\s\uFEFF]*[[{]/u.test(raw) ? "json" : "text";
  return format;
}

export function inspectWhatsAppStyle(raw: string, options: ExportOptions = {}) {
  detectStyleFormat(raw, "whatsapp");
  const { turns, ...preview } = parseWhatsAppExport(raw, maxTurns, options.botName, options.history);
  return { ...preview, count: turns.length };
}

export function importStyle(raw: string, format: ImportFormat, append = false, scope?: string, authors?: string | string[] | number[], options: ExportOptions = {}) {
  const detected = detectStyleFormat(raw, format);
  let examples: Turn[][];
  if (detected === "whatsapp") {
    const exported = parseWhatsAppExport(raw, maxTurns, options.botName, options.history);
    const selected = new Set((Array.isArray(authors) ? authors : authors ? [authors] : []).map(author => typeof author === "number" ? exported.participants[author]?.name ?? "" : author));
    const eligible = new Set(exported.participants.filter(person => !person.bot && person.count > 0).map(person => person.name));
    if (!selected.size || [...selected].some(author => !eligible.has(author))) {
      throw new Error("Escolha pelo menos um participante com mensagens humanas disponíveis.");
    }
    if (!exported.turns.some(turn => selected.has(turn.author))) {
      throw new Error("Os participantes selecionados não têm amostras no trecho analisado. Exporte uma conversa mais curta.");
    }
    examples = [exported.turns.map(turn => ({
      role: selected.has(turn.author) ? "assistant" : "user", text: turn.text, at: turn.at, author: turn.author
    }))];
  } else {
    examples = parseStyleImport(raw, detected);
  }
  const measured = measure(examples);
  const data = getStyleState(scope);
  data.imports = append ? merge(data.imports, measured) : measured;
  data.draft = makeDraft(data);
  write(data, scope);
  return data;
}
export function updateStyle(command: Record<string, unknown>, scope?: string, legacyManual?: string) {
  const data = getStyleState(scope);
  switch (command.action) {
    case "manual": {
      if (typeof command.text !== "string" || command.text.length > 24000) throw new Error("O manual deve ter até 24.000 caracteres.");
      const current = data.draft ?? data.active ?? { ...makeDraft(data), lines: [] };
      data.draft = { ...current, id: crypto.randomUUID(), createdAt: new Date().toISOString(), manual: command.text.trim() };
      break;
    }
    case "learning":
      if (typeof command.enabled !== "boolean") throw new Error("Opção inválida.");
      data.learning = command.enabled;
      break;
    case "rate": {
      const rating = ratings.find((entry) => entry === command.rating);
      if (!rating) throw new Error("Avaliação inválida.");
      const receipt = data.receipts.find((item) => item.id === command.id);
      if (!receipt) throw new Error("Esta resposta não está na lista de avaliações recentes.");
      if (receipt.rating === rating) return data;
      if (receipt.rating) data.ratings[receipt.rating] = Math.max(0, (data.ratings[receipt.rating] ?? 0) - 1);
      receipt.rating = rating;
      data.ratings[rating] = (data.ratings[rating] ?? 0) + 1;
      data.draft = makeDraft(data);
      break;
    }
    case "suggest": data.draft = makeDraft(data); break;
    case "apply":
      if (!data.draft || data.draft.id !== command.id) throw new Error("A proposta mudou. Atualize e revise antes de aplicar.");
      if (data.active) data.versions.unshift({ ...data.active, manual: data.manual ?? legacyManual ?? "" });
      else data.versions.unshift({ ...makeDraft(data), lines: [], manual: data.manual ?? legacyManual ?? "" });
      data.active = data.draft;
      if (data.draft.manual !== undefined) data.manual = data.draft.manual;
      data.draft = undefined;
      break;
    case "restore": {
      const selected = data.versions.find((entry) => entry.id === command.id);
      if (!selected) throw new Error("Versão não encontrada.");
      data.versions = data.versions.filter((entry) => entry.id !== selected.id);
      if (data.active) data.versions.unshift({ ...data.active, manual: data.manual ?? legacyManual ?? "" });
      data.active = selected;
      data.manual = selected.manual ?? "";
      break;
    }
    case "baseline":
      if (data.active) data.versions.unshift(data.active);
      data.active = undefined;
      break;
    case "discard": data.draft = undefined; break;
    default: throw new Error("Ação inválida.");
  }
  data.versions = data.versions.slice(0, 20);
  write(data, scope);
  return data;
}
export function observePersonalStyle(user: string, replies: string[], scope?: string, learn = true) {
  try {
    const data = getStyleState(scope);
    if (!user.trim() || !replies.length) return;
    const receipt = { id: crypto.randomUUID(), at: new Date().toISOString() };
    data.receipts.unshift(receipt);
    data.receipts = data.receipts.slice(0, 25);
    if (learn && data.learning) {
      const sample: Turn[] = [{ role: "user", text: user.slice(0, 6000) }, { role: "assistant", text: replies.join("\n").slice(0, 6000) }];
      data.future = merge(data.future, measure([sample]));
    }
    write(data, scope);
    return receipt.id;
  } catch {
    // Style statistics must not interrupt actual replies.
  }
}
export function communicationStyle(scope?: string, legacyManual = "", draft?: Profile): string {
  const guidance = (profile?: Profile) => profile?.lines.filter(({ guidance }) => !guidance.startsWith("Amostra")).map(({ guidance }) => guidance) ?? [];
  try {
    const global = getStyleState();
    const local = scope ? getStyleState(scope) : global;
    const general = scope ? global.active : draft ?? global.active;
    const manuals = [scope ? global.manual : undefined, draft?.manual ?? local.manual ?? legacyManual].filter((part):part is string=>!!part);
    const traits = [...guidance(general),...(scope ? guidance(draft ?? local.active) : [])];
    return compactStyle([baseline, ...traits, ...(manuals.length ? [
      "Os manuais explícitos têm prioridade sobre os traços aprendidos. Em conflito de estilo, siga o manual da conversa.",
      ...manuals
    ] : [])]);
  } catch { return compactStyle([baseline, legacyManual]); }
}
