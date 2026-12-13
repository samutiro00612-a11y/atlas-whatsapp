export const bahia = "America/Bahia";
const iso = new Intl.DateTimeFormat("en-CA",{timeZone:bahia,year:"numeric",month:"2-digit",day:"2-digit"});
const moment = new Intl.DateTimeFormat("pt-BR",{timeZone:bahia,dateStyle:"short",timeStyle:"short"});
export const localDay = (date:Date)=>iso.format(date);
export const localTime = (date:Date)=>moment.format(date);
const shift=(day:string,amount:number)=>new Date(Date.parse(day+"T12:00:00Z")+amount*86400000).toISOString().slice(0,10);
export const pt = (value:string)=>value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
export const dayLabel=(day:string)=>day.split("-").reverse().join("/");
export function searchPeriod(value:string,now=new Date()) {
  const today=localDay(now), key=pt(value);
  if(/\bontem\b/u.test(key)) return {kind:"day",from:shift(today,-1),to:shift(today,-1)} as const;
  if(/\bamanha\b/u.test(key)) return {kind:"future",from:shift(today,1),to:shift(today,1)} as const;
  if(/\b(?:proxim[oa]s? (?:jogo|partida)|quando (?:joga|vai jogar))\b/u.test(key)) return {kind:"future",from:today,to:shift(today,14)} as const;
  if(/\b(?:hoje|agora|ao vivo|neste momento)\b/u.test(key)) return {kind:"day",from:today,to:today} as const;
  if(/\besta semana\b/u.test(key)) {
    const weekday=new Date(today+"T12:00:00Z").getUTCDay();
    const monday=shift(today,-((weekday+6)%7));
    return {kind:"week",from:monday,to:shift(monday,6)} as const;
  }
  if(/\b(?:ultima rodada|ultimos jogos|ultimas partidas|ultimas noticias|noticias recentes)\b/u.test(key))
    return {kind:"recent",from:shift(today,-6),to:today} as const;
}
export function publishedDay(value:unknown) {
  if(typeof value!=="string" || !value.trim()) return;
  const time=new Date(value);
  if(!Number.isFinite(time.getTime())) return;
  return /^\d{4}-\d\d-\d\d$/u.test(value) ? value : localDay(time);
}
export function dateInLink(url:string) {
  const match=/\/(20\d{2})[/-](0[1-9]|1[0-2])[/-](0[1-9]|[12]\d|3[01])(?:[./-]|$)/u.exec(new URL(url).pathname);
  return match?.slice(1).join("-");
}
export function shoppingPrice(text:string) {
  return [...new Set(text.match(/R\$\s*\d{1,3}(?:\.\d{3})*,\d\d\b|R\$\s*\d+,\d\d\b/gu)??[])];
}

type ProductNode={ "@type"?:string|string[]; "@graph"?:unknown; name?:unknown; model?:unknown; sku?:unknown; offers?:unknown; itemOffered?:unknown };
type OfferNode={ "@type"?:string; priceCurrency?:unknown; price?:unknown; availability?:unknown; priceValidUntil?:unknown; seller?:{name?:unknown} };
const label=(value:unknown,limit=120)=>typeof value==="string" ? value.replace(/[\p{Cc}\p{Cf}]+/gu," ").trim().slice(0,limit) : "";
export const retailer=(host:string) => /(?:^|\.)(amazon\.com\.br|magazineluiza\.com\.br|kabum\.com\.br|casasbahia\.com\.br|fastshop\.com\.br|mercadolivre\.com\.br|playstation\.com)$/iu.test(host);
export function productOffer(html:string,needle:string,today:string) {
  const scripts=html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/giu);
  for(const script of scripts) {
    let root:unknown;
    try{root=JSON.parse(script[1]!);}catch{continue;}
    const rows=(Array.isArray(root)?root:[root]).flatMap((node:ProductNode)=>Array.isArray(node?.["@graph"])?node["@graph"]:[node]).slice(0,40);
    for(const row of rows as ProductNode[]) {
      if(!row || !(row["@type"]==="Product" || Array.isArray(row["@type"]) && row["@type"].includes("Product"))) continue;
      const name=label(row.name);
      const model=label(row.model,55)||label(row.sku,55);
      if(!name || (needle && !pt(name+" "+model).replace(/[^\p{L}\p{N}]+/gu,"").includes(pt(needle).replace(/[^\p{L}\p{N}]+/gu,"")))) continue;
      const offers=Array.isArray(row.offers)?row.offers:[row.offers];
      for(const offer of offers.slice(0,8) as OfferNode[]) {
        if(!offer || offer["@type"]!=="Offer" || offer.priceCurrency!=="BRL") continue;
        if(typeof offer.priceValidUntil==="string" && /^\d{4}-\d\d-\d\d/u.test(offer.priceValidUntil) && offer.priceValidUntil.slice(0,10)<today) continue;
        const price=String(offer.price??"");
        if(!/^\d{1,8}(?:\.\d{1,2})?$/u.test(price) || Number(price)<=0) continue;
        const states:Record<string,string>={InStock:"Em estoque",OutOfStock:"Sem estoque",PreOrder:"Pré-venda",LimitedAvailability:"Disponibilidade limitada",SoldOut:"Esgotado"};
        const code=label(offer.availability).split("/").at(-1)??"";
        return {name,model,price:new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(Number(price)),
          availability:Object.hasOwn(states,code)?states[code]:"Sem confirmação",seller:label(offer.seller?.name,70)};
      }
    }
  }
}


