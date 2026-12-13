import { searchDiagnostics } from "../atlas-search";
import { changeLibrarySticker, importLibrarySticker, previewLibrarySticker, stickerLibraryStatus } from "../sticker-library";
import { localStickerTest, saveStickerSettings, stickerStatus } from "../atlas-stickers.js";
import { loadIdentity, updateIdentity } from "../identity.js";
import { mediaStatus, testMediaTools } from "../atlas-vision.js";
import { searchHealth } from "../atlas-search.js";
import { guardianMetrics, guardianRestart, pauseGuardian } from "../guardian.js";
import { createBackup, listBackups, queueBackupRestore, verifyBackup } from "../guardian-backup.js";
import { detectStyleFormat, getStyleState, importStyle, inspectWhatsAppStyle, maxStyleBytes, updateStyle } from "../personality-learning.js";
import { addReminder, cancelReminder, listReminders } from "../reminders.js";
import { providerModels, providerStatus, saveProviderSettings } from "../ai-providers.js";
import { serve } from "bun";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { isAbsolute, join, relative, resolve } from "path";
import { PERSONA_CONTACTS_DIR, PERSONA_GROUPS_DIR } from "../config.js";
import { GeminiClient } from "../gemini.js";
import { apiUsage, availableFreeModels } from "../ai-policy.js";
import { imageHistory, imageQueueSnapshot } from "../imajinarium.js";
import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import { loadConfig, loadEnv, saveConfig, validGroupImageLimit, normalizeConversationPolicies } from "../config.js";
import { loadPersonaContext, personaPaths } from "../persona.js";
import { suggestPersonaFromTranscript } from "../persona-suggestions.js";
import {
  deleteChatHistoryFile,
  listMemoryLocal,
  readAllChatHistories,
  readChatHistoryRaw,
  readDebugLogEvents
} from "../storage.js";
import { getUnauthorizedCandidates, removeUnauthorizedCandidate } from "../unauthorized.js";
import {
  ackClaudeEvents,
  listPendingClaudeEvents,
  MEDIA_INBOX_DIR
} from "../claude-bridge.js";
import { WhatsAppAgent } from "../whatsapp.js";

const DEFAULT_PORT = process.env.WEB_UI_PORT ? parseInt(process.env.WEB_UI_PORT) : 4173;

function listPersonaMarkdownStemPreviews(
  dir: string
): Array<{ stem: string; preview: string }> {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => {
      const stem = f.replace(/\.md$/, "");
      const raw = readFileSync(join(dir, f), "utf-8").trim();
      const preview = raw.replace(/\s+/g, " ").slice(0, 240);
      return { stem, preview };
    })
    .sort((a, b) => a.stem.localeCompare(b.stem));
}

function readPersonaProfileFile(kind: "contact" | "group", stem: string): string {
  const safe = stem.replace(/\.md$/i, "").trim();
  const dir = kind === "contact" ? PERSONA_CONTACTS_DIR : PERSONA_GROUPS_DIR;
  const filePath = join(dir, `${safe}.md`);
  if (!existsSync(filePath)) return "";
  return readFileSync(filePath, "utf-8");
}

