import { dateInLink, dayLabel, localDay, localTime, productOffer, publishedDay, retailer, searchPeriod, shoppingPrice } from "./search-evidence";
import { brazilTable, broadcasterTable, footballConfigured, geSports, officialSports } from "./search-sports";
import { apiUsage, trackedRequest } from "./ai-policy";
import { fetchPublicPage, publicIPv4, publicUrl } from "./search-public-page";

type Mode = "web" | "news" | "price" | "site" | "academic" | "fresh" | "sports" | "followup" | "comparison";
export type SearchIntent = { mode: Mode; query: string; period?: ReturnType<typeof searchPeriod> };
type Source = { title: string; url: string; snippet?: string; published?: string; provider?:string };
type Provider = { name: string; modes: Mode[]; search: (intent: SearchIntent) => Promise<Source[]> };
const allModes: Mode[] = ["web", "news", "price", "academic", "fresh", "sports", "comparison"];
const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function searchIntent(text: string): SearchIntent | undefined {
  const query = text.trim().replace(/^atlas(?:[,:]\s*|\s+)(?=\S)/iu, "");
  const explicit = /^!(pesquisa|search|noticias|notícias|preco|preço|site)(?:\s+([\s\S]*))?$/iu.exec(query);
  const clean = explicit ? (explicit[2] ?? "").trim() : query;
  const lower = normalize(clean);
  const command = normalize(explicit?.[1] ?? "");
  if (!explicit && /\b(?:no meu historico|no historico|na minha memoria|meus lembretes|minhas tarefas)\b/.test(lower)) return;
  if (command === "site") return { mode: "site", query: clean };
  if (command === "noticias") return { mode: "news", query: clean };
  if (command === "preco") return { mode: "price", query: clean };
  if (/\b(?:atualiza|atualize|novidades)\b.*\b(?:aquela noticia|essa noticia|aquela materia)\b/u.test(lower)) return {mode:"followup",query:clean};
  const sport=/\b(?:brasileirao|campeonato brasileiro|serie [abcd]|placar(?:es)?|futebol|libertadores|champions|copa do brasil|rodada|nba)\b/u.test(lower) ||
    /\b(?:jogos?|partidas?|quando joga|vai jogar)\b.*\b(?:vasco|vitoria|flamengo|bahia|palmeiras|corinthians|botafogo|cruzeiro)\b/u.test(lower) ||
    /\b(?:proximos? jogos?|proximas? partidas?|jogos? de hoje|partidas? de hoje|resultados esportivos|tabela do campeonato)\b/u.test(lower);
  if(sport && (explicit || /\?|^(?:pesquis|quando|onde|quanto|qual|como|me|mostr|lista|tabela|placar|resultados?|jogos?|noticias)/u.test(lower) ||
    /\b(?:hoje|ontem|amanha|agora|atual|ao vivo|classificacao|tabela|horario|assistir|ultima rodada|ultimos jogos)\b/u.test(lower))) return {mode:"sports",query:clean};
  if (/^(?:compare|comparacao|diferen[cç]a entre)\b/u.test(lower) && /\b(?:preco|precos|modelos?|produto|custa|comprar|atual|hoje)\b/u.test(lower)) return {mode:"comparison",query:clean};
  if (!explicit && /^(?:leia|consulte|abra|analise|resuma|veja)\b/i.test(lower)) {
    const url = clean.match(/https?:\/\/[^\s<>]+/iu)?.[0];
    if (url) return { mode: "site", query: url.replace(/[.,;!?]+$/u, "") };
  }
  if (/^(?:quais (?:sao |foram )?(?:as )?)?(?:noticias|manchetes)\b|\b(?:ultimas noticias|noticias recentes|acontecimentos recentes|noticias de hoje|noticias de ontem|noticias sobre)\b/.test(lower)) return { mode: "news", query: clean };
  if (/\b(?:quanto custa|preco atual|menor preco|preco d[eoas]|precos d[eoas]|onde comprar|cotacao atual)\b/.test(lower)) return { mode: "price", query: clean };
  if (/\b(?:pesquisa academica|artigos cientificos|artigo cientifico|papers sobre|doi)\b/.test(lower)) {
    const topic = clean.replace(/^.*?\b(?:pesquisa acadêmica|artigos científicos|artigo científico|papers)\s+(?:sobre|de)\s+/iu, "");
    return { mode: "academic", query: topic };
  }
  if (/\b(?:previsao do tempo|vai chover|placar|resultado do jogo|resultado da partida|resultado do futebol|ultimas atualizacoes|agora|atualmente|hoje|ontem|amanha|ultim[oa] versao|atualizad[oa]|edital|inscricoes abertas)\b/.test(lower) &&
      /\b(?:previsao|chover|jogo|futebol|placar|partida|ultimas|noticia|tempo|clima|versao|documentacao|empresa|concurso|vestibular|edital|inscricao|inscricoes|produto|lancamento|preco|cotacao|acao|acoes|resultado|presidente|governo|politica|eleicao|inflacao|selic|dolar|economia|evento|servico|disponivel|aberto|funcionando)\b/.test(lower)) {
    return { mode: "fresh", query: clean };
  }
  if (/\b(?:previsao do tempo|vai chover|quem e o presidente|taxa selic|cotacao do dolar|ultimos lancamentos|servico fora do ar|resultado das eleicoes|quem ganhou a eleicao|quem venceu a eleicao|preco do bitcoin|valor do bitcoin|cotacao do euro|quanto (?:ta|esta) (?:o )?(?:bitcoin|dolar|euro)|horario de funcionamento)\b/u.test(lower))
    return {mode:"fresh",query:clean};
  if (explicit || /^(?:pesquise|pesquisa|procure|busque|busca|pesquisar|encontre)\b|^compare\b.*\b(?:produto|produtos|modelos|precos|celulares)\b|\bdocumentacao (?:oficial|d[eoas])\b/.test(lower)) {
    return { mode: "web", query: clean };
  }
}

