import { identityData } from "./identity";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { DATA_DIR } from "./config";

export type DirectoryGroup = { jid: string; name: string; participants?: number };
let database: Database | undefined;

function directoryDb() {
  if (!database) {
    database = new Database(join(DATA_DIR, "control-center" + identityData + ".sqlite"));
    database.exec(`
      CREATE TABLE IF NOT EXISTS directory (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS decisions (seq INTEGER PRIMARY KEY, jid TEXT NOT NULL, at INTEGER NOT NULL, reason TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS decisions_chat ON decisions(jid, seq DESC);
    `);
  }
  return database;
}

export function readDirectory(): { at: number; rows: DirectoryGroup[] } {
  try {
    const row = directoryDb().query<{ payload: string }, []>("SELECT payload FROM directory WHERE id=1").get();
    if (row) return JSON.parse(row.payload);
  } catch {
    // A failed directory cache cannot prevent the WhatsApp session from opening.
  }
  return { at: 0, rows: [] };
}

export function saveDirectory(cache: ReturnType<typeof readDirectory>) {
  directoryDb().run("INSERT OR REPLACE INTO directory VALUES (1, ?)", [JSON.stringify(cache)]);
}

export function recordDecision(jid: string, reason: string) {
  try {
    directoryDb().run("INSERT INTO decisions (jid, at, reason) VALUES (?, ?, ?)", [jid, Date.now(), reason]);
    directoryDb().run("DELETE FROM decisions WHERE seq <= (SELECT MAX(seq)-5000 FROM decisions)");
  } catch (error) {
    console.warn("Falha ao gravar diagnóstico de conversa:", (error as Error).name);
  }
}

export function readLastActivity(jid: string) {
  return directoryDb().query<{ at: number }, [string]>(
    "SELECT at FROM decisions WHERE jid=? ORDER BY seq DESC LIMIT 1"
  ).get(jid)?.at;
}

export function readDecisions(jid: string) {
  return directoryDb().query<{ at: number; reason: string }, [string]>(
    "SELECT at, reason FROM decisions WHERE jid=? ORDER BY seq DESC LIMIT 40"
  ).all(jid);
}

export function takeConversationTurn(jid: string, limit: number | undefined, day = new Date().toISOString().slice(0, 10)) {
  if (limit === undefined) return true;
  if (limit === 0) return false;
  const db = directoryDb();
  db.exec("CREATE TABLE IF NOT EXISTS turns (jid TEXT, day TEXT, count INTEGER, PRIMARY KEY (jid, day))");
  return db.transaction(() => {
    db.run("DELETE FROM turns WHERE day < ?", [day]);
    return db.run("INSERT INTO turns VALUES (?, ?, 1) ON CONFLICT(jid, day) DO UPDATE SET count=count+1 WHERE count < ?", [jid, day, limit]).changes > 0;
  }).immediate();
}

export function groupTrigger(mode: "commands" | "mention" | "automatic" | undefined, text: string, mentioned: boolean) {
  if (mode === "mention") return mentioned;
  if (mode === "commands") return text.trim().startsWith("!");
  return true;
}
