import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";
import { createAnimatedSticker, createStaticSticker, extractAudio, MAX_INPUT_BYTES } from "./stickers/convert";
import { animatedWebpSupported, checkTools, ConversionError, ffmpeg, ffmpegVersion, probe, withStickerSignal, withTempDir } from "./stickers/ffmpeg";
import { parseBackground, readableSticker, stickerToImage, stickerToVideo } from "./stickers/sticker-export";
import { addStickerMetadata, inspectWebp, readStickerMetadata } from "./stickers/webp";
import { readFile, writeFile } from "node:fs/promises";

export const stickerCommands = "figurinha|fig|f|s|som|fs|figsom|foto|toimg|video|vídeo|mp4|gif|roubar|renomear|take|rename|steal|extrair-audio|cancelar-figurinha";
const aliases = new Map(Object.entries({
  fig:"figurinha", f:"figurinha", s:"figurinha", fs:"som", figsom:"som", toimg:"foto", "vídeo":"video",
  mp4:"video", take:"roubar", renomear:"roubar", rename:"roubar", steal:"roubar"
}));
const operations = new Set(["figurinha","som","foto","video","gif","roubar","extrair-audio","cancelar-figurinha"]);
export function stickerOperation(command: string) {
  const name = aliases.get(command) ?? command;
  return operations.has(name) ? name : undefined;
}
export function naturalSticker(text: string) {
  const key = text.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
  if (/^(?:cancela|cancele)\b.*\bfigurinha/u.test(key)) return "cancelar-figurinha";
  if (!/^(?:faz|faca|cria|crie|transforma|transforme|converte|converta|coloca|coloque|tira|tire|extrai|extraia|gera|gere)\b/u.test(key)) return;
  if (/\b(?:em|num) gif\b/u.test(key)) return "gif";
  if (/\bfigurinha\b.*\b(?:em|numa) (?:imagem|foto)\b/u.test(key)) return "foto";
  if (/\bfigurinha\b.*\b(?:em|num) (?:video|mp4)\b/u.test(key)) return "video";
  if (/^(?:tira|tire|extrai|extraia).*\b(?:audio|som)\b/u.test(key)) return "extrair-audio";
  if (/\bfigurinha\b.*\bcom som\b|\baudio\b.*\bfigurinha\b/u.test(key)) return "som";
  if (/\bfigurinha\b/u.test(key)) return "figurinha";
}

const defaults = { packName:"Atlas", publisher:"Atlas", quality:80, maxInputMB:16, animatedSeconds:10, soundSeconds:30 };
type Settings = typeof defaults;
const settingsPath = join(DATA_DIR, "atlas-stickers.json");
let settings: Settings = defaults;
let created = 0;
try {
  const saved = JSON.parse(readFileSync(settingsPath, "utf8"));
  settings = validated(saved);
  created = Number.isSafeInteger(saved.created) && saved.created >= 0 ? saved.created : 0;
} catch {}
function validated(data: Partial<Settings>): Settings {
  const number = (key: keyof Settings, min: number, max: number) => {
    const value = data[key] ?? defaults[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Error("Confira os limites informados.");
    return value;
  };
  const text = (key: "packName" | "publisher") => {
    const value = data[key] ?? defaults[key];
    if (typeof value !== "string" || value.length > 80 || (key === "packName" && !value.trim())) throw new Error("Informe um nome de pacote e um autor de até 80 caracteres.");
    return value.trim();
  };
  return {packName:text("packName"),publisher:text("publisher"),quality:number("quality",20,95),
    maxInputMB:number("maxInputMB",1,16),animatedSeconds:number("animatedSeconds",1,10),soundSeconds:number("soundSeconds",1,30)};
}
function persist(value: Settings, count: number) {
  writeFileSync(settingsPath + ".tmp", JSON.stringify({...value,created:count}));
  renameSync(settingsPath + ".tmp", settingsPath);
}
export function saveStickerSettings(data: Partial<Settings>) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Configuração inválida.");
  const value = validated({...settings,...data});
  persist(value,created);
  settings = value;
  return settings;
}
export const stickerInputLimit = () => Math.min(MAX_INPUT_BYTES, settings.maxInputMB * 1024 * 1024);
const failures: Array<{ time: number; reason: string }> = [];
type Job = {id:string; scope:string; controller:AbortController; work: () => Promise<void>; resolve: () => void };
const pending: Job[] = [];
let active: Job | undefined;
const seen = new Map<string, number>();
let localTestBusy = false;
export async function stickerStatus() {
  const [version,problems,animatedRead] = await Promise.all([ffmpegVersion(),checkTools(),animatedWebpSupported()]);
  return {version,problems,animatedRead:true,nativeAnimatedRead:animatedRead,created,processing:!!active,queued:pending.length,failures,settings};
}
export const stickerActive = (scope:string) => active?.scope === scope || pending.some(job=>job.scope===scope);
export function cancelSticker(scope: string) {
  const job = active?.scope === scope ? active : pending.find(item => item.scope === scope);
  job?.controller.abort();
  return Boolean(job);
}
export async function queueSticker(id:string, scope:string, work:(signal:AbortSignal)=>Promise<void>) {
  const now = Date.now();
  for (const [key,expiry] of seen) if (expiry <= now) seen.delete(key);
  if (seen.has(id) || active?.id === id || pending.some(job=>job.id===id)) return;
  if (active?.scope === scope || pending.some(job=>job.scope===scope)) throw new ConversionError("Você já tem uma figurinha em andamento aqui.","EM-ANDAMENTO");
  if (pending.length >= 4 || localTestBusy) throw new ConversionError("A fila de figurinhas está cheia. Tente daqui a pouco.","FILA");
  const controller = new AbortController();
  if (seen.size >= 600) seen.delete(seen.keys().next().value!);
  seen.set(id, now + 300_000);
  await new Promise<void>((resolve,reject) => {
    pending.push({id,scope,controller,resolve,work:async () => {
      const timeout = setTimeout(() => controller.abort(new ConversionError("A figurinha demorou demais. Tente com um trecho menor.","TEMPO")), 90_000);
      try {
        if (controller.signal.aborted) return resolve();
        await withStickerSignal(controller.signal, () => work(controller.signal));
        resolve();
      } catch (error) {
        if (controller.signal.aborted && !(controller.signal.reason instanceof ConversionError)) return resolve();
        const reason = controller.signal.aborted ? controller.signal.reason : error;
        failures.unshift({time:Date.now(),reason:reason instanceof ConversionError ? reason.code : "PROCESSAMENTO"});
        failures.length = Math.min(failures.length,12);
        reject(reason);
      } finally { clearTimeout(timeout); }
    }});
    void drain();
  });
}
async function drain() {
  if (active) return;
  while (pending.length) {
    active = pending.shift()!;
    try { await active.work(); } finally { active = undefined; }
  }
}
type Source = { bytes:Buffer; kind:string; mimeType?:string };
type Output = { sticker:Buffer; audio?:Buffer; durationMs?:number } | {image:Buffer} |
  {video:Buffer; gifPlayback:boolean} | {audio:Buffer; mimetype:string; ptt:boolean};