function plain(text: unknown, limit: number): string {
  return typeof text === "string" ? text.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|amp|quot|#39|lt|gt);/g,
      (item) => ({ "&nbsp;":" ", "&amp;":"&", "&quot;":"\"", "&#39;":"'", "&lt;":"<", "&gt;":">" }[item] ?? " "))
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, limit) : "";
}

function source(title: unknown, url: unknown, snippet?: unknown, published?: unknown): Source | undefined {
  if (typeof url !== "string" || url.length > 450) return;
  try {
    const link = publicUrl(url);
    if (/^\d+\.\d+\.\d+\.\d+$/u.test(link.hostname) && !publicIPv4(link.hostname)) return;
    for (const key of [...link.searchParams.keys()]) if (/^(?:utm_|fbclid|gclid)/iu.test(key)) link.searchParams.delete(key);
    return { title: plain(title, 150) || link.hostname, url: link.href, snippet: plain(snippet, 470), published:publishedDay(published) };
  } catch { return; }
}

class SearchHttpError extends Error {
  constructor(readonly status: number, readonly retryMs: number) { super("HTTP " + status); }
}
async function json(url: URL | string, init?: RequestInit): Promise<any> {
  const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(8_000) });
  if (!response.ok) {
    const wait = response.headers.get("retry-after");
    const retry = wait ? (/^\d+$/.test(wait) ? Number(wait) * 1000 : Date.parse(wait) - Date.now()) : 0;
    throw new SearchHttpError(response.status, Math.max(0, retry || 0));
  }
  // Cap response bodies from configured services as well as from public endpoints.
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Resposta vazia.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > 512 * 1024) throw new Error("Resposta de busca muito grande.");
      chunks.push(item.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    void reader.cancel().catch(() => {});
  }
}
function rows<T>(value: unknown, map: (row: T) => Source | undefined): Source[] {
  return Array.isArray(value) ? value.slice(0, 12).flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const mapped = map(row);
    return mapped ? [mapped] : [];
  }) : [];
}

