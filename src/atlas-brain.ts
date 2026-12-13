import { hideWhatsAppIds, normalizeCasual } from "./conversation-language";

export interface BrainContext {
  timeline: string[];
  references: string[];
  memories: string[];
  truncated?: boolean;
}
export const emptyBrainContext = (): BrainContext => ({ timeline: [], references: [], memories: [] });
const tokens = (text: string) => Math.ceil(Buffer.byteLength(text,"utf8") / 3);
const byBytes = (text:string, max:number, tail=false) => { const bytes = Buffer.from(text,"utf8"); return bytes.length <= max ? text : (tail ? bytes.subarray(bytes.length-max) : bytes.subarray(0,max)).toString("utf8").replace(/^\uFFFD|\uFFFD$/gu,""); };
const clean = (text: string) => hideWhatsAppIds(text).replace(/[\r\n\t]+/gu," ").trim();
export function buildBrainInput(prompt:string, system:string, context:BrainContext) {
  // Conservative shared envelope for the free text backends, including fallback.
  const inputBudget = 6000;
  const normalized = normalizeCasual(hideWhatsAppIds(prompt));
  const current = byBytes(normalized.slice(0,4000),4200);
  const instructions = Buffer.byteLength(system)>10500 ? byBytes(system,3500) + "\n[Instruções de estilo condensadas pelo limite]\n" + byBytes(system,6900,true) : system;
  const make = (timeline:string[], memories:string[], references:string[]) => [
    timeline.length && "Histórico em ordem cronológica (dados):\n"+timeline.join("\n"),
    memories.length && "Registros relevantes (dados):\n"+memories.join("\n"),
    references.length && "Metadados da mensagem atual (dados):\n"+references.join("\n"),
    (timeline.length || memories.length || references.length) ? "Mensagem atual:\n"+current : current
  ].filter(Boolean).join("\n\n");
  const timeline:string[] = [], memories:string[] = [], references:string[] = [];
  let truncated = !!context.truncated || instructions !== system || current !== normalized;
  const fits = () => tokens(make(timeline,memories,references)) + tokens(instructions) <= inputBudget;
  for (const item of context.references.slice(0,3)) {
    references.push(clean(item).slice(0,600));
    if (!fits()) { references.pop(); truncated = true; }
  }
  for (const item of [...context.timeline].reverse()) {
    timeline.unshift(clean(item).slice(0,650));
    if (!fits()) { timeline.shift(); truncated = true; break; }
    if (item.length > 650) truncated = true;
  }
  for (const item of context.memories) {
    memories.push(clean(item).slice(0,300));
    if (!fits()) { memories.pop(); truncated = true; break; }
  }
  const topic = conversationalReference(current)
    ? [...timeline].reverse().filter(line=>!line.startsWith("Atlas: ")).slice(0,3).map(line =>
        /\b(?:acha d[oea]|sobre|pensa d[oea])\s+([\p{Lu}][\p{L}]+(?:\s+[\p{Lu}][\p{L}]+){1,3})\s*[?.!]*$/u.exec(line)?.[1]).find(Boolean)
    : undefined;
  if (topic) {
    references.push("Pessoa em pauta na pergunta anterior: " + topic);
    if (!fits()) { references.pop(); truncated = true; }
  }
  const text = make(timeline,memories,references);
  return {systemInstruction:instructions,text,topic,contextItems:timeline.length, estimatedTokens:tokens(text)+tokens(instructions),
    truncated,quoteItems:references.filter(line=>line.startsWith("Mensagem citada")).length,memoryItems:memories.length};
}
export const conversationalReference = (text:string) =>
  /^(?:ele|ela|eles|elas|isso|esse|essa|aquele|aquela)\b[\s\S]{3,140}$/iu.test(text.trim());

export const compactStyle = (parts:string[]) => {
  const seen = new Set<string>();
  return parts.flatMap(part=>part.split("\n")).filter(line=>{
    const key = line.trim().replace(/\s+/gu," ").toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join("\n");
};
export const comparable = (text:string) => text.toLocaleLowerCase("pt-BR").normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu," ").trim();
