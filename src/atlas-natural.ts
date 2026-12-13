import { searchIntent, type SearchIntent } from "./atlas-search";
import { imageIntent } from "./imajinarium";
import type { ConversationPolicy } from "./types";

export const tools = {
  img: { description:"Criar uma imagem", example:"Faz uma imagem de um cachorro de moto.", capability:"imagem", permission:"images", max:2000 },
  figurinha: { description:"Transformar fotos, vídeos e GIFs em figurinhas com !fig ou !som", example:"Faz uma figurinha disso.", capability:"local", permission:"stickers", max:0 },
  pesquisa: { description:"Pesquisar na web e citar fontes", example:"Pesquisa quanto custa um PS5.", capability:"pesquisa", permission:"search", max:600 },
  noticias: { description:"Encontrar notícias recentes", example:"Quais são as notícias de hoje sobre o assunto?", capability:"pesquisa", permission:"search", max:600 },
  preco: { description:"Pesquisar preços", example:"Quanto custa um PS5?", capability:"pesquisa", permission:"search", max:600 },
  site: { description:"Ler uma página pública", example:"Lê este site para mim: https://example.org", capability:"pesquisa", permission:"search", max:2000 },
  vision: { description:"Interpretar imagens", example:"O que tem nessa foto?", capability:"visão", permission:"vision", max:2000 },
  resolver: { description:"Explicar questões de uma imagem", example:"Resolve isso aqui.", capability:"visão", permission:"vision", max:2000 },
  meme: { description:"Interpretar um meme", example:"Me explica a piada desse meme.", capability:"visão", permission:"vision", max:2000 },
  ler: { description:"Extrair texto de mídia", example:"O que está escrito nessa foto?", capability:"ocr", permission:"vision", max:2000 },
  transcrever: { description:"Transcrever um áudio", example:"Oq esse cara falou?", capability:"transcrição", permission:"voice", max:2000 },
  documento: { description:"Ler um documento", example:"Me explica esse PDF.", capability:"documento", permission:"documents", max:2000 },
  resumir: { description:"Resumir mídia recebida", example:"Resume esse áudio.", capability:"multimídia", permission:"context", max:2000 },
  resumo: { description:"Resumir o histórico do grupo", example:"Resume o que aconteceu hoje no grupo.", capability:"texto", permission:"summaries", max:0 },
  memoria: { description:"Consultar a memória pessoal", example:"O que você lembra sobre minhas preferências?", capability:"memória", permission:"owner", max:2000 },
  lembrete: { description:"Criar um lembrete pessoal", example:"Me lembra de estudar amanhã às 8h.", capability:"agenda", permission:"owner", max:2000 },
  tarefas: { description:"Consultar ou gerenciar lembretes", example:"Mostra minhas tarefas.", capability:"agenda", permission:"owner", max:2000 },
  cancelar: { description:"Cancelar operação ativa", example:"Cancela isso aí.", capability:"local", permission:"sender", max:0 },
} as const;
export type Tool = keyof typeof tools;
export type NaturalIntent = { name: Tool | "atlas" | "edicao"; input: string; reason: string; search?: SearchIntent };
export type NaturalContext = { group: boolean; self: boolean; media?: "image" | "audio" | "document"; imageRecent?: boolean; active?: boolean };
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();

export function directAddress(text: string, botName: string) {
  const value = text.trim();
  const prefix = /^@?([^\s,:!?]+)[\s,:!?]+([\s\S]*)$/u.exec(value);
  return prefix && [fold(botName), "atlas"].includes(fold(prefix[1])) ? prefix[2].trim() : undefined;
}