function writePersonaProfileFile(kind: "contact" | "group", stem: string, content: string): void {
  const safe = stem.replace(/\.md$/i, "").trim();
  if (!safe || safe.includes("..") || safe.includes("/") || safe.includes("\\")) {
    throw new Error("invalid profile stem");
  }
  const dir = kind === "contact" ? PERSONA_CONTACTS_DIR : PERSONA_GROUPS_DIR;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${safe}.md`), content, "utf-8");
}

export function startControlServer(runtime: WhatsAppAgent) {
  const secured = Boolean(loadIdentity());
  const configuredCode = process.env.ATLAS_CONTROL_CODE?.trim();
  const accessCode = configuredCode && configuredCode.length >= 24 ? configuredCode : randomBytes(24).toString("hex");
  const token = randomBytes(32).toString("hex");
  const expires = new Map<string,number>();
  let failedLogins = 0;
  let nextLogin = 0;
  const equal = (actual: string | undefined, expected: string) => {
    if (!actual || actual.length > 256) return false;
    const a = Buffer.from(actual), b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a,b);
  };
  if (secured && accessCode !== configuredCode) console.log("Código local do painel Atlas: " + accessCode);
  const server = serve({
    port: DEFAULT_PORT,
    // Local-only: the API can send WhatsApp messages (claude/send), so never expose it on the LAN.
    hostname: "127.0.0.1",
    async fetch(req: Request) {
      const url = new URL(req.url);
      const origin = req.headers.get("origin");
      if (!["localhost", "127.0.0.1"].includes(url.hostname) ||
          (origin && origin !== url.origin) || req.headers.get("sec-fetch-site") === "cross-site") {
        return Response.json({ error: "Origem fora do painel local." }, { status: 403 });
      }

      // API Routes
      if (url.pathname.startsWith("/api")) {
        const path =
          url.pathname
            .replace(/^\/api\/?/, "")
            .replace(/\/+$/, "") || "";

        const session = req.headers.get("cookie")?.split(/;\s*/u).find(item => item.startsWith("atlas_control="))?.slice("atlas_control=".length);
        const authorized = !secured || (equal(session,token) && (expires.get(token) ?? 0) > Date.now()) ||
          equal(req.headers.get("authorization")?.replace(/^Bearer /u,""),accessCode);
        if (path === "control/access") {
          if (req.method === "GET") return Response.json({authenticated:authorized}, {headers:{"Cache-Control":"no-store"}});
          if (req.method === "POST") {
            if (Date.now() < nextLogin) return Response.json({error:"Aguarde antes de tentar novamente."},{status:429});
            if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({error:"Formato inválido."},{status:400});
            let code: unknown;
            try { code = (await req.json() as { code?: unknown }).code; } catch { return Response.json({error:"Formato inválido."},{status:400}); }
            if (!authorized && (typeof code !== "string" || !equal(code.trim(),accessCode))) {
              if (++failedLogins >= 5) { nextLogin = Date.now()+60_000; failedLogins = 0; }
              return Response.json({error:"Código local inválido."},{status:403});
            }
            failedLogins = 0;
            expires.set(token,Date.now()+12*60*60_000);
            return Response.json({authenticated:true},{headers:{"Cache-Control":"no-store","Set-Cookie":"atlas_control="+token+"; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200"}});
          }
        }
        if (!authorized && path !== "guardian/health") return Response.json({error:"Entre no painel com o código exibido no terminal."},{status:403});

        const styleJid = path.startsWith("persona/learning") ? url.searchParams.get("jid") || undefined : undefined;
        if (styleJid && (!/^\d+(?:-\d+)?@(?:g\.us|lid|s\.whatsapp\.net)$/.test(styleJid) || !runtime.canLearnConversation(styleJid))) {
          return Response.json({ error: "Selecione uma conversa autorizada e ativa." }, { status: 403 });
        }
        const styleScope = styleJid ? runtime.styleScope(styleJid) : undefined;

        if (req.method === "GET") {
          switch (path) {
            case "guardian/health":
                if (!process.env.ATLAS_SUPERVISOR_ID || req.headers.get("x-atlas-supervisor") !== process.env.ATLAS_SUPERVISOR_ID) {
                  return Response.json({ error: "Indisponível." }, {status:404});
                }
                return Response.json({pid:process.pid}, {headers:{"Cache-Control":"no-store"}});
            case "multimedia":
                return Response.json(mediaStatus());
            case "search/diagnostics": return Response.json(searchDiagnostics(),{headers:{"Cache-Control":"no-store"}});
            case "stickers/library": return Response.json(stickerLibraryStatus(), {headers:{"Cache-Control":"no-store"}});
            case "stickers/preview": {
                const bytes=previewLibrarySticker(url.searchParams.get("id")??"");
                return bytes ? new Response(new Uint8Array(bytes),{headers:{"Content-Type":"image/webp","Cache-Control":"no-store"}}) :
                  Response.json({error:"Figurinha não encontrada."},{status:404});
            }
            case "stickers": return Response.json(await stickerStatus());
            case "guardian":
                return Response.json({
                  ...guardianMetrics(), multimedia: mediaStatus(), whatsapp: {
                    connected: runtime.getUiSessionSnapshot().whatsappConnected,
                    connection: runtime.getUiSessionSnapshot().whatsappConnection,
                    needsQr: runtime.getUiSessionSnapshot().whatsappNeedsQr
                  },
                  apis: apiUsage(), providers: providerStatus(), backups: listBackups(), imageQueue: imageQueueSnapshot(),
                  servicePolicies: [...searchHealth(), {id:"Imajinarium",enabled:!!process.env.IMAJINARIUM_API_KEY,limits:"Cota definida pela Imajinarium; até 6 solicitações admitidas na fila local."}]
                }, {headers:{"Cache-Control":"no-store"}});
            case "identity":
                return Response.json(await runtime.identitySnapshot(),{headers:{"Cache-Control":"no-store"}});
            case "status":
                return Response.json({
                  status: "running",
                  port: DEFAULT_PORT,
                  ...runtime.getUiSessionSnapshot(),
                });
            case "config":
                return Response.json(loadConfig());
            case "unauthorized":
                return Response.json(getUnauthorizedCandidates());
                        case "groups": {
                                const forceRefresh = url.searchParams.get("refresh") === "1";
                                try {
                                    return Response.json(await runtime.getGroups(forceRefresh));
                                } catch {
                                    return Response.json([]);
                                }
                        }
            case "directory":
                return Response.json(await runtime.getDirectory(url.searchParams.get("refresh") === "1"));
            case "directory/details": {
                const jid = url.searchParams.get("jid") ?? "";
                if (!/^\d+(?:-\d+)?@(?:g\.us|lid|s\.whatsapp\.net)$/.test(jid)) {
                    return Response.json({ error: "Identificador de conversa inválido." }, { status: 400 });
                }
                return Response.json(await runtime.getDirectoryDetails(jid));
            }
            case "chats":
                return Response.json(readAllChatHistories());
            case "logs/events": {
                const chatJid = url.searchParams.get("chatJid") ?? undefined;
                const limitRaw = url.searchParams.get("limit");
                const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
                return Response.json(readDebugLogEvents({ chatJid, limit }));
            }
            case "persona/learning":
                return Response.json({ ...getStyleState(styleScope), legacyManual: styleJid ? runtime.legacyStyleManual(styleJid) : "", diagnostics: styleJid ? runtime.recentConversationDiagnostics(styleJid) : [], brain:styleJid ? runtime.brainConversationDiagnostics(styleJid) : [] }, { headers: { "Cache-Control": "no-store" } });
            case "persona": {
                const paths = personaPaths();
                return Response.json({
                  soul: readFileSync(paths.soul, "utf-8"),
                  communicationRules: readFileSync(paths.communicationRules, "utf-8"),
                  recentMemory: readFileSync(paths.recentMemory, "utf-8")
                });
            }
            case "persona/profiles": {
                return Response.json({
                  contacts: listPersonaMarkdownStemPreviews(PERSONA_CONTACTS_DIR),
                  groups: listPersonaMarkdownStemPreviews(PERSONA_GROUPS_DIR)
                });
            }
            case "persona/profile": {
                const stem = url.searchParams.get("stem") ?? "";
                const kind = url.searchParams.get("kind") ?? "";
                if (!stem || (kind !== "contact" && kind !== "group")) {
                  return Response.json(
                    { error: "Query params stem and kind=contact|group are required" },
                    { status: 400 }
                  );
                }
                return Response.json({
                  stem,
                  kind,
                  content: readPersonaProfileFile(kind, stem)
                });
            }
            // --- Claude mediator bridge (see CLAUDE.md → "WhatsApp Mediator Protocol") ---
            case "claude/status": {
                const cfg = loadConfig();
                const snapshot = runtime.getUiSessionSnapshot();
                return Response.json({
                  mediatorEnabled: cfg.claudeMediatorEnabled,
                  mediatorExclusive: cfg.claudeMediatorExclusive,
                  mediatorChats: cfg.claudeMediatorChats,
                  connected: snapshot.whatsappConnected,
                  connection: snapshot.whatsappConnection,
                  ownJid: runtime.getOwnJid(),
                  pendingCount: listPendingClaudeEvents().length
                });
            }
            case "claude/pending":
                return Response.json(listPendingClaudeEvents());
            case "claude/chat": {
                const jid = url.searchParams.get("jid")?.trim() ?? "";
                if (!jid) {
                  return Response.json({ error: "jid query param required" }, { status: 400 });
                }
                const limitRaw = url.searchParams.get("limit");
                const limit = Math.min(
                  500,
                  Math.max(1, Number.parseInt(limitRaw ?? "50", 10) || 50)
                );
                return Response.json({ jid, messages: readChatHistoryRaw(jid).slice(-limit) });
            }
            case "claude/context": {
                // Full reply context in one call: persona rules + chat history + app memory
                // (contact scope AND owner scope). This is what mediator subagents consume.
                const jid = url.searchParams.get("jid")?.trim() ?? "";
                if (!jid) {
                  return Response.json({ error: "jid query param required" }, { status: 400 });
                }
                const senderJid = url.searchParams.get("senderJid")?.trim() || jid;
                const query = url.searchParams.get("query")?.trim() || "general";
                const historyLimit = Math.min(
                  200,
                  Math.max(5, Number.parseInt(url.searchParams.get("limit") ?? "30", 10) || 30)
                );
                const isGroup = jid.endsWith("@g.us");
                const cfg = loadConfig();
                const memoryLimit = Math.max(5, cfg.memoryTopK * 2);
                const [memories, ownerMemories] = await Promise.all([
                  runtime.retrieveMemoriesForClaude(senderJid, query, memoryLimit).catch(() => []),
                  runtime.retrieveOwnerMemoriesForClaude(query, memoryLimit).catch(() => [])
                ]);
                return Response.json({
                  jid,
                  senderJid,
                  isGroup,
                  persona: loadPersonaContext({ chatJid: jid, senderJid, isGroup }),
                  history: readChatHistoryRaw(jid).slice(-historyLimit),
                  memories,
                  ownerMemories
                });
            }
            case "claude/transcribe-media": {
                const file = url.searchParams.get("file")?.trim() ?? "";
                if (!file || file.includes("/") || file.includes("\\") || file.includes("..")) {
                  return Response.json({ error: "file must be a bare filename from data/media/" }, { status: 400 });
                }
                const mediaPath = join(MEDIA_INBOX_DIR, file);
                if (!existsSync(mediaPath)) {
                  return Response.json({ error: "file not found" }, { status: 404 });
                }
                try {
                  const env = loadEnv();
                  const { GeminiClient } = await import("../gemini.js");
                  const { transcribeAudio } = await import("../transcribe.js");
                  const gemini = new GeminiClient(env.geminiApiKey);
                  const bytes = readFileSync(mediaPath);
                  const ext = mediaPath.split(".").pop()?.toLowerCase() ?? "";
                  const mimeMap: Record<string, string> = {
                    ogg: "audio/ogg", mp3: "audio/mpeg", mp4: "audio/mp4",
                    m4a: "audio/mp4", wav: "audio/wav", webm: "audio/webm"
                  };
                  const mimeType = mimeMap[ext] ?? "audio/ogg";
                  const cfg = loadConfig();
                  let usedProvider = "unknown";
                  const transcript = await transcribeAudio(bytes as Buffer, mimeType, {
                    env,
                    gemini,
                    geminiModel: cfg.model,
                    onLog: (p) => { usedProvider = p; }
                  });
                  return Response.json({ file, mimeType, transcript, provider: usedProvider });
                } catch (err: unknown) {
                  const msg = err instanceof Error ? err.message : String(err);
                  return Response.json({ error: msg }, { status: 502 });
                }
            }
            case "claude/media": {
                const file = url.searchParams.get("file")?.trim() ?? "";
                if (!file || file.includes("/") || file.includes("\\") || file.includes("..")) {
                  return Response.json(
                    { error: "file query param must be a bare filename from data/media/" },
                    { status: 400 }
                  );
                }
                const mediaPath = join(MEDIA_INBOX_DIR, file);
                if (!existsSync(mediaPath)) {
                  return Response.json({ error: "media file not found" }, { status: 404 });
                }
                return new Response(readFileSync(mediaPath), {
                  headers: { "Content-Type": "application/octet-stream" }
                });
            }
            case "contacts":
                return Response.json(runtime.getKnownContacts(), { headers: { "Cache-Control": "no-store" } });
            case "memory/local":
                return Response.json(listMemoryLocal(), { headers: { "Cache-Control": "no-store" } });
            case "reminders":
                return Response.json(runtime.getOwnerJid() ? listReminders(runtime.getOwnerJid()) : []);
            case "ai/providers":
                return Response.json(providerStatus(), { headers: { "Cache-Control": "no-store" } });
            case "ai/models":
                try {
                  return Response.json({ models: await providerModels(url.searchParams.get("provider")) });
                } catch (error) {
                  const message = error instanceof Error && /^(?:HTTP|Chave|Configure|Provedor)/.test(error.message)
                    ? error.message : "Não foi possível consultar o provedor.";
                  return Response.json({ error: message }, { status: 502 });
                }
            case "services":
                return Response.json({
                  imajinariumConfigured: Boolean(process.env.IMAJINARIUM_API_KEY),
                  groqChatEnabled: providerStatus().providers.some((provider) => provider.id === "Groq" && provider.eligible),
                  usage: apiUsage()
                });
            case "images": {
                try {
                  const result = await imageHistory();
                  return Response.json({ data: result.data ?? [] }, { headers: { "Cache-Control": "no-store" } });
                } catch (error) {
                  return Response.json({ error: error instanceof Error ? error.message : "Falha ao consultar imagens." }, { status: 502 });
                }
            }
            case "models": {
                try {
                  const env = loadEnv();
                  const models = await availableFreeModels(env.geminiApiKey, true);
                  return Response.json({
                    models,
                    currentModel: loadConfig().model
                  });
                } catch (err: unknown) {
                  const message = err instanceof Error ? err.message : String(err);
                  return Response.json({ error: message }, { status: 502 });
                }
            }
          }
        }

        if (req.method === "DELETE") {
          try {
            if (path === "chats") {
              const jid = url.searchParams.get("jid")?.trim() ?? "";
              if (!jid) {
                return Response.json({ error: "jid required" }, { status: 400 });
              }
              try {
                const removed = deleteChatHistoryFile(jid);
                return Response.json({ success: true, removed });
              } catch (unlinkErr: unknown) {
                const message = unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr);
                return Response.json(
                  { success: false, error: `Could not remove chat file: ${message}` },
                  { status: 500 }
                );
              }
            }
          } catch (err: unknown) {
            return Response.json(
              { success: false, error: err instanceof Error ? err.message : String(err) },
              { status: 500 }
            );
          }
        }

        if (req.method === "POST" && path === "persona/learning/import") {
          const format = url.searchParams.get("format");
          if (format !== "auto" && format !== "json" && format !== "text" && format !== "whatsapp") return Response.json({ error: "Formato inválido." }, { status: 400 });
          if (Number(req.headers.get("content-length")) > maxStyleBytes) return Response.json({ error: "Arquivo maior que 20 MB." }, { status: 413 });
          if (url.searchParams.get("authorized") !== "1" && (styleJid || format === "whatsapp")) {
            return Response.json({ error: "Confirme que há autorização para analisar esta conversa." }, { status: 400 });
          }
          const reader = req.body?.getReader();
          if (!reader) return Response.json({ error: "Conteúdo vazio." }, { status: 400 });
          const decoder = new TextDecoder();
          const parts: string[] = [];
          let size = 0;
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              size += value.byteLength;
              if (size > maxStyleBytes) {
                await reader.cancel();
                return Response.json({ error: "Arquivo maior que 20 MB." }, { status: 413 });
              }
              parts.push(decoder.decode(value, { stream: true }));
            }
            parts.push(decoder.decode());
            const text = parts.join("");
            const detected = detectStyleFormat(text, format);
            const inspect = url.searchParams.get("inspect") === "1";
            const headers = { "Cache-Control": "no-store" };
            const options = { botName: loadConfig().botName,
              history: styleJid && detected === "whatsapp" ? readChatHistoryRaw(styleJid) : undefined };
            if (detected === "whatsapp" && url.searchParams.get("authorized") !== "1") {
              return Response.json({ error: "Confirme que há autorização para analisar esta conversa." }, { status: 400 });
            }
            if (inspect) return Response.json({ format: detected,
              ...(detected === "whatsapp" ? inspectWhatsAppStyle(text, options) : {}) }, { headers });
            let authors: string | number[] = decodeURIComponent(req.headers.get("x-atlas-style-author") ?? "");
            if (detected === "whatsapp") {
              if (!styleScope) return Response.json({ error: "Escolha na central o grupo ou contato autorizado que receberá a proposta." }, { status: 400 });
              const picked = req.headers.get("x-atlas-style-participants");
              if (picked) {

                if (!/^\d+(?:,\d+)*$/u.test(picked)) throw new Error("Escolha participantes válidos na prévia.");
                authors = picked.split(",").map(Number);
              }
            }
            return Response.json(importStyle(text, detected, url.searchParams.get("append") === "1", styleScope, authors, options), { headers: { "Cache-Control": "no-store" } });
          } catch (error) {
            const message = error instanceof Error && /^(?:Inclua|Use conteúdo|O arquivo JSON|Escolha|O TXT|Os participantes)/.test(error.message)
              ? error.message : "Não foi possível analisar o conteúdo localmente.";
            return Response.json({ error: message }, { status: 400 });
          }
        }

        if (req.method === "POST") {
            try {
                if (path === "stickers/library/import") {
                    const limit=4*1024*1024;
                    if (Number(req.headers.get("content-length")??0)>limit) return Response.json({error:"Arquivo acima do limite de 4 MiB."},{status:413});
                    const reader=req.body?.getReader();
                    const chunks:Uint8Array[]=[];
                    let size=0;
                    if(reader) while(true) {
                        const {done,value}=await reader.read();
                        if(done) break;
                        size+=value.byteLength;
                        if(size>limit) {await reader.cancel();return Response.json({error:"Arquivo acima do limite de 4 MiB."},{status:413});}
                        chunks.push(value);
                    }
                    try {
                        const id=await importLibrarySticker(Buffer.concat(chunks,size),url.searchParams.get("name")??"",url.searchParams.get("category"),req.headers.get("content-type")??"");
                        return Response.json({id},{status:201});
                    } catch(error) {return Response.json({error:error instanceof Error && error.name!=="ToolError" ? error.message : "Não consegui importar essa figurinha."},{status:400});}
                }
                const raw = await req.text();
                let body: Record<string, unknown> = {};
                if (raw.trim()) {
                  const parsed = JSON.parse(raw) as unknown;
                  body =
                    parsed && typeof parsed === "object" && !Array.isArray(parsed)
                      ? (parsed as Record<string, unknown>)
                      : {};
                }
                switch (path) {
                    case "imajinarium/key": {
                        const key = typeof body.key === "string" ? body.key.trim() : "";
                        if (!/^imj_sk_[A-Za-z0-9_-]{16,200}$/.test(key)) {
                          return Response.json({ error: "Formato de chave inválido." }, { status: 400 });
                        }
                        const file = resolve(".env");
                        const temp = file + "." + randomUUID() + ".tmp";
                        const original = existsSync(file) ? readFileSync(file, "utf8") : "";
                        const assignment = "IMAJINARIUM_API_KEY=" + key;
                        const existing = /^[ \t]*(?:export[ \t]+)?IMAJINARIUM_API_KEY[ \t]*=[^\r\n]*/gm;
                        let replaced = false;
                        const updated = original.replace(existing, () => {
                          if (replaced) return "";
                          replaced = true;
                          return assignment;
                        });
                        try {
                          writeFileSync(temp, replaced ? updated : updated + "\n" + assignment + "\n", { mode: 0o600, flag: "wx" });
                          renameSync(temp, file);
                        } finally {
                          rmSync(temp, { force: true });
                        }
                        process.env.IMAJINARIUM_API_KEY = key;
                        return Response.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
                    }
                    case "ai/providers":
                        saveProviderSettings(body);
                        return Response.json(providerStatus());
                    case "reminders": {
                        const ownerJid = runtime.getOwnerJid();
                        if (!ownerJid) return Response.json({ error: "O proprietário ainda não foi identificado." }, { status: 409 });
                        if (typeof body.cancel === "string") {
                          return Response.json({ cancelled: cancelReminder(body.cancel, ownerJid) });
                        }
                        const text = typeof body.text === "string" ? body.text.trim() : "";
                        const due = typeof body.dueAt === "string" ? Date.parse(body.dueAt) : NaN;
                        if (!text || text.length > 500 || !Number.isFinite(due) || due <= Date.now()) {
                          return Response.json({ error: "Informe uma descrição válida e um horário futuro." }, { status: 400 });
                        }
                        return Response.json(addReminder({ ownerJid, text, dueAtISO: new Date(due).toISOString(), targetJid: ownerJid }), { status: 201 });
                    }
                    case "stickers/library":
                        try {
                            changeLibrarySticker(String(body.id??""),body.action,body.name,body.category);
                            return Response.json(stickerLibraryStatus());
                        } catch(error) {return Response.json({error:error instanceof Error ? error.message : "Não consegui alterar a figurinha."},{status:400});}
                    case "stickers":
                        try { return Response.json({settings:saveStickerSettings(body)}); }
                        catch (error) { return Response.json({error:error instanceof Error ? error.message : "Configuração inválida."},{status:400}); }
                    case "stickers/test":
                        try { return Response.json(await localStickerTest()); }
                        catch { return Response.json({error:"O teste local falhou. Confira o FFmpeg e aguarde a fila terminar."},{status:503}); }
                    case "multimedia":
                return Response.json(mediaStatus());
            case "guardian": {
                        if (body.action === "pause" && typeof body.paused === "boolean") pauseGuardian(body.paused);
                        else if (body.action === "backup") return Response.json(createBackup(), {status:201});
                        else if (body.action === "verify" && typeof body.id === "string") {
                          const snapshot = verifyBackup(body.id);
                          return Response.json({ integrity:"verified", files:Object.keys(snapshot.files).length });
                        }
                        else if (body.action === "restart" && body.confirm === "REINICIAR") guardianRestart();
                        else if (body.action === "restore" && body.confirm === "RESTAURAR" && typeof body.id === "string") queueBackupRestore(body.id);
                        else return Response.json({ error: "Ação inválida ou confirmação ausente." }, {status:400});
                        return Response.json({success:true});
                    }
                    case "emergency": {
                        if (typeof body.paused !== "boolean") return Response.json({ error: "Estado inválido." }, { status: 400 });
                        const config = { ...loadConfig(), emergencyPause: body.paused };
                        saveConfig(config);
                        runtime.updateConfig(config);
                        return Response.json({ paused: config.emergencyPause });
                    }
                    case "config": {
                        for (const key of ["groupImageLimitPerParticipant", "groupImageLimitPerGroup"]) {
                          if (body[key] !== undefined && !validGroupImageLimit(body[key])) {
                            return Response.json({ error: "O limite de imagens deve ser um número inteiro de 0 a 100." }, { status: 400 });
                          }
                        }
                        const current = loadConfig();
                        if (body.model !== undefined && body.model !== current.model) {
                          const models = await availableFreeModels(loadEnv().geminiApiKey);
                          if (!models.some(({ id }) => id === body.model)) {
                            return Response.json({ error: "Selecione um modelo disponível do plano gratuito." }, { status: 400 });
                          }
                        }
                        const newConfig = { ...current, ...body, emergencyPause: current.emergencyPause,
                          conversationPolicies: normalizeConversationPolicies(body.conversationPolicies ?? current.conversationPolicies),
                          conversationDefaults: normalizeConversationPolicies({ "0@g.us": body.conversationDefaults ?? current.conversationDefaults })["0@g.us"] ?? {}
                        };
                        saveConfig(newConfig);
                        runtime.updateConfig(newConfig);
                        return Response.json({ success: true, config: newConfig });
                    }
                    case "unauthorized/resolve": {
                        const jid = typeof body.jid === "string" ? body.jid : "";
                        const action = typeof body.action === "string" ? body.action : "";
                        const listType = typeof body.listType === "string" ? body.listType : "";
                        if (action === "allow") {
                            const config = loadConfig();
                            if (listType === "direct") {
                                if (!config.allowedDirectJids.includes(jid)) config.allowedDirectJids.push(jid);
                            } else {
                                if (!config.allowedGroupJids.includes(jid)) config.allowedGroupJids.push(jid);
                            }
                            saveConfig(config);
                            runtime.updateConfig(config);
                        }
                        removeUnauthorizedCandidate(jid);
                        return Response.json({ success: true });
                    }
                    case "identity": {
                      return Response.json(updateIdentity(body.mode,body.administrators));
                    }
                    case "identity/qr": {
                      await runtime.newBusinessQr();
                      return Response.json({success:true});
                    }
                    case "session/repair": {
                        await runtime.repairSession();
                        return Response.json({ success: true });
                    }
                    case "session/relink": {
                      const fullReset = body.fullReset === true;
                      if (fullReset) {
                        await runtime.factoryResetAndReconnect();
                      } else {
                        await runtime.resetAuthFolderAndReconnect();
                      }
                      return Response.json({ success: true });
                    }
                    case "session/full-reset": {
                      await runtime.factoryResetAndReconnect();
                      return Response.json({ success: true });
                    }
                    case "persona/learning":
                        return Response.json(updateStyle(body, styleScope, styleJid ? runtime.legacyStyleManual(styleJid) : undefined), { headers: { "Cache-Control": "no-store" } });
                    case "multimedia/test": {
                        try { return Response.json(await testMediaTools()); }
                        catch { return Response.json({ error: "O teste de OCR não concluiu. Confira se as dependências locais estão instaladas e tente novamente." }, { status: 503 }); }
                    }
                    case "persona/learning/simulate": {
                        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
                        if (!prompt || prompt.length > 4000) return Response.json({ error: "Escreva uma mensagem de até 4.000 caracteres." }, { status: 400 });
                        try {
                          return Response.json(await runtime.simulatePersonality(prompt, styleJid, body.draft === true, body.context === true), { headers: { "Cache-Control": "no-store" } });
                        } catch {
                          return Response.json({ error: "A simulação não pôde ser concluída. Verifique a proposta e a disponibilidade dos provedores." }, { status: 503 });
                        }
                    }
                    case "persona": {
                        const paths = personaPaths();
                        if (typeof body.soul === "string") writeFileSync(paths.soul, body.soul, "utf-8");
                        if (typeof body.communicationRules === "string")
                          writeFileSync(paths.communicationRules, body.communicationRules, "utf-8");
                        if (typeof body.recentMemory === "string")
                          writeFileSync(paths.recentMemory, body.recentMemory, "utf-8");
                        return Response.json({ success: true });
                    }
                    case "chats/delete": {
                        const jid = typeof body.jid === "string" ? body.jid.trim() : "";
                        if (!jid) {
                          return Response.json({ error: "jid required" }, { status: 400 });
                        }
                        try {
                          const removed = deleteChatHistoryFile(jid);
                          return Response.json({ success: true, removed });
                        } catch (unlinkErr: unknown) {
                          const message = unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr);
                          return Response.json(
                            { success: false, error: `Could not remove chat file: ${message}` },
                            { status: 500 }
                          );
                        }
                    }
                    case "persona/profile": {
                        const kind = body.kind;
                        const stem = body.stem;
                        if (kind !== "contact" && kind !== "group") {
                          return Response.json({ error: "kind must be contact or group" }, { status: 400 });
                        }
                        if (typeof stem !== "string" || !stem.trim()) {
                          return Response.json({ error: "stem required" }, { status: 400 });
                        }
                        writePersonaProfileFile(
                          kind,
                          stem,
                          typeof body.content === "string" ? body.content : ""
                        );
                        return Response.json({ success: true });
                    }
                    // --- Claude mediator bridge ---
                    case "claude/send": {
                        const to = typeof body.to === "string" ? body.to.trim() : "";
                        const text = typeof body.text === "string" ? body.text : "";
                        if (!to || !text.trim()) {
                          return Response.json(
                            { error: "body must include 'to' (jid or phone) and 'text'" },
                            { status: 400 }
                          );
                        }
                        const sent = await runtime.sendMediatedText(to, text);
                        return Response.json({ success: true, ...sent });
                    }
                    case "claude/send-file": {
                        const to = typeof body.to === "string" ? body.to.trim() : "";
                        const filePath = typeof body.path === "string" ? body.path.trim() : "";
                        if (!to || !filePath) {
                          return Response.json(
                            { error: "body must include 'to' and 'path' (absolute local file path)" },
                            { status: 400 }
                          );
                        }
                        if (!existsSync(filePath)) {
                          return Response.json({ error: "file not found" }, { status: 404 });
                        }
                        const sentFile = await runtime.sendMediatedFile({
                          to,
                          absolutePath: filePath,
                          fileName: typeof body.fileName === "string" ? body.fileName : undefined,
                          caption: typeof body.caption === "string" ? body.caption : undefined
                        });
                        return Response.json({ success: true, ...sentFile });
                    }
                    case "claude/ack": {
                        const ids = Array.isArray(body.ids)
                          ? body.ids.filter((id): id is string => typeof id === "string")
                          : [];
                        if (ids.length === 0) {
                          return Response.json(
                            { error: "body must include non-empty string array 'ids'" },
                            { status: 400 }
                          );
                        }
                        const acked = ackClaudeEvents(ids);
                        return Response.json({
                          success: true,
                          acked,
                          pendingCount: listPendingClaudeEvents().length
                        });
                    }
                    case "persona/suggest-from-chat": {
                        if (body.allowExternal !== true) return Response.json({ error: "Autorize o envio do texto aos provedores de IA antes de gerar a sugestão." }, { status: 400 });
                        const env = loadEnv();
                        if (!env.geminiApiKey) {
                          return Response.json({ error: "GOOGLE_GENERATIVE_AI_API_KEY not set" }, { status: 503 });
                        }
                        const cfg = loadConfig();
                        const transcript = typeof body.transcript === "string" ? body.transcript : "";
                        const target = body.target as string | undefined;
                        const map = {
                          soul: "soul" as const,
                          communicationRules: "communicationRules" as const,
                          recentMemory: "recentMemory" as const
                        };
                        const t =
                          target === "communicationRules" || target === "recentMemory" || target === "soul"
                            ? map[target]
                            : "recentMemory";
                        const currentSoul = typeof body.currentSoul === "string" ? body.currentSoul : "";
                        const currentRules =
                          typeof body.currentCommunicationRules === "string"
                            ? body.currentCommunicationRules
                            : "";
                        const currentRecent =
                          typeof body.currentRecentMemory === "string" ? body.currentRecentMemory : "";
                        const currentSection =
                          t === "soul" ? currentSoul : t === "communicationRules" ? currentRules : currentRecent;

                        const client = new GeminiClient(env.geminiApiKey);
                        const suggestion = await suggestPersonaFromTranscript(client, cfg.model, {
                          transcript,
                          target: t,
                          currentSection
                        });
                        return Response.json({ suggestion });
                    }
                    default:
                        return Response.json(
                            { error: "Unknown POST route", path },
                            { status: 404 }
                        );
                }
            } catch (err: any) {
                return Response.json({ success: false, error: String(err) }, { status: 400 });
            }
        }

        return Response.json({ error: "Rota da API não encontrada." }, { status: 404 });
      }

      // Serve UI builds (fallback to index.html for SPA)
      const distDir = resolve(process.cwd(), "web-ui", "dist");
      const filePath = resolve(distDir, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
      const assetPath = relative(distDir, filePath);
      if (!assetPath || assetPath.startsWith("..") || isAbsolute(assetPath)) return new Response("Não encontrado", { status: 404 });

      const staticContentType = (target: string): string => {
        if (target.endsWith(".js")) return "application/javascript";
        if (target.endsWith(".css")) return "text/css";
        if (target.endsWith(".html")) return "text/html";
        if (target.endsWith(".svg")) return "image/svg+xml";
        if (target.endsWith(".png")) return "image/png";
        if (target.endsWith(".ico")) return "image/x-icon";
        if (target.endsWith(".woff2")) return "font/woff2";
        if (target.endsWith(".woff")) return "font/woff";
        if (target.endsWith(".json")) return "application/json";
        return "text/plain";
      };

      try {
        const fileData = readFileSync(filePath);
        const contentType = staticContentType(filePath);
        return new Response(fileData, {
          headers: {
            "Content-Type": contentType,
            // index.html must never be cached — its hashed asset refs go stale after rebuilds
            // (a cached old index.html requesting missing assets renders a blank page).
            "Cache-Control": contentType === "text/html" ? "no-cache" : "public, max-age=31536000, immutable"
          }
        });
      } catch (e) {
        // Hashed assets must 404 when missing — serving the SPA fallback here makes the
        // browser execute HTML as a JS module and the page silently renders blank.
        if (url.pathname.startsWith("/assets/")) {
          return new Response("Not Found", { status: 404 });
        }
        // Fallback for SPA routes (/dashboard, /actions, ...)
        try {
            const indexData = readFileSync(resolve(distDir, "index.html"));
            return new Response(indexData, {
              headers: { "Content-Type": "text/html", "Cache-Control": "no-cache" }
            });
        } catch(fallbackErr) {
            return new Response("Web UI not built. Run `bun run ui:build`.", { status: 404 });
        }
      }
    }
  });

  console.log(`[Talky Web UI] Started on http://localhost:${server.port}`);
  return server;
}