function providers(): Provider[] {
  const out: Provider[] = [];
  const local = process.env.ATLAS_SEARXNG_URL;
  if (local) {
    try {
      const base = new URL(local);
      if (["http:", "https:"].includes(base.protocol) && base.hostname === "127.0.0.1" &&
          !base.username && !base.password && !base.search && !base.hash) {
        out.push({ name:"SearXNG", modes: allModes, search: async ({ query, mode }) => {
          const url = new URL("search", base.href.endsWith("/") ? base.href : base.href + "/");
          url.search = new URLSearchParams({ q: query, format: "json", language: "pt-BR",
            ...(mode === "news" ? { categories: "news" } : mode === "academic" ? { categories: "science" } : {}) }).toString();
          const result = await json(url);
          if (typeof result.usage?.credits==="number") tavilyCredits=result.usage.credits;
    return rows<{title: string; url: string; content?: string; published_date?:string}>(result.results, r => source(r.title,r.url,r.content,r.published_date));
        }});
      }
    } catch { /* Invalid local configuration is ineligible. */ }
  }
  const tavily = process.env.TAVILY_API_KEY;
  if (tavily && process.env.ATLAS_TAVILY_FREE === "true") out.push({ name:"Tavily", modes: allModes, search: async ({ query, mode, period }) => {
    const result = await json("https://api.tavily.com/search", {
      method:"POST", headers: { Authorization: "Bearer " + tavily, "Content-Type":"application/json" },
      body: JSON.stringify({ query, topic: mode === "news" ? "news" : "general",
        ...(period ? {start_date:period.from,end_date:period.to} : mode==="news" ? {time_range:"week"} : {}),
        include_published_date:true,include_usage:true,search_depth:"basic",auto_parameters:false,
        max_results: 5, include_answer:false, include_raw_content:false })
    });
    if (typeof result.usage?.credits==="number") tavilyCredits=result.usage.credits;
    return rows<{title: string; url: string; content?: string; published_date?:string}>(result.results, r => source(r.title,r.url,r.content,r.published_date));
  }});
  out.push(
    { name:"GDELT", modes:["news"], search: async ({ query }) => {
      const subject = query.replace(/^(?:notícias|noticias|manchetes)\s+(?:sobre\s+)?/iu, "").trim();
      const url = new URL("https://api.gdeltproject.org/api/v2/doc/doc");
      url.search = new URLSearchParams({ query: subject + " sourcelang:portuguese", mode:"artlist",
        format:"json", timespan:"7d", sort:"datedesc", maxrecords:"10" }).toString();
      const result = await json(url);
      return rows<{title:string; url:string; seendate?:string}>(result.articles, r => source(r.title,r.url,
        /^\d{8}T\d{6}Z$/.test(r.seendate ?? "") ? "Indexada em " + r.seendate!.slice(6,8) + "/" +
          r.seendate!.slice(4,6) + "/" + r.seendate!.slice(0,4) : undefined));
    }},
    { name:"Crossref", modes:["academic"], search: async ({ query }) => {
      const url = new URL("https://api.crossref.org/works");
      url.search = new URLSearchParams({ query, rows:"5", select:"title,URL,published,container-title,author,DOI,publisher" }).toString();
      const result = await json(url);
      return rows<{title?: string[]; URL: string; DOI?:string; author?:{given?:string;family?:string;affiliation?:{name:string}[]}[]; publisher?:string; published?:{"date-parts"?:number[][]}; "container-title"?: string[]}>(result.message?.items,r=>{
        const authors=r.author?.slice(0,3).map(author=>[author.given,author.family].filter(Boolean).join(" ")).filter(Boolean).join("; ");
        const org=r.author?.flatMap(author=>author.affiliation??[]).find(item=>item.name)?.name;
        const date=r.published?.["date-parts"]?.[0];
        const published=date?.length===3?date.map((part,i)=>String(part).padStart(i?2:4,"0")).join("-"):undefined;
        return source(r.title?.[0],r.URL,[authors && "Autores: "+authors,org && "Instituição: "+org,
          r["container-title"]?.[0]??r.publisher,date?.[0],r.DOI && "DOI: "+r.DOI].filter(Boolean).join(" · "),published);
      });
    }},
    { name:"Wikipédia", modes:["web"], search: async ({ query }) => {
      const url = new URL("https://pt.wikipedia.org/w/api.php");
      url.search = new URLSearchParams({ action:"query", list:"search", srsearch:query, srlimit:"5", format:"json" }).toString();
      const result = await json(url, { headers: { "User-Agent": "AtlasSearch/1.0 (personal assistant)" } });
      return rows<{title:string; pageid:number; snippet:string}>(result.query?.search,
        r => Number.isInteger(r.pageid) ? source(r.title,"https://pt.wikipedia.org/?curid=" + r.pageid,r.snippet) : undefined);
    }}
  );
  return out;
}

