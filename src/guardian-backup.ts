import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { DATA_DIR, ROOT_DIR } from "./config";
import { guardianEvent, guardianRestart } from "./guardian";
import YAML from "yaml";

const folder = join(DATA_DIR,"guardian-backups");
const pending = join(DATA_DIR,"guardian-restore.json");
const direct = ["config.yaml","data/reminders.json","data/atlas-communication-style.json","data/atlas-ai.json",
  "data/scheduler-state.json","data/unauthorized-candidates.json"];
const trees = ["persona","data/memory","data/chats"];
const limit = 64 * 1024 * 1024;
const validId = /^[a-f0-9-]{36}$/;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
type Snapshot = { version:1; id:string; at:string; files: Record<string,{text:string;sha256:string}> };
const permitted = (file: string) => direct.includes(file) ||
  (trees.some(tree => file.startsWith(tree+"/")) && /^[a-z0-9_.@/-]+\.md$/i.test(file) &&
    !file.split("/").some(part=>part===".." || part==="." || !part));
const filepath = (id: string) => {
  if (!validId.test(id)) throw new Error("Identificador de backup inválido.");
  return join(folder,id+".json");
};
function atomic(file: string, text: string) {
  mkdirSync(dirname(file),{recursive:true});
  const tmp = file+"."+crypto.randomUUID()+".tmp";
  try { writeFileSync(tmp,text,{mode:0o600,flag:"wx"}); renameSync(tmp,file); }
  finally { rmSync(tmp,{force:true}); }
}
function files(dir: string): string[] {
  const path = join(ROOT_DIR,dir);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink()) return [];
  return readdirSync(path,{withFileTypes:true}).flatMap(entry => entry.isDirectory() ? files(dir+"/"+entry.name) :
    entry.isFile() && permitted(dir+"/"+entry.name) ? [dir+"/"+entry.name] : []);
}
function scrub(raw: string): string {
  let result = raw;
  for (const [key,val] of Object.entries(process.env)) {
    if (/(?:api.?key|credential|secret|token|password)/i.test(key) && val && val.length >= 8) result=result.replaceAll(val,"[SEGREDO_REMOVIDO]");
  }
  return result
    .replace(/(?:imj_sk_|tvly-|gsk_|sk-or-v1-|AIza|ghp_|csk-)[a-z0-9_-]{12,}/gi,"[SEGREDO_REMOVIDO]")
    .replace(/(Authorization:\s*Bearer\s+)\S+/gi,"$1[SEGREDO_REMOVIDO]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/g,"[SEGREDO_REMOVIDO]");
}
export function listBackups() {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter(name=>name.endsWith(".json") && validId.test(name.slice(0,-5))).flatMap(name=>{
    try {
      const path = join(folder,name);
      if (!lstatSync(path).isFile() || lstatSync(path).size > limit*2) return [];
      const metaPath = path + ".meta";
      if (!lstatSync(metaPath).isFile() || lstatSync(metaPath).size > 2048) return [];
      const row = JSON.parse(readFileSync(metaPath,"utf8")) as {at:string;files:number};
      if (!Number.isFinite(Date.parse(row.at)) || !Number.isInteger(row.files) || row.files < 0) return [];
      return [{ id:name.slice(0,-5), at:row.at, files:row.files }];
    } catch { return []; }
  }).sort((a,b)=>String(b.at).localeCompare(String(a.at)));
}
export function createBackup(retention = Number(process.env.ATLAS_BACKUP_KEEP || 7)) {
  const data: Snapshot = {version:1,id:crypto.randomUUID(),at:new Date().toISOString(),files:{}};
  let bytes=0;
  for (const file of [...direct,...trees.flatMap(files)]) {
    const path=join(ROOT_DIR,file);
    if (!existsSync(path)) continue;
    const stat=lstatSync(path);
    if (!stat.isFile()) continue;
    bytes+=stat.size;
    if (bytes>limit) throw new Error("Os arquivos excedem o limite de 64 MB por backup.");
    const text=scrub(readFileSync(path,"utf8"));
    data.files[file]={text,sha256:digest(text)};
  }
  const path = filepath(data.id);
  const meta = {id:data.id,at:data.at,files:Object.keys(data.files).length};
  atomic(path,JSON.stringify(data));
  atomic(path+".meta", JSON.stringify(meta));
  const keep=Number.isInteger(retention) ? Math.min(60,Math.max(2,retention)) : 7;
  for (const old of listBackups().slice(keep)) {
    rmSync(filepath(old.id),{force:true});
    rmSync(filepath(old.id)+".meta",{force:true});
  }
  guardianEvent("backup","backup criado");
  return meta;
}
export function verifyBackup(id: string) {
  const path=filepath(id);
  if (!lstatSync(path).isFile() || lstatSync(path).size > limit*2) throw new Error("Arquivo de backup inválido.");
  const data=JSON.parse(readFileSync(path,"utf8")) as Snapshot;
  if (data.version!==1 || data.id!==id || !data.files || typeof data.files!=="object") throw new Error("Formato de backup inválido.");
  for (const [name,row] of Object.entries(data.files)) {
    if (!permitted(name) || typeof row?.text!=="string" || digest(row.text)!==row.sha256) throw new Error("Integridade do backup inválida.");
  }
  const config=data.files["config.yaml"];
  if (config) {
    const parsed=YAML.parse(config.text);
    if (!parsed || typeof parsed!=="object" || Array.isArray(parsed)) throw new Error("Configuração do backup inválida.");
  }
  return data;
}
export function queueBackupRestore(id: string) {
  if (!process.env.ATLAS_SUPERVISOR_ID) throw new Error("A restauração pelo painel exige bun run start:guardian.");
  if (existsSync(pending)) throw new Error("Já há uma restauração pendente.");
  verifyBackup(id);
  atomic(pending,JSON.stringify({id}));
  try { guardianRestart(() => rmSync(pending,{force:true})); } catch(error) { rmSync(pending,{force:true}); throw error; }
}
export function restorePendingBackup() {
  if (!process.env.ATLAS_SUPERVISOR_ID || !existsSync(pending)) return;
  const { id }=JSON.parse(readFileSync(pending,"utf8")) as {id:string};
  const undo=new Map<string,string|undefined>();
  try {
    const snapshot=verifyBackup(id);
    createBackup();
    for (const [file,row] of Object.entries(snapshot.files)) {
      const target=join(ROOT_DIR,file);
      for (let parent=dirname(target);parent!==ROOT_DIR;parent=dirname(parent)) {
        if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error("Destino com vínculo não pode ser restaurado.");
      }
      if (existsSync(target) && !lstatSync(target).isFile()) throw new Error("Destino do backup inválido.");
      undo.set(target,existsSync(target)?readFileSync(target,"utf8"):undefined);
      atomic(target,row.text);
    }
    guardianEvent("backup","restauração concluída");
  } catch(error) {
    for (const [file,text] of undo) {
      if (text===undefined) rmSync(file,{force:true}); else atomic(file,text);
    }
    guardianEvent("backup","restauração revertida após falha");
    throw error;
  } finally { rmSync(pending,{force:true}); }
}
export function scheduleBackups() {
  let nextAttempt=0;
  const tick=()=>{
    if (Date.now()<nextAttempt) return;
    nextAttempt=Date.now()+3_600_000;
    const day=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Bahia",year:"numeric",month:"2-digit",day:"2-digit"});
    const latest=listBackups()[0];
    if (latest && day.format(new Date(latest.at))===day.format(new Date())) return;
    try { createBackup(); } catch { guardianEvent("backup","backup automático falhou"); }
  };
  setTimeout(tick,15_000).unref();
  setInterval(tick,3_600_000).unref();
}
