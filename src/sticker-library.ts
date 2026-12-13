import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DATA_DIR } from "./config";
import { convertSticker } from "./atlas-stickers";
import { inspectWebp } from "./stickers/webp";

export const stickerCategories = ["risada","deboche","surpresa","indignação","desconfiança","confusão","vergonha","tristeza","comemoração","ironia","absurdo","memes","silêncio","aprovação","desaprovação"] as const;
type Category = typeof stickerCategories[number];
export type StickerFrequency = "off" | "rare" | "natural" | "frequent";
type Entry = {id:string;name:string;category:Category; scope?:string;approved:boolean; learned:boolean; importedAt:number};
const root=join(DATA_DIR,"atlas-sticker-library");
const index=join(root,"index.json");
const issues:{at:number;reason:string}[]=[];
const entries=() => {
  try {return JSON.parse(readFileSync(index,"utf8")) as Entry[];}
  catch (error) {if ((error as NodeJS.ErrnoException).code==="ENOENT") return []; throw error;}
};
const save=(rows:Entry[])=>{
  mkdirSync(root,{recursive:true});
  writeFileSync(index+".tmp",JSON.stringify(rows),{mode:0o600});
  renameSync(index+".tmp",index);
};
const asset=(id:string)=>join(root,id+".webp");
export function stickerLibraryError(reason:string) {
  issues.unshift({at:Date.now(),reason}); if(issues.length>12) issues.pop();
}
export const stickerLibraryStatus=()=>({entries:entries(),categories:stickerCategories,issues});
const category=(value:unknown):value is Category=>stickerCategories.includes(value as Category);
const normalize=(value:string)=>value.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"");
export function seriousStickerContext(value:string) {
  return /\b(?:acidente|hospital|luto|falec\w*|morte|machuc\w*|doenc\w*|suicid\w*|ferid\w*|emergencia|saude)\b/u.test(normalize(value));
}
export function learnSticker(bytes:Buffer,scope:string,text:string) {
  if (!scope || seriousStickerContext(text)) return;
  const key=normalize(text);
  const label:Category = /\b(?:parabens|consegui|passei)\b/u.test(key) ? "comemoração" :
    /kkk|hahaha|rsrs/u.test(key) ? "risada" : /\b(?:oxe|eita|caramba)\b/u.test(key) ? "surpresa" : "memes";
  return store(bytes,label==="memes"?"Figurinha recebida":"Possível "+label,label,scope);
}
function store(bytes:Buffer,name:string,label:Category,scope?:string) {
  const frame=inspectWebp(bytes);
  if (bytes.length>(frame.animated?500_000:100_000) || !frame.width || !frame.height || frame.width>512 || frame.height>512 || frame.frames>450)
    throw new Error("A figurinha deve ter até 512 × 512, 100 KB estática ou 500 KB animada.");
  const rows=entries();
  const id=createHash("sha256").update(bytes).update("\0"+(scope??"")).digest("hex").slice(0,24);
  if (rows.some(row=>row.id===id)) return id;
  if(rows.length>=250 || (scope && rows.filter(row=>row.scope===scope && !row.approved).length>=12))
    throw new Error("A biblioteca ou a fila de revisão está cheia.");
  mkdirSync(root,{recursive:true});
  writeFileSync(asset(id),bytes,{mode:0o600});
  try {save([...rows,{id,name,category:label,scope,approved:!scope,learned:!!scope,importedAt:Date.now()}]);}
  catch(error){rmSync(asset(id),{force:true});throw error;}
  return id;
}
export async function importLibrarySticker(bytes:Buffer,name:string,label:unknown,mimeType:string) {
  if(!category(label) || !name.trim() || name.length>80 || !bytes.length || bytes.length>4*1024*1024)
    throw new Error("Informe nome, categoria e um arquivo de até 4 MiB.");
  if(!/^(?:image\/(?:webp|png|jpeg|gif)|video\/(?:mp4|webm))$/u.test(mimeType)) throw new Error("Use WebP, PNG, JPEG, GIF, MP4 ou WebM.");
  if(mimeType==="image/webp") return store(bytes,name.trim(),label);
  const converted=await convertSticker("figurinha","inteiro",{kind:mimeType.startsWith("video/")?"video":"image",mimeType,bytes});
  if(!("sticker" in converted)) throw new Error("Não consegui converter o arquivo.");
  return store(converted.sticker,name.trim(),label);
}
export function changeLibrarySticker(id:string, action:unknown,name:unknown,label:unknown) {
  const rows=entries(), row=rows.find(item=>item.id===id);
  if(!row) throw new Error("Figurinha não encontrada.");
  if(action==="delete" || action==="reject"){save(rows.filter(item=>item!==row));rmSync(asset(id),{force:true});return;}
  if(action==="approve") {row.approved=true;save(rows);return;}
  if(action!=="edit" || typeof name!=="string" || !name.trim() || name.length>80 || !category(label)) throw new Error("Confira o nome e a categoria.");
  row.name=name.trim();row.category=label;save(rows);
}
export function previewLibrarySticker(id:string) {
  if(!/^[a-f0-9]{24}$/u.test(id) || !entries().some(row=>row.id===id)) return;
  try {return readFileSync(asset(id));} catch {return;}
}
export const availableStickers=(scope:string)=>entries().filter(row=>row.approved && (!row.scope || row.scope===scope));
export function chooseStickers(scope:string,recent:string[],context:string) {
  if(seriousStickerContext(context)) return [];
  const words=normalize(context);
  return availableStickers(scope).filter(row=>!recent.includes(row.id)).sort((a,b)=>{
    const matches=(row:Entry)=>normalize(row.name+" "+row.category).split(/\s+/u)
      .filter(word=>word.length>3 && words.includes(word)).length;
    return matches(b)-matches(a) || b.importedAt-a.importedAt;
  }).slice(0,18);
}
export function requestedStickerCategory(text:string) {
  const hint=/^(?:manda|mande|envia|envie|mostra|mostre)\s+(?:uma?|a)\s+figurinha\s+(?:de|com)\s+([\p{L}\s]+?)[.!?]*$/iu.exec(text.trim())?.[1]?.trim();
  return hint ? stickerCategories.find(item=>normalize(item)===normalize(hint)) : undefined;
}
export const explicitLibrarySticker=(text:string)=>/^!(?:reagir|enviar-figurinha)\s+([a-f0-9]{24})\s*$/iu.exec(text)?.[1]?.toLowerCase();
export function parseStickerAction(raw:string,allowed:ReadonlySet<string>=new Set()) {
  let stickerId:string|undefined;
  let rejected=false;
  const pattern=/(?:```(?:json)?\s*)?\{\s*"(?:action|tool_calls|tool|name)"\s*:/giu;
  let cursor=0,text="";
  for (const marker of raw.matchAll(pattern)) {
    const start=marker.index;
    if(start<cursor) continue;
    text+=raw.slice(cursor,start);
    const open=start+marker[0].indexOf("{");
    let depth=0,inString=false,escaped=false,end=open;
    while(end<raw.length) {
      const char=raw[end++];
      if(inString) {
        if(escaped) escaped=false;
        else if(char==="\\") escaped=true;
        else if(char==='"') inString=false;
      } else if(char==='"') inString=true;
      else if(char==="{") depth++;
      else if(char==="}" && --depth===0) break;
    }
    cursor=end+(raw.slice(end).match(/^\s*```/u)?.[0].length??0);
    try {
      const data=JSON.parse(raw.slice(open,end));
      const name=data.action??data.name??data.tool??data.tool_calls?.[0]?.function?.name;
      let params=data.params??data.arguments??data.tool_calls?.[0]?.function?.arguments;
      if(typeof params==="string") params=JSON.parse(params);
      const id=params?.sticker_id;
      if(!stickerId && name==="send_sticker" && typeof id==="string" && allowed.has(id)) stickerId=id;
      else rejected=true;
    } catch {rejected=true;}
  }
  return {text:(text+raw.slice(cursor)).trim(),stickerId,rejected};
}

export function stickerInterval(mode:StickerFrequency) {
  return {off:Infinity,rare:600_000,natural:180_000,frequent:65_000}[mode];
}