const unavailable = new Map<string, number>();
export function searchHealth() {
  return providers().map(({name})=>({id:"Busca: "+name, enabled:true, until:unavailable.get(name),
    limits: name === "Tavily" ? "Plano gratuito informado pelo operador; limite local de 25 buscas em 24 horas." :
      "Limite local de 25 buscas em 24 horas."}));
}
const queryPrivate = /(?:\b(?:senha|password|api.key|token)\s*[:=]\s*\S+|\b(?:imj_sk_|tvly-|ghp_|sk-[a-z0-9])[a-z0-9_-]{8,}|\b\d{3}\.\d{3}\.\d{3}-\d{2}\b)/i;

export type SearchSummary = (question: string, evidence: string) => Promise<string>;

type SearchReport={at:number;mode:Mode;retrieved:number;used:number;fallback:boolean;elapsedMs:number;temporal?:string;excluded:Record<string,number>;providers:string[];cached:boolean;success:boolean};
const reports:SearchReport[]=[];
const failures:{at:number;provider:string;reason:string}[]=[];
let tavilyCredits:number|undefined;
export function searchDiagnostics() {
  return {tavily:{configured:!!process.env.TAVILY_API_KEY,enabled:process.env.ATLAS_TAVILY_FREE==="true"&&!!process.env.TAVILY_API_KEY,
    lastRequestCredits:tavilyCredits,usage:apiUsage()["Busca: Tavily"],cooldownUntil:unavailable.get("Tavily")},
    footballData:footballConfigured(),reports,failures,lastSuccess};
}
let lastSuccess:number|undefined;
const expire=new Map<string,{until:number;result:string}>();
const inFlight=new Map<string,Promise<string>>();
const titles:Record<Mode,string>={sports:"Esportes",news:"Notícias",price:"Preços",academic:"Referências acadêmicas",
  fresh:"Informação atual",web:"Pesquisa na web",site:"Página pública",followup:"Atualização",comparison:"Comparação"};
const addFailure=(name:string,error:unknown)=>{
  const status=error instanceof SearchHttpError ? error.status : undefined;
  const reason=status ? ([429,432,433,434].includes(status) ? "Limite ou cota · HTTP "+status : "HTTP "+status) :
    (error instanceof Error && /limite|quota|cota/i.test(error.message) ? "Limite local" : "Falha de conexão ou resposta inválida");
  failures.unshift({at:Date.now(),provider:name,reason}); failures.length=Math.min(failures.length,12);
  unavailable.set(name,Date.now()+(status===432 ? 3_600_000 : Math.max(60_000,error instanceof SearchHttpError ? error.retryMs : 0)));
};

