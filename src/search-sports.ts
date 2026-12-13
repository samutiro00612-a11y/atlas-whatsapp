import { bahia, dayLabel, localDay, pt, searchPeriod } from "./search-evidence";

const statuses:Record<string,string>={SCHEDULED:"Agendado",TIMED:"Agendado",IN_PLAY:"Em andamento",PAUSED:"Intervalo",FINISHED:"Encerrado",POSTPONED:"Adiado",SUSPENDED:"Suspenso",CANCELLED:"Cancelado",AWARDED:"Resultado atribuído"};
const club=(name:unknown)=>typeof name==="string" ? name.replace(/[\r\n\t]/gu," ").trim().slice(0,90) : "";
export const footballConfigured=()=>!!process.env.FOOTBALL_DATA_API_KEY && process.env.ATLAS_FOOTBALL_DATA_FREE==="true";
export const brazilTable="https://www.cbf.com.br/futebol-brasileiro/tabelas/campeonato-brasileiro/serie-a";
export const broadcasterTable="https://ge.globo.com/futebol/brasileirao-serie-a/";
const matchTime=new Intl.DateTimeFormat("pt-BR",{timeZone:bahia,dateStyle:"short",timeStyle:"short"});

export async function officialSports(query:string,period:ReturnType<typeof searchPeriod>,request:(url:URL,init:RequestInit)=>Promise<any>,now=new Date()) {
  if(!footballConfigured()) return;
  const normalized=pt(query);
  const namedCup=/\b(?:copa do brasil|libertadores|sul-americana|sulamericana|serie [bcd]|paulista|baiano|carioca|champions)\b/u.test(normalized);
  if(namedCup || !/\b(?:brasileirao|campeonato brasileiro|serie a|vasco|vitoria)\b/u.test(normalized)) return;
  const standings=/\b(?:tabela|classificacao|posicao)\b/u.test(normalized);
  const live=/\b(?:agora|ao vivo|neste momento|quanto esta|quanto ta)\b/u.test(normalized);
  const url=new URL("https://api.football-data.org/v4/competitions/BSA/"+(standings?"standings":"matches"));
  if(!standings) {
    url.searchParams.set("dateFrom",period?.from ?? localDay(now));
    url.searchParams.set("dateTo",period?.to ?? localDay(now));
  }
  const body=await request(url,{headers:{"X-Auth-Token":process.env.FOOTBALL_DATA_API_KEY!}});
  if(standings) {
    const table=body.standings?.find((record:any)=>record.type==="TOTAL")?.table;
    if(!Array.isArray(table) || !table.length) return;
    const lines=table.slice(0,20).flatMap((row:any)=>{
      const name=club(row?.team?.shortName??row?.team?.name);
      return name && Number.isInteger(row.position) && Number.isInteger(row.points) && Number.isInteger(row.playedGames)
        ? [row.position+". "+name+" — "+row.points+" pts, "+row.playedGames+" jogos"] : [];
    });
    return lines.length ? ["*Brasileirão Série A · classificação*",
      Number.isInteger(body.season?.currentMatchday) ? "Rodada indicada pela fonte: "+body.season.currentMatchday : "",
      ...lines].filter(Boolean).join("\n") : undefined;
  }
  if(!Array.isArray(body.matches)) return;
  const team=/\bvasco\b/u.test(normalized) ? "vasco" : /\bvitoria\b/u.test(normalized) ? "vitoria" : "";
  const matches=body.matches.filter((row:any)=>{
    const date=new Date(row?.utcDate);
    const home=club(row?.homeTeam?.name), away=club(row?.awayTeam?.name);
    return Number.isFinite(date.getTime()) && home && away && Object.hasOwn(statuses,row.status) &&
      (!period || localDay(date)>=period.from && localDay(date)<=period.to) &&
      (!team || new RegExp("\\b"+team+"\\b","u").test(pt(home+" "+away))) &&
      (!live || ["IN_PLAY","PAUSED"].includes(row.status)) &&
      (period?.kind!=="future" || ["TIMED","SCHEDULED"].includes(row.status) && date>=now);
  }).sort((a:any,b:any)=>String(a.utcDate).localeCompare(String(b.utcDate)));
  if(!matches.length) return;
  const lines=matches.slice(0,period?.kind==="future" && team ? 1 : 10).map((row:any)=>{
    const active=["IN_PLAY","PAUSED","FINISHED","AWARDED"].includes(row.status);
    const score=row.score?.fullTime;
    const pair=active && Number.isInteger(score?.home) && Number.isInteger(score?.away)
      ? " "+score.home+" × "+score.away+" " : " × ";
    const round=Number.isInteger(row.matchday)?" · Rodada "+row.matchday:"";
    return "• "+club(row.homeTeam.name)+pair+club(row.awayTeam.name)+"\n  "+statuses[row.status]+" · "+matchTime.format(new Date(row.utcDate))+round;
  });
  return ["*Brasileirão Série A · partidas*",...lines,live?"A fonte do plano gratuito pode ter atraso no placar.":""].filter(Boolean).join("\n");
}

