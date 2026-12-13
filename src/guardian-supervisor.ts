import { createConnection } from "node:net";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, ensureRuntimeDirs, loadConfig, loadEnv } from "./config";
import { acquireProcessLock } from "./lock";
import { guardianBackoff, guardianEvent } from "./guardian";

ensureRuntimeDirs();
loadEnv();
const release = acquireProcessLock(join(DATA_DIR,"guardian.lock"));
const port = Number(process.env.WEB_UI_PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("WEB_UI_PORT inválida.");
const runId = crypto.randomUUID();
const intent = join(DATA_DIR,"guardian-restart-" + runId);
let stopping = false;
let child: ReturnType<typeof Bun.spawn> | undefined;
const stop = () => { stopping = true; child?.kill("SIGTERM"); };
process.prependListener("SIGINT", stop);
process.prependListener("SIGTERM", stop);
function occupied() {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(800);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("timeout", () => { socket.destroy(); resolve(true); });
    socket.once("error", (e: NodeJS.ErrnoException) => { socket.destroy(); resolve(e.code !== "ECONNREFUSED"); });
  });
}
try {
  let restarts = 0;
  while (!stopping) {
    try { loadConfig(); } catch {
      guardianEvent("supervisor","configuração inválida");
      console.error("Guardian: corrija o config.yaml antes de iniciar.");
      break;
    }
    if (await occupied()) {
      guardianEvent("supervisor","porta ocupada",port);
      console.error("Guardian: a porta " + port + " está ocupada. Nenhum processo foi encerrado.");
      break;
    }
    child = Bun.spawn([process.execPath,"run","src/cli.ts","start"], {
      env: { ...process.env, ATLAS_SUPERVISOR_ID:runId, ATLAS_RESTART_INTENT:intent },
      stdin:"inherit",stdout:"inherit",stderr:"inherit"
    });
    const current = child;
    const begin = Date.now();
    let missed = 0;
    let heartbeatKill = false;
    let monitoring = false;
    const timer = setInterval(async () => {
      if (stopping || monitoring || current.exitCode !== null || Date.now()-begin < 30_000) return;
      monitoring = true;
      try {
        const check = await fetch("http://127.0.0.1:"+port+"/api/guardian/health", {
          headers: { "x-atlas-supervisor":runId }, redirect:"error", signal:AbortSignal.timeout(2500)
        });
        const data = check.ok ? await check.json() as {pid?: number} : undefined;
        if (data?.pid !== current.pid) throw new Error("invalid child");
        missed=0;
        if (Date.now()-begin > 600_000) restarts=0;
      } catch {
        if (++missed >= 3 && !stopping && current.exitCode === null) {
          heartbeatKill = true;
          guardianEvent("supervisor","filho sem resposta; encerrando apenas o Atlas iniciado por este supervisor");
          current.kill("SIGKILL");
        }
      } finally { monitoring=false; }
    }, 5000);
    const exit = await current.exited;
    clearInterval(timer);
    child = undefined;
    if (stopping || [0,130,143].includes(exit)) break;
    let requested = false;
    try { requested = exit === 75 && readFileSync(intent,"utf8") === runId; } catch {}
    rmSync(intent,{force:true});
    if (!requested && restarts >= 5) {
      guardianEvent("supervisor","limite de reinicializações atingido",exit);
      break;
    }
    guardianEvent("supervisor",requested ? "reinicialização manual" : heartbeatKill ? "reinicialização após timeout" : "reinicialização após saída inesperada",exit);
    await Bun.sleep(requested ? 500 : guardianBackoff(restarts++));
  }
} finally {
  rmSync(intent,{force:true});
  release();
}