export async function convertSticker(operation:string, input:string, source:Source, linkedAudio?:Buffer): Promise<Output> {
  const prefs = settings;
  if (!source.bytes.length || source.bytes.length > stickerInputLimit()) throw new ConversionError("Essa mídia passou do limite de tamanho.","TAMANHO");
  const meta = {packName:prefs.packName,publisher:prefs.publisher};
  const clip = ["figurinha","som","gif","extrair-audio"].includes(operation) ? /(?:^|\s)(\d{1,5}(?::\d{1,2}){0,2})(?:s)?(?:-(\d{1,5}(?::\d{1,2}){0,2})(?:s)?)?(?=\s|$)/u.exec(input) : undefined;
  const seconds = (time:string) => time.split(":").reduce((total,part)=>total*60+Number(part),0);
  const startSeconds = clip?.[1] ? seconds(clip[1]) : 0;
  const duration = operation === "som" || operation === "extrair-audio" ? prefs.soundSeconds : prefs.animatedSeconds;
  const maxSeconds = clip?.[2] ? Math.min(duration,seconds(clip[2])-startSeconds) : duration;
  if (maxSeconds < 0.2) throw new ConversionError("Escolha um fim de trecho depois do início.","TRECHO");
  const fit = /\binteiro\b/iu.test(input) ? "inteiro" : "cortar";
  if (operation === "roubar") {
    if (source.kind !== "sticker") throw new ConversionError("Responda à figurinha que você quer renomear.","SEM-FIGURINHA");
    const [packName,publisher] = input.split("|",2).map(value=>value.trim());
    if (!packName || packName.length > 80 || (publisher?.length ?? 0) > 80) throw new ConversionError("Use !renomear Nome do pacote | Autor.","PACOTE");
    const info = inspectWebp(source.bytes);
    const emojis = readStickerMetadata(source.bytes)?.emojis;
    return {sticker:addStickerMetadata(source.bytes,{packName,publisher,emojis:Array.isArray(emojis) ? emojis.filter(value=>typeof value==="string") : undefined}),audio:linkedAudio,durationMs:info.durationMs};
  }
  if (operation === "foto") {
    if (source.kind !== "sticker") throw new ConversionError("Responda a uma figurinha para extrair a foto.","SEM-FIGURINHA");
    return {image:(await stickerToImage(source.bytes,{background:parseBackground(input)})).image};
  }
  if (operation === "video" && source.kind !== "sticker") throw new ConversionError("Responda a uma figurinha para extrair o vídeo.","SEM-FIGURINHA");
  if (operation === "video") {
    const result = await stickerToVideo(source.bytes,{audio:linkedAudio,background:parseBackground(input)});
    return {video:result.video,gifPlayback:result.gif};
  }
  if (operation === "extrair-audio") {
    if (linkedAudio) return {audio:linkedAudio,mimetype:"audio/ogg; codecs=opus",ptt:true};
    const audio = await withTempDir(async dir=>{
      const path = join(dir,"entrada");
      await writeFile(path,source.bytes);
      return (await extractAudio(path,startSeconds,maxSeconds,join(dir,"audio.ogg"))).audio;
    });
    return {audio,mimetype:"audio/ogg; codecs=opus",ptt:true};
  }
  if (operation === "gif") {
    const video = source.kind === "sticker"
      ? (await stickerToVideo(source.bytes,{background:parseBackground(input)})).video
      : await withTempDir(async dir=>{
        const path = join(dir,"entrada"), out = join(dir,"gif.mp4");
        if (source.kind !== "video" && source.kind !== "image" && source.kind !== "document") throw new ConversionError("Envie um vídeo ou GIF para converter.","SEM-VIDEO");
        await writeFile(path,source.bytes);
        await ffmpeg(["-loglevel","error","-ss",String(startSeconds),"-i",path,"-t",String(maxSeconds),"-map","0:v:0","-an","-vf","scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=12","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart","-fs","4000000",out],30000);
        return readFile(out);
      });
    return {video,gifPlayback:true};
  }
  const animated = source.kind === "video" || /^(?:video\/|image\/(?:gif|apng))/i.test(source.mimeType ?? "") ||
    ((source.kind === "sticker" || source.mimeType === "image/webp") && inspectWebp(source.bytes).animated);
  if (operation === "som" && !animated && !linkedAudio) throw new ConversionError("Envie um vídeo com som ou cite uma mídia e anexe um áudio.","SEM-AUDIO");
  if (!animated && !linkedAudio) {
    if (source.kind !== "image" && source.kind !== "sticker" && !source.mimeType?.startsWith("image/")) throw new ConversionError("Envie uma imagem, um vídeo ou um GIF.","SEM-MIDIA");
    return {sticker:(await createStaticSticker(source.bytes,fit,meta,prefs.quality)).sticker};
  }
  const soundDuration = linkedAudio ? await withTempDir(async dir => {
    const file = join(dir,"audio.ogg");
    await writeFile(file,linkedAudio);
    return (await probe(file)).durationSec;
  }) : undefined;
  const visual = !animated && linkedAudio
    ? await withTempDir(async dir => {
      const image = join(dir,"entrada"), video = join(dir,"visual.mp4");
      await writeFile(image,source.bytes);
      // Two frames make the image an animated WebP, as required by the sound envelope.
      await ffmpeg(["-loglevel","error","-i",image,"-vf","scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2,zoompan=z='min(zoom+0.001,1.03)':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=450:s=512x512:fps=15",
        "-t",String(Math.min(maxSeconds,soundDuration ?? 1)),"-an","-c:v","libx264","-pix_fmt","yuv420p",video],30000);
      return readFile(video);
    }) : source.kind === "sticker" || source.mimeType === "image/webp"
    ? await readableSticker(source.bytes,inspectWebp(source.bytes)) : source.bytes;
  const result = await createAnimatedSticker(visual,{fit,meta,startSeconds,maxSeconds,quality:prefs.quality,withAudio:operation==="som" && !linkedAudio});
  const audio = operation === "som" ? linkedAudio ?? result.audio : undefined;
  if (operation === "som" && !audio) throw new ConversionError("Não encontrei uma faixa de áudio audível nesse vídeo.","SEM-AUDIO");
  return {sticker:result.sticker,audio,durationMs:soundDuration ? Math.min(prefs.soundSeconds * 1000,Math.round(soundDuration*1000)) : result.durationMs};
}
export function countSticker() {
  created++;
  try { persist(settings,created); } catch { /* A contagem em memória continua disponível. */ }
}
export async function localStickerTest() {
  if (active || pending.length || localTestBusy) throw new Error("Aguarde a fila de figurinhas terminar.");
  localTestBusy = true;
  try {
    return await withTempDir(async dir => {
      const clip = join(dir,"teste.mp4"), photo = join(dir,"teste.png");
      await ffmpeg(["-loglevel","error","-f","lavfi","-i","testsrc2=s=128x128:r=12","-f","lavfi","-i","sine=frequency=700","-t","1","-c:v","libx264","-c:a","aac",clip],20000);
      await ffmpeg(["-loglevel","error","-i",clip,"-frames:v","1","-threads","1",photo],15000);
      const staticResult = await createStaticSticker(await readFile(photo));
      const animatedResult = await createAnimatedSticker(await readFile(clip),{withAudio:true,maxSeconds:1});
      return {static:staticResult.sticker.length>0,animated:inspectWebp(animatedResult.sticker).animated,
        audio:animatedResult.audio?.subarray(0,4).toString()==="OggS"};
    });
  } finally { localTestBusy = false; }
}