async function sportsPage(url:string) {
  const address=new URL(url);
  if(address.protocol!=="https:" || address.hostname!=="ge.globo.com" || address.port || address.username || address.password)
    throw new Error("Link de esporte inválido.");
  const response=await fetch(address,{redirect:"error",signal:AbortSignal.timeout(7_000),headers:{Accept:"text/html"}});
  if(!response.ok) throw new Error("Página esportiva indisponível.");
  const reader=response.body?.getReader();
  if(!reader) throw new Error("Página vazia.");
  const chunks:Uint8Array[]=[];
  let size=0;
  try { for(;;){
    const piece=await reader.read();
    if(piece.done) break;
    size+=piece.value.length;
    if(size>1_600_000) throw new Error("Página esportiva acima do limite.");
    chunks.push(piece.value);
  } } finally {void reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks).toString("utf8");
}

type GeMatch = {id?:number;data_realizacao?:string;equipes?:{mandante?:{nome_popular?:string};visitante?:{nome_popular?:string}};
  placar_oficial_mandante?:number|null;placar_oficial_visitante?:number|null;jogo_ja_comecou?:boolean;sede?:{nome_popular?:string};
  transmissao?:{url?:string;label?:string;broadcast?:{id?:string}}};
export function extractGeStandings(html:string) {
  const raw=/<script\b[^>]*\bid=["']scriptReact["'][^>]*>([\s\S]*?)<\/script>/iu.exec(html)?.[1];
  const value=raw && /\bconst\s+classificacao\s*=\s*(\{[^\n]*\});/u.exec(raw)?.[1];
  if(!value) return;
  try {return JSON.parse(value) as {edicao?:{nome?:string;data_inicio?:string};rodada?:{atual?:number};
    classificacao?:{nome_popular?:string;ordem?:number;pontos?:number;jogos?:number}[];lista_jogos?:GeMatch[]};}
  catch{return;}
}

export async function geSports(query:string,period:ReturnType<typeof searchPeriod>,now:Date) {
  const key=pt(query);
  if(/\b(?:serie [bcd]|libertadores|copa do brasil|carioca|baiano|paulista|sul-americana|champions|nba)\b/u.test(key) ||
    !/\b(?:brasileirao|campeonato brasileiro|serie a|vasco|vitoria)\b/u.test(key)) return;
  const body=extractGeStandings(await sportsPage(broadcasterTable));
  const season=body?.edicao?.data_inicio?.slice(0,4);
  const requested=/\b20\d{2}\b/u.exec(key)?.[0] ?? localDay(now).slice(0,4);
  if(!body || !season || season!==requested) return;
  const round=Number.isInteger(body.rodada?.atual) ? " · Rodada "+body.rodada!.atual : "";
  const title="Brasileirão Série A "+season+round;
  const links=[broadcasterTable];
  if(/\b(?:tabela|classificacao|posicao)\b/u.test(key)) {
    const rows=body.classificacao?.slice(0,20).flatMap(row=>{
      const name=club(row?.nome_popular);
      return name && Number.isInteger(row.ordem) && Number.isInteger(row.pontos) && Number.isInteger(row.jogos)
        ? [row.ordem+". "+name+" — "+row.pontos+" pts · "+row.jogos+" jogos"] : [];
    });
    if(!rows?.length) return;
    const duringRound=body.lista_jogos?.some(row=>row.jogo_ja_comecou && (row.transmissao?.broadcast?.id==="LIVE" || row.transmissao?.broadcast?.id==="REAL_TIME"));
    const allPlayed=Number.isInteger(body.rodada?.atual) && body.classificacao?.every(row=>typeof row.jogos==="number" && row.jogos>=body.rodada!.atual!);
    const stateNote=duringRound && allPlayed ? "A tabela registra todos os jogos da rodada, mas há partidas marcadas para acompanhamento em tempo real. A fonte não confirmou que os dados estão sincronizados." : "";
    return {text:["*"+title+"*","_Classificação exibida pelo ge_",stateNote,...rows].filter(Boolean).join("\n"),links};
  }
  const live=/\b(?:agora|ao vivo|neste momento|quanto esta|quanto ta)\b/u.test(key);
  const teams=["vasco","vitoria","flamengo","palmeiras","bahia","corinthians","botafogo","cruzeiro"].filter(team=>new RegExp("\\b"+team+"\\b","u").test(key));
  const from=period?.from??localDay(now), to=period?.to??from;
  const rows=(body.lista_jogos??[]).filter(row=>{
    if(!row || !/^\d{4}-\d\d-\d\dT\d\d:\d\d/u.test(row.data_realizacao??"")) return false;
    const date=row.data_realizacao!.slice(0,10);
    const home=club(row.equipes?.mandante?.nome_popular),away=club(row.equipes?.visitante?.nome_popular);
    return !!home && !!away && date>=from && date<=to &&
      (!teams.length || teams.every(team=>new RegExp("\\b"+team+"\\b","u").test(pt(home+" "+away)))) &&
      (!live || row.jogo_ja_comecou===true && now.getTime()-Date.parse(row.data_realizacao+"-03:00")<5*3_600_000 && Date.parse(row.data_realizacao+"-03:00")<=now.getTime()) &&
      (period?.kind!=="future" || row.jogo_ja_comecou===false && new Date(row.data_realizacao+"-03:00")>=now);
  }).slice(0,10);
  if(!rows.length) return;
  const lines:string[]=[];
  for(const row of rows){
    const home=club(row.equipes!.mandante!.nome_popular),away=club(row.equipes!.visitante!.nome_popular);
    const score=Number.isInteger(row.placar_oficial_mandante) && Number.isInteger(row.placar_oficial_visitante)
      ? " "+row.placar_oficial_mandante+" × "+row.placar_oficial_visitante+" " : " × ";
    let situation=row.jogo_ja_comecou===true?"Iniciado · situação final não confirmada":row.jogo_ja_comecou===false?"Previsto no calendário":"Situação sem confirmação";
    let showScore=row.jogo_ja_comecou===true;
    const link=row.transmissao?.url;
    if(teams.length && rows.length===1 && row.id && link?.startsWith("https://ge.globo.com/") && /\/jogo\//u.test(link)){
      try {
        const match=await sportsPage(link);
        const detail=match.indexOf('"id":'+row.id+',');
        const snippet=detail>=0?match.slice(detail,detail+24_000):"";
        const state=/"matchSheet":\{[^}]*\},"period":\{[^}]*"id":"([A-Z_]+)"/u.exec(snippet)?.[1];
        const phases:Record<string,string>={PRIMEIRO_TEMPO:"Em andamento · 1º tempo",SEGUNDO_TEMPO:"Em andamento · 2º tempo",
          INTERVALO:"Intervalo",PRORROGACAO:"Prorrogação",FIM_DE_JOGO:"Encerrado",ENCERRADO:"Encerrado",
          ADIADO:"Adiado",CANCELADO:"Cancelado",PRE_JOGO:"Agendado"};
        if(state && Object.hasOwn(phases,state)) {
          situation=phases[state];
          showScore=!["ADIADO","CANCELADO","PRE_JOGO"].includes(state);
          links.push(link);
        }
        if(live && (!state || !["PRIMEIRO_TEMPO","SEGUNDO_TEMPO","INTERVALO","PRORROGACAO"].includes(state))) showScore=false;
      } catch {if(live) showScore=false;}
    } else if(live) showScore=false;
    const place=club(row.sede?.nome_popular);
    lines.push("• "+home+(showScore?score:" × ")+away+"\n  "+situation+" · "+dayLabel(row.data_realizacao!.slice(0,10))+" "+row.data_realizacao!.slice(11,16)+(place?" · "+place:""));
  }
  const note=live && !lines.some(line=>/Em andamento|Intervalo|Prorrogação/u.test(line))?"\n\nNão consegui confirmar um placar ao vivo.":"";
  return {text:["*"+title+"*","_Dados publicados pelo ge_",...lines].join("\n")+note,links};
}