export async function runSearch(intent: SearchIntent, update: (status: string) => void, allowed = () => true, _summarize?: SearchSummary): Promise<string> {
  if (!intent.query || intent.query.length > 400) return "Informe uma consulta de até 400 caracteres. Exemplo: !pesquisa documentação oficial do Bun";
  if (queryPrivate.test(intent.query)) return "Retire senhas, chaves e dados pessoais da consulta antes de pesquisar.";
  if (!allowed()) return "";
  if (intent.mode==="followup") return "Qual notícia você quer acompanhar? Pode me mandar o assunto ou o link.";
  if (intent.mode === "site") {
    try {
      update("Lendo página pública");
      const { body, url } = await trackedRequest("Busca: sites", () => fetchPublicPage(intent.query), { perMinute: 8, perDay: 100 });
      const title = plain(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1], 150) || url.hostname;
      const section = /<main\b[^>]*>([\s\S]*)/i.exec(body)?.[1] ?? body.replace(/<head\b[\s\S]*?<\/head>/i, "");
      const text = plain(section, 2100);
      return text ? "*Página pública · " + title + "*\n\n_Trecho da página_\n" + text + "\n\nFonte: " + url.href : "O site respondeu, mas não encontrei texto acessível na página.";
    } catch (error) {
      addFailure("Leitura de página",error);
      return "Não consegui ler essa página. Use um URL público de texto, sem autenticação nem tokens.";
    }
  }
  const now=new Date();
  const period=searchPeriod(intent.query,now) ?? (intent.mode==="news" ? searchPeriod("últimas notícias",now) : undefined);
  const key=JSON.stringify([intent.mode,normalize(intent.query).replace(/\s+/gu," "),period?.from,period?.to]);
  const saved=expire.get(key);
  const current=inFlight.get(key);
  if ((saved && saved.until>Date.now()) || current) {
    const result=saved && saved.until>Date.now() ? saved.result : await current!;
    reports.unshift({at:Date.now(),mode:intent.mode,retrieved:0,used:0,fallback:false,elapsedMs:0,excluded:{},providers:[],cached:true,success:false});
    reports.length=Math.min(reports.length,15);
    return allowed()?result:"";
  }
  if(inFlight.size>=8) return "Há muitas pesquisas em andamento. Tente novamente em instantes.";
  const pending=collectEvidence(intent,period,now,update);
  inFlight.set(key,pending);
  try {const result=await pending;return allowed()?result:"";}
  finally {inFlight.delete(key);}
  async function collectEvidence(queryIntent:SearchIntent,period:ReturnType<typeof searchPeriod>,now:Date,notify:(status:string)=>void) {
    const start=performance.now();
    const report:SearchReport={at:Date.now(),mode:queryIntent.mode,retrieved:0,used:0,fallback:false,elapsedMs:0,
      temporal:period ? dayLabel(period.from)+(period.from===period.to?"":" a "+dayLabel(period.to)) : undefined,
      excluded:{},providers:[],cached:false,success:false};
    const exclude=(why:string)=>{report.excluded[why]=(report.excluded[why]??0)+1;};
    const heading="*"+titles[queryIntent.mode]+"*\nConsultado em "+localTime(now)+(report.temporal?" · "+report.temporal:"");
    const complete=(result:string,used:number)=>{
      report.used=used;report.success=used>0;report.elapsedMs=Math.round(performance.now()-start);
      reports.unshift(report);reports.length=Math.min(reports.length,15);
      if(used) {
        lastSuccess=report.at;
        expire.delete(key);
        expire.set(key,{result,until:Date.now()+(queryIntent.mode==="sports"||queryIntent.mode==="fresh"?40_000:180_000)});
        while(expire.size>100) expire.delete(expire.keys().next().value!);
      }
      return result;
    };
    if(queryIntent.mode==="sports" && footballConfigured() && (unavailable.get("football-data.org")??0)<Date.now()) {
      try {
        notify("Consultando dados de partidas");
        const verified=await officialSports(queryIntent.query,period,(url,init)=>trackedRequest("Busca: football-data.org",()=>json(url,init),{perMinute:5,perDay:30}),now);
        if(verified) {
          report.providers.push("football-data.org"); report.retrieved++;
          const link=/\b(?:tabela|classifica[cç][aã]o|posi[cç][aã]o)\b/iu.test(queryIntent.query)?"standings":"matches";
          return complete(heading+"\n\n"+verified+"\n\n[1] football-data.org\nhttps://api.football-data.org/v4/competitions/BSA/"+link,1);
        }
      } catch(error){addFailure("football-data.org",error);report.fallback=true;}
    }
    if(queryIntent.mode==="sports" && (unavailable.get("ge")??0)<Date.now()) {
      try {
        notify("Consultando tabela e partidas no ge");
        const verified=await trackedRequest("Busca: ge",()=>geSports(queryIntent.query,period,now),{perMinute:8,perDay:60});
        if(verified) {
          report.providers.push("ge");report.retrieved+=verified.links.length;
          return complete(heading+"\n\n"+verified.text+"\n\n*Fontes*\n"+verified.links.map((link,index)=>"["+(index+1)+"] "+link).join("\n"),verified.links.length);
        }
        report.fallback=true;
      } catch(error){addFailure("ge",error);report.fallback=true;}
    }
    const applicable=providers().filter(provider=>provider.modes.includes(queryIntent.mode));
    if(queryIntent.mode==="academic") applicable.sort((a,b)=>Number(b.name==="Crossref")-Number(a.name==="Crossref"));
    const unique:Source[]=[];
    const urls=new Set<string>(), headlines=new Set<string>();
    const live=queryIntent.mode==="sports" && /\b(?:agora|ao vivo|neste momento|quanto esta|quanto ta)\b/u.test(normalize(queryIntent.query));
    const base=queryIntent.query.replace(/^(?:pesquise|pesquisa|pesquisar|procure|busque)\s+(?:sobre\s+)?/iu,"").trim()||queryIntent.query;
    const requestQuery=(attempt:number)=>{
      const hints=queryIntent.mode==="sports" ? (attempt>0 ? " campeonato futebol tabela calendário esportivo" : " futebol") :
        queryIntent.mode==="price" ? (attempt>0 ? " preço console em estoque varejo brasileiro" : " comprar loja oferta em reais Brasil") : queryIntent.mode==="news" ? " manchetes Brasil" : "";
      const periodHint=period ? (period.from===period.to?dayLabel(period.from):dayLabel(period.from)+" a "+dayLabel(period.to)) : "";
      return [base,hints,periodHint].filter(Boolean).join(" ").slice(0,400);
    };
    let calls=0;
    const attempts=applicable.length===1 && ["sports","fresh","price"].includes(queryIntent.mode) ? [...applicable,...applicable] : applicable;
    for(const provider of attempts) {
      if(calls>=3 || (unavailable.get(provider.name)??0)>Date.now()) {
        if((unavailable.get(provider.name)??0)>Date.now()) report.fallback=true;
        continue;
      }
      notify("Consultando "+provider.name);
      try {
        const found=await trackedRequest("Busca: "+provider.name,()=>provider.search({...queryIntent,query:requestQuery(calls),
          period:period?.kind==="future" || queryIntent.mode==="price" || queryIntent.mode==="academic" ? undefined : period}),{perMinute:8,perDay:25});
        calls++;
        if(report.providers.length && !report.providers.includes(provider.name)) report.fallback=true;
        if(!report.providers.includes(provider.name)) report.providers.push(provider.name);
        report.retrieved+=found.length;
        for(const row of found) {
          const host=new URL(row.url).hostname;
          if(queryIntent.mode==="sports" && (!/\b(?:futebol|brasileirao|jogos?|partidas?|rodada|campeonato|classificacao|ao vivo|vasco x|vitoria x|esporte)\b/u.test(normalize(row.title+" "+(row.snippet??""))) || host==="tavily.com")) {
            exclude("fora do assunto esportivo");continue;
          }
          const pathDay=dateInLink(row.url);
          const when=row.published??pathDay;
          if(when && period && period.kind!=="future" && (when<period.from || when>period.to) &&
            ["sports","news","fresh"].includes(queryIntent.mode)) {exclude("fora do período");continue;}
          if(queryIntent.mode==="sports" && period?.kind==="future" && when && when<period.from) {exclude("referência anterior ao período solicitado");continue;}
          if(queryIntent.mode==="fresh" && period?.kind==="day" && !when) {exclude("sem data verificável");continue;}
          if(queryIntent.mode==="news" && period && period.kind!=="future" && !when){exclude("publicação sem data verificável");continue;}
          if(queryIntent.mode==="sports" && (/(?:youtube\.com|youtu\.be|tiktok\.com|facebook\.com)$/u.test(host) ||
              /\b(?:ao vivo|tempo real)\b/u.test(normalize(row.title)) && !when)) {exclude("placar sem data verificável");continue;}
          if(queryIntent.mode==="price") {
            if(when && Date.parse(when)<now.getTime()-90*86_400_000) {exclude("preço histórico");continue;}
            const model=normalize(base).match(/\b(?:ps\s?[45]|xbox\s+series\s+[sx]|iphone\s*\d+|\w+\d{2,}\w*)\b/u)?.[0];
            if(model && !normalize(row.title+" "+(row.snippet??"")).replace(/\s+/g,"").includes(model.replace(/\s+/g,""))) {exclude("modelo diferente");continue;}
          }
          const title=normalize(row.title).replace(/[^\p{L}\p{N}]+/gu," ").trim();
          if(urls.has(row.url) || headlines.has(title)) {exclude("duplicada");continue;}
          urls.add(row.url);headlines.add(title);unique.push({...row,provider:provider.name});
        }
        if(unique.length>=4 && (queryIntent.mode!=="sports" || new Set(unique.map(row=>new URL(row.url).hostname)).size>1)) break;
        if(queryIntent.mode==="academic" && unique.length>=3) break;
        if(queryIntent.mode==="web" && unique.length>=3) break;
      } catch(error) {calls++;report.fallback=true;addFailure(provider.name,error);}
    }
    notify("Conferindo datas e fontes");
    const selected=unique.slice(0,4);
    if(queryIntent.mode==="sports") {
      const links=selected.map((row,i)=>"["+(i+1)+"] "+row.title.replace(/\b\d+\s*[-x×–:]\s*\d+\b/giu,"[placar no site]")+"\n"+row.url);
      if(/\b(?:brasileirao|serie a|vasco|vitoria)\b/u.test(normalize(queryIntent.query))) {
        links.push("CBF · calendário e classificação\n"+brazilTable);
        if(!selected.some(row=>row.url===broadcasterTable)) links.push("ge · tabela e jogos\n"+broadcasterTable);
      }
      return complete(heading+"\n\n"+(live?"Não consegui confirmar um placar ao vivo para a partida solicitada.":
        /\b(?:tabela|classificacao|posicao)\b/u.test(normalize(queryIntent.query)) ? "Não consegui extrair uma classificação oficial atualizada.":"Não consegui confirmar data, partida e situação em um registro estruturado.")
        +(links.length?"\n\n*Páginas para conferência*\n"+links.join("\n\n"):""),0);
    }
    if(!selected.length) {
      const reason=queryIntent.mode==="news"?"Não consegui confirmar notícias no período pedido.":"Não encontrei fontes utilizáveis para confirmar essa informação.";
      return complete(heading+"\n\n"+reason,0);
    }
    if(queryIntent.mode==="price") {
      const model=normalize(base).match(/\b(?:ps\s?[45]|xbox\s+series\s+[sx]|iphone\s*\d+|\w+\d{2,}\w*)\b/u)?.[0];
      if(model) {
        const shops=unique.filter(row=>retailer(new URL(row.url).hostname)).slice(0,2);
        const offers=(await Promise.all(shops.map(async row=>{
          try {
            const page=await trackedRequest("Busca: ofertas",()=>fetchPublicPage(row.url),{perMinute:6,perDay:25});
            if(!retailer(page.url.hostname)) return;
            const offer=productOffer(page.body,model,localDay(now));
            if(offer) return {offer,link:page.url.href};
            exclude("página sem oferta verificável");
          } catch {exclude("oferta inacessível");}
        }))).filter(item=>item!==undefined);
        if(offers.length) {
          const lines=offers.map(({offer,link},i)=>[
            "["+(i+1)+"] *"+offer.name+"*",offer.model && "Modelo ou código da loja: "+offer.model,
            offer.price+" · "+(offer.seller||new URL(link).hostname)+" · "+offer.availability,
            "Forma de pagamento: confira na loja.",link
          ].filter(Boolean).join("\n"));
          return complete(heading+"\n\n*Ofertas declaradas pelas lojas*\n\n"+lines.join("\n\n"),offers.length);
        }
      }
    }
    const blocks=selected.map((row,i)=>{
      const host=new URL(row.url).hostname.replace(/^www\./u,"");
      const cleaned=row.snippet?.replace(/https?:\/\/\S+/giu,"").replace(/#{2,}|\*\*|_{2,}|\|/gu," ").replace(/\s+/gu," ").trim();
      const excerpt=queryIntent.mode==="price" && !shoppingPrice(cleaned??"").length ? undefined : cleaned;
      const lines=["["+(i+1)+"] *"+row.title+"*", "Fonte: "+host+" · via "+(row.provider??"busca")];
      if(row.published) lines.push((queryIntent.mode==="academic"?"Registro publicado em ":"Publicação informada pela fonte: ")+dayLabel(row.published));
      else if(queryIntent.mode==="news" && dateInLink(row.url)) lines.push("Data no endereço: "+dayLabel(dateInLink(row.url)!));
      if(queryIntent.mode==="news") lines.push("Data do acontecimento: confira na matéria.");
      if(queryIntent.mode==="price") {
        const values=shoppingPrice(row.title+" "+(excerpt??""));
        lines.push((values.length===1?"Preço citado no resultado: "+values[0]:"Confira o preço e as condições na página.")+" · "+host);
        lines.push("Disponibilidade e condições de pagamento sem confirmação.");
      }
      if(excerpt) lines.push(queryIntent.mode==="academic" ? excerpt : "_Trecho da fonte_ · "+excerpt);
      lines.push(row.url);
      return lines.join("\n");
    });
    const prices=queryIntent.mode==="price" ? new Set(selected.flatMap(row=>shoppingPrice(row.title+" "+(row.snippet??"")))) : undefined;
    const note=prices && prices.size>1 ? "\n\nOs valores publicados variam entre os resultados. Confira edição, vendedor, frete e forma de pagamento nos links." :
      queryIntent.mode==="comparison" ? "\n\nCompare os itens por modelo, condições e data de publicação nas fontes.": "";
    return complete(heading+"\n\n"+blocks.join("\n\n")+note,selected.length);
  }
}
