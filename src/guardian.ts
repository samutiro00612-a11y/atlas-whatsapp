import { appendFileSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";

const journal = join(DATA_DIR, "guardian-events.jsonl");
const started = Date.now();
const activeSince = new Map<string, Set<{at:number}>>();
const tasks = new Map<string,{ active: number; completed: number; failed: number; oldest?: number; lastMs?: number }>();
let lastUpsert: number | undefined;
let socketIntake: {
  generation: number;
  version: string;
  pendingNotificationsReceived: boolean;
  live: number;
  offline: number;
  lastLiveAt?: number;
  lastLiveTrace?: string;
  lastLiveBuffered?: boolean;
} | undefined;
let received = 0;
let routed = 0;
let paused = false;
let restartPending = false;
let cpuAt = performance.now();
let cpuBase = process.cpuUsage();

export function guardianEvent(category: string, event: string, code?: number | string) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(journal, JSON.stringify({ at: new Date().toISOString(), category, event, code }) + "\n", "utf8");
  } catch { /* Diagnostics must not stop the application. */ }
}

export function guardianEvents() {
  try { return readFileSync(journal, "utf8").trim().split("\n").filter(Boolean).slice(-100).reverse().map(line => JSON.parse(line)); }
  catch { return []; }
}
export function recordUpsert(count: number, accepted: number) {
  lastUpsert = Date.now();
  received += count;
  routed += accepted;
}
export function beginSocketIntake(generation: number, version: string) {
  socketIntake = { generation, version, pendingNotificationsReceived: false, live: 0, offline: 0 };
}
export function recordSocketMessage(generation: number, offline: boolean, buffering: boolean, trace: string | undefined) {
  if (!socketIntake || socketIntake.generation !== generation) return;
  if (offline) {
    socketIntake.offline++;
    return;
  }
  socketIntake.live++;
  socketIntake.lastLiveAt = Date.now();
  socketIntake.lastLiveTrace = trace;
  socketIntake.lastLiveBuffered = buffering;
}
export function recordSocketPendingNotifications(generation: number) {
  if (socketIntake?.generation === generation) socketIntake.pendingNotificationsReceived = true;
}
export const guardianPaused = () => paused;
export function pauseGuardian(value: boolean) {
  if (!value && restartPending) throw new Error("Há uma reinicialização pendente.");
  paused = value;
  guardianEvent("tarefas", value ? "admissão pausada" : "admissão reativada");
}
export async function guardianTask<T>(kind: string, action: () => Promise<T>) {
  const row = tasks.get(kind) ?? { active: 0, completed: 0, failed: 0 };
  tasks.set(kind,row);
  const begin = Date.now();
  const stamp = {at:begin};
  const running = activeSince.get(kind) ?? new Set<{at:number}>();
  activeSince.set(kind,running);
  running.add(stamp);
  row.oldest = running.values().next().value?.at;
  row.active++;
  try {
    const result = await action();
    row.completed++;
    return result;
  } catch (error) {
    row.failed++;
    guardianEvent(kind,"tarefa falhou");
    throw error;
  } finally {
    row.active--;
    running.delete(stamp);
    row.oldest = running.values().next().value?.at;
    row.lastMs = Date.now() - begin;
  }
}
export function guardianMetrics() {
  const sample = process.cpuUsage();
  const now = performance.now();
  const cpu = now - cpuAt >= 250 ? Math.max(0, (sample.user + sample.system - cpuBase.user - cpuBase.system) / ((now-cpuAt)*10)) : null;
  if (cpu !== null) { cpuAt = now; cpuBase = sample; }
  let disk: { available: number; total: number } | null = null;
  try {
    const d = statfsSync(DATA_DIR);
    disk = { available: d.bavail*d.bsize, total: d.blocks*d.bsize };
  } catch { /* This filesystem may not support statfs. */ }
  return {
    pid: process.pid, supervised: !!process.env.ATLAS_SUPERVISOR_ID, uptimeSeconds: Math.floor((Date.now()-started)/1000),
    ramBytes: process.memoryUsage().rss, cpuPercentOfCore: cpu, disk, paused,
    intake: { lastUpsert, received, routed, socket: socketIntake }, tasks: Object.fromEntries(tasks), events: guardianEvents()
  };
}
export function guardianRestart(onCancel?: () => void) {
  const id = process.env.ATLAS_SUPERVISOR_ID;
  const intent = process.env.ATLAS_RESTART_INTENT;
  if (!id || !intent) throw new Error("Inicie com bun run start:guardian para reiniciar pelo Guardian.");
  if (restartPending) throw new Error("Já há uma reinicialização pendente.");
  const previousPause = paused;
  restartPending = true;
  paused = true;
  const deadline = Date.now()+30_000;
  guardianEvent("processo","reinicialização solicitada; aguardando tarefas ativas");
  const drain = setInterval(() => {
    const busy = [...tasks.values()].some(task=>task.active);
    if (busy && Date.now()<deadline) return;
    clearInterval(drain);
    try {
      if (busy) throw new Error("active tasks");
      writeFileSync(intent,id,"utf8");
      process.exit(75);
    } catch {
      restartPending=false;
      paused=previousPause;
      try { onCancel?.(); } catch { /* No further mutation on cancellation. */ }
      guardianEvent("processo","reinicialização cancelada: tarefas ativas ou marcador indisponível");
    }
  },500);
}

export function guardianBackoff(attempt: number, ceiling = 60_000) {
  return Math.min(ceiling, 1500 * 2 ** Math.min(attempt, 8));
}