export function naturalIntent(raw: string, context: NaturalContext): NaturalIntent {
  const text = raw.trim();
  const key = fold(text);
  const result = (name: NaturalIntent["name"], input = text, reason = "pedido direto"): NaturalIntent => ({name,input,reason});
  if (/^(?:!cancelar|(?:cancela|cancele|para|pare)(?:\s+(?:isso(?: ai)?|essa operacao|essa tarefa|a pesquisa|a imagem|a analise|tudo))?)[.!?]*$/u.test(key) &&
      (key.startsWith("!") || context.active || /isso|operacao|pesquisa|imagem|analise/u.test(key))) return result("cancelar");
  if (context.imageRecent && /^(?:agora\s+)?(?:deixa|deixe|pinta|pinte|troca|troque|muda|mude|edita|edite|altera|altere|refaz|refaca)\b/u.test(key)) return result("edicao");
  if (/^(?:me lembra|me lembre|lembre-me|crie um lembrete|agenda um lembrete)\b/u.test(key)) return result("lembrete");
  if (/^(?:liste|lista|mostre|mostra|quais (?:sao|os)|cancela|cancele|apaga|remova)\b.*\b(?:tarefas|lembretes?|lembrete)\b/u.test(key)) return result("tarefas");
  if (/^(?:o que|oq|voce|tu|me diga|busque|procure)\b.*\b(?:lembra|memoria|meu historico)\b/u.test(key)) return result("memoria");
  const image = imageIntent(text);
  if (image !== undefined) return result("img",image,"pedido de geração de imagem");
  if (/^(?:faz|faca|cria|crie|transforma|transforme|gera|gere)\b.*\bfigurinha\b/u.test(key)) return result("figurinha", "", "conversão de imagem");
  if (context.group && /^(?:resume|resuma|resumo|me resume)\b.*\b(?:grupo|conversa|mensagens|aconteceu)\b/u.test(key)) return result("resumo","");
  const url = /https?:\/\/[^\s<>]+/iu.exec(text)?.[0];
  if (url && /^(?:le|leia|abre|abra|analisa|analise|resume|resuma)\b/u.test(key)) return result("site",url.replace(/[.,!?]+$/u,""));
  const timely = searchIntent(text);
  if(timely && ["sports","fresh","followup","comparison"].includes(timely.mode))
    return {...result("pesquisa",timely.query,"consulta com verificação externa"),search:timely};
  const price =/(?:quanto (?:custa|ta|esta|sai)|preco (?:d[eoae]?)|valor (?:d[eoae]?))\s+(?:um[a]?\s+|o\s+|a\s+)?(.+)/u.exec(key);
  if (price && /^(?:pesquisa|pesquise|procura|ve|veja|quanto|me diz|qual|preco|valor)\b/u.test(key)) {
    const original = text.split(/\s+/u);
    return result("preco",original.slice(-price[1].split(/\s+/u).length).join(" ").replace(/[?!.,]+$/u,""),"pedido de preço");
  }
  if (context.media) {
    if (/^(?:resume|resuma|resumir|me resume)\b/u.test(key)) return result("resumir",text,"pedido ligado à mídia");
    if (context.media === "audio" && /\b(?:falou|disse|transcrev\w*|transcri\w*|audio|voz)\b/u.test(key)) return result("transcrever",text,"pedido ligado ao áudio");
    if (context.media === "document" && /\b(?:pdf|documento|arquivo|explica|explique|resume|leia|le)\b/u.test(key)) return result("documento",text,"pedido ligado ao documento");
    if (context.media === "image") {
      if (/\b(?:meme|piada|graca)\b/u.test(key)) return result("meme",text,"pedido ligado à imagem");
      if (/\b(?:resolve|resolva|resolucao|questao|calcula|calcule|outro jeito|outra forma)\b/u.test(key)) return result("resolver",text,"pedido ligado à imagem");
      if (/\b(?:escrito|extrai|extraia|legivel|ocr|leia|le o texto)\b/u.test(key)) return result("ler",text,"pedido ligado à imagem");
      if (/\b(?:foto|imagem|print|descreve|descreva|o que tem|oq tem)\b/u.test(key)) return result("vision",text,"pedido ligado à imagem");
    }
  }
  const query = searchIntent(text);
  if (query) return { ...result(query.mode === "price" ? "preco" : query.mode === "site" ? "site" : query.mode === "news" ? "noticias" : "pesquisa",query.query,"intenção de pesquisa"), search:query };
  return result("atlas",text,"conversação");
}

export function naturalHelp(policy: ConversationPolicy, self: boolean, group: boolean, imageReady: boolean, advanced: boolean) {
  const enabled = (tool: Tool) => {
    const p = tools[tool].permission;
    if (p === "owner") return self;
    if (p === "sender") return true;
    if (tool === "resumo") return group && policy.summaries !== false && policy.history !== false && policy.context !== false;
    if (tool === "resumir") return [policy.vision ?? self, policy.documents ?? self, policy.voice ?? self].some(Boolean);
    if (tool === "img") return imageReady && policy.images !== false;
    if (p === "vision" || p === "documents") return policy[p] ?? self;
    if (p === "voice") return (policy.voice ?? self) && policy.mediaCloud === true;
    return policy[p] !== false;
  };
  const available = (Object.keys(tools) as Tool[]).filter(enabled);
  const header = "*Atlas* · comandos principais\n!atlas — converse comigo\n!help — veja o que posso fazer\n!ping — confira se estou online\n!cancelar — pare sua operação ativa";
  if (advanced) return header + "\n\n*Pedidos e atalhos disponíveis*\n" + available.map(key => {
    const alias = key === "lembrete" ? "/remind" : key === "tarefas" ? "/reminders" : key === "memoria" ? "/ask" : "!" + key;
    return "• " + alias + " — " + tools[key].description + "\n  “" + tools[key].example + "”";
  }).join("\n") + (policy.stickers === false ? "" : "\n• !fig e !som — crie figurinhas; !foto, !video e !gif — converta; !renomear e !extrair-audio — personalize ou extraia o som; !cancelar-figurinha — cancele.");
  const examples = (["img","preco","resolver","documento","lembrete","resumo","figurinha"] as Tool[]).filter(enabled).slice(0,4);
  return header + (examples.length ? "\n\n*Pode pedir assim*\n" + examples.map(key => "• " + tools[key].example).join("\n") : "") +
    "\n\nDigite !help avançado para ver os atalhos.";
}

export function semanticChoice(value: string, media: NaturalContext["media"]): Tool | undefined {
  try {
    const name = JSON.parse(value.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/giu,"")).intent;
    if (media === "image" && ["vision","ler","resolver","meme"].includes(name)) return name;
    if (media === "audio" && ["transcrever","resumir"].includes(name)) return name;
    if (media === "document" && ["documento","resumir"].includes(name)) return name;
  } catch {}
}
