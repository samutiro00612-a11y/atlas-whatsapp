import { inspectWebp } from "./stickers/webp";
import { availableStickers, chooseStickers, explicitLibrarySticker, learnSticker, parseStickerAction, previewLibrarySticker, requestedStickerCategory, stickerInterval, stickerLibraryError } from "./sticker-library";
import { buildBrainInput, comparable, conversationalReference, emptyBrainContext } from "./atlas-brain";
import { cancelSticker, convertSticker, countSticker, naturalSticker, queueSticker, stickerActive, stickerInputLimit, stickerOperation } from "./atlas-stickers";
import { ConversionError } from "./stickers/ffmpeg";
import { installSoundStickerDecoder, sendSoundSticker, stickerAudio } from "./stickers/sound-sticker";
import { conversationRules, hideWhatsAppIds, normalizeCasual, readableParticipant } from "./conversation-language";
import { assessBusinessPhone, businessSession, loadIdentity, phoneAliases } from "./identity";
import { directAddress, naturalHelp, naturalIntent, semanticChoice, tools } from "./atlas-natural";
import { formatWhatsApp } from "./message-studio";
import { cancelMedia, mediaTaskActive, rememberedMediaKind, hasRememberedMedia, isVisionMedia, mediaKey, mediaLimit, mediaMode, rememberMedia, runMedia } from "./atlas-vision";
import { createHash } from "node:crypto";
import { groupTrigger, readDecisions, readDirectory, readLastActivity, recordDecision, saveDirectory, takeConversationTurn, type DirectoryGroup } from "./control-center";
import { beginSocketIntake, guardianBackoff, guardianEvent, guardianMetrics, guardianPaused, pauseGuardian, guardianRestart, guardianTask, recordSocketMessage, recordSocketPendingNotifications, recordUpsert } from "./guardian";
import { createBackup } from "./guardian-backup";
import { apiUsage, withRequestTrace } from "./ai-policy";
import { searchIntent, type SearchIntent } from "./atlas-search";
import { runSearchPanel } from "./search-panel";
import { imageLog, imageNetworkCode, imageTrace } from "./image-studio-log";
import { communicationStyle, getStyleState, observePersonalStyle } from "./personality-learning";
import { groupHelp, parseGroupCommand, reserveGroupImage } from "./group-commands";
import { imageEditingIntent, imageIntent } from "./imajinarium";
import { panelOperation, runImageStudio } from "./image-studio";
import makeWASocket, {
  DisconnectReason,
  getContentType,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  generateMessageIDV2,
  normalizeMessageContent,
  jidNormalizedUser,
  useMultiFileAuthState,
  type BaileysEventMap
} from "baileys";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import pino from "pino";
import qrcode from "qrcode-terminal";
import { recordUnauthorized } from "./unauthorized";
import {
  enqueueClaudeEvent,
  maybeSpawnClaudeTrigger,
  saveIncomingMediaToDisk,
  type ClaudeBridgeEvent,
  type ClaudeBridgeMedia
} from "./claude-bridge";
import {
  AUTH_DIR,
  DATA_DIR,
  loadConfig,
  resetTalkyRuntimeState,
  resetWhatsAppAuth
} from "./config";
import { closeMemoryDb } from "./memory-db";
import type {
  AppConfig,
  AppEnv,
  IncomingContext,
  MemoryItem,
  MessageRecord
} from "./types";
import {
  appendChatHistory,
  appendDecisionLog,
  listKnownDirectChatJidsFromLocal,
  searchMemoryLocal,
  readChatHistoryRaw,
  readRecentChatHistory,
  readRecentOutgoingMessages,
  readRecentSenderMessages
} from "./storage";
import { MemoryService } from "./memory";
import {
  GeminiClient,
  type GeminiConversationPart,
  type GeminiConversationContent,
  type GeminiTextPart
} from "./gemini";
import { KlipyClient } from "./klipy";
import { decideReply } from "./decision";
import { buildReplySystemPrompt } from "./prompts";
import {
  appendExtractedFactToContactProfile,
  ensureContactProfile,
  ensureGroupProfile,
  ensurePersonaScaffold,
  loadPersonaContext
} from "./persona";
import { classifyMessageForMemory } from "./memory-extraction";
import { buildToolDeclarations, executeToolCall, type ToolRuntimeContext } from "./tool-executor";
import { appendToolActionLog } from "./tools";
import { compactText, randomBetween, sleep } from "./utils";
import { createEmbeddingProvider, type EmbeddingProvider } from "./embeddings";
import { Summarizer } from "./summarizer";
import { SelfChatAssistant } from "./self-chat";
import { normalizeJidInput } from "./jid";
import { transcribeAudio } from "./transcribe";
import { lidDigitsForPhone, phoneDigitsForLid } from "./lid-map";
import { Scheduler } from "./scheduler";
import { VoiceboxClient } from "./voice/voicebox-client";
import {
  installConsoleNoiseFilter,
  wrapLoggerWithNoiseFilter,
  type NoiseLogger
} from "./log-noise-filter";

installConsoleNoiseFilter();

type BaileysMessage = any;
type BaileysSocket = any;

const KNOWN_LIBSIGNAL_CONSOLE_NOISE: RegExp[] = [
  /^closing stale open session for new outgoing prekey bundle\b/i,
  /^closing open session for new outgoing prekey bundle\b/i,
  /^closing open session in favor of incoming prekey bundle\b/i,
  /^closing session\b/i,
  /^removing old closed session\b/i
];

let consoleNoiseFilterInstalled = false;

function normalizeConsoleArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  if (arg === null || arg === undefined) return "";
  if (typeof arg === "object") {
    return (arg as { constructor?: { name?: string } }).constructor?.name ?? "";
  }
  return String(arg);
}

function shouldSuppressKnownLibsignalConsoleNoise(args: unknown[]): boolean {
  const normalized = args
    .map((arg) => normalizeConsoleArg(arg))
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0);
  if (normalized.length === 0) return false;

  for (const part of normalized) {
    if (KNOWN_LIBSIGNAL_CONSOLE_NOISE.some((pattern) => pattern.test(part))) {
      return true;
    }
  }

  const combined = normalized.join(" ").replace(/\s+/g, " ").trim();
  return KNOWN_LIBSIGNAL_CONSOLE_NOISE.some((pattern) => pattern.test(combined));
}

function installKnownConsoleNoiseFilter(): void {
  if (consoleNoiseFilterInstalled) return;
  consoleNoiseFilterInstalled = true;

  const wrap = (original: (...args: unknown[]) => void) => {
    return (...args: unknown[]) => {
      if (shouldSuppressKnownLibsignalConsoleNoise(args)) return;
      original(...args);
    };
  };

  console.log = wrap(console.log.bind(console));
  console.info = wrap(console.info.bind(console));
  console.debug = wrap(console.debug.bind(console));
  console.trace = wrap(console.trace.bind(console));
  console.warn = wrap(console.warn.bind(console));
  console.error = wrap(console.error.bind(console));
}

installKnownConsoleNoiseFilter();

const ANSI_RESET = "\u001b[0m";
const ANSI_DIM = "\u001b[90m";
const ANSI_AI = "\u001b[36m";
const ANSI_ME = "\u001b[32m";
const ACTOR_COLORS = [
  "\u001b[38;5;39m",
  "\u001b[38;5;45m",
  "\u001b[38;5;81m",
  "\u001b[38;5;111m",
  "\u001b[38;5;149m",
  "\u001b[38;5;208m",
  "\u001b[38;5;214m",
  "\u001b[38;5;177m"
];
const DEFAULT_GEMINI_TTS_MODEL = "gemini-2.5-flash-preview-tts";
const GEMINI_TTS_VOICES = [
  "Zephyr",
  "Puck",
  "Charon",
  "Kore",
  "Fenrir",
  "Leda",
  "Orus",
  "Aoede",
  "Callirrhoe",
  "Autonoe",
  "Enceladus",
  "Iapetus",
  "Umbriel",
  "Algieba",
  "Despina",
  "Erinome",
  "Algenib",
  "Rasalgethi",
  "Laomedeia",
  "Achernar",
  "Alnilam",
  "Schedar",
  "Gacrux",
  "Pulcherrima",
  "Achird",
  "Zubenelgenubi",
  "Vindemiatrix",
  "Sadachbia",
  "Sadaltager",
  "Sulafat"
] as const;
const GEMINI_TTS_VOICE_LOOKUP = new Map(
  GEMINI_TTS_VOICES.map((voice) => [voice.toLowerCase(), voice])
);
const TTS_TMP_DIR = path.join(DATA_DIR, "tmp", "tts");

function hashText(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function colorForActor(actorId: string): string {
  return ACTOR_COLORS[hashText(actorId) % ACTOR_COLORS.length] ?? "";
}

function shortActorLabel(actorId: string): string {
  const normalized = jidNormalizedUser(actorId);
  const user = normalized.split("@")[0] ?? normalized;
  if (user.length <= 14) return user;
  return `${user.slice(0, 6)}...${user.slice(-4)}`;
}

function previewText(value: string, maxLength = 120): string {
  const compact = compactText(value);
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, Math.max(0, maxLength - 3))}...`;
}

function shouldIgnoreIncomingJid(jid?: string | null): boolean {
  if (!jid) return false;
  return (
    jid === "status@broadcast" ||
    jid.endsWith("@broadcast") ||
    jid.endsWith("@newsletter")
  );
}

/** Boom / Baileys errors often put the real HTTP code in `data` (e.g. 429) while `output.statusCode` is 500. */
function boomHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const b = error as { data?: unknown; output?: { statusCode?: unknown } };
  if (typeof b.data === "number" && b.data >= 400 && b.data < 600) return b.data;
  const sc = b.output?.statusCode;
  if (typeof sc === "number" && sc >= 400 && sc < 600) return sc;
  return undefined;
}

function boomErrorText(error: unknown): string {
  if (error == null) return "";
  if (typeof error === "string") return error;
  if (typeof error === "object") {
    const e = error as {
      message?: string;
      output?: { payload?: { message?: string }; statusCode?: number };
    };
    const p = e.output?.payload;
    const parts = [
      e.message,
      typeof p?.message === "string" ? p.message : undefined,
      e.output?.statusCode !== undefined ? String(e.output.statusCode) : undefined
    ].filter(Boolean);
    if (parts.length) return parts.join(" ");
  }
  return String(error);
}

export class WhatsAppAgent {
  private readonly logger: ReturnType<typeof pino>;
  private verboseRuntimeLogs: boolean;
  private readonly gemini: GeminiClient;
  private readonly klipy: KlipyClient | null;
  private readonly voicebox: VoiceboxClient | null;
  private readonly memory: MemoryService;
  private readonly embeddings: EmbeddingProvider;
  private readonly summarizer: Summarizer;
  private readonly recentImages = new Map<string, number>();
  private readonly recentNaturalTurns = new Map<string, number>();
  private readonly naturalJobs = new Map<string, { cancelled: boolean }>();
  private readonly sentMessageIds = new Set<string>();
  private readonly sentMessageChat = new Map<string,string>();
  private readonly receivedGroupIds = new Set<string>();
  private readonly receivedUpsertIds = new Set<string>();

  private trackGroupId(ids: Set<string>, id: string): void {
    ids.add(id);
    if (ids.size > 5000) {
      const oldest = ids.values().next().value;
      if (oldest) ids.delete(oldest);
    }
  }
  private readonly selfChat: SelfChatAssistant;
  private readonly scheduler: Scheduler;
  private schedulerStarted = false;
  private sock: BaileysSocket | null = null;
  private ownJid = "";
  private authenticatedOwnerJid = "";
  private verifiedBusiness = false;
  /** Linked @lid for this account (from signal LID map), merged into self-identity checks. */
  private ownLidHintJid = "";
  private connectedAtMs = 0;
  private reconnectAttempts = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private restartConfirmationUntil = 0;
  private readonly recentOutgoingByChat = new Map<string, string[]>();
  private readonly recentIncomingStickersByChat = new Map<
    string,
    Array<{ bytes: Buffer; mimeType: string; at: number }>
  >();
  private groupsCache = readDirectory();
  /** After 429 from `groupFetchAllParticipating`, do not call WA again until this time (epoch ms). */
  private groupsRateLimitUntil = 0;
  /** Deduplicate concurrent `getGroups` fetches (UI often fires several requests at once). */
  private groupsFetchInFlight: Promise<DirectoryGroup[]> | null = null;
  private sentCount = 0;
  private sentDay = new Date().toISOString().slice(0, 10);
  private readonly colorEnabled = Boolean(process.stdout.isTTY);
  private proactiveStartupTriggered = false;
  private readonly groupPermissionCache = new Map<
    string,
    { ts: number; allowed: boolean; reason: string }
  >();
  /** Latest Baileys pairing string for the web console; cleared on connect or session close. */
  private latestSessionQr: string | null = null;
  private waConnectionState: "open" | "close" | "connecting" | null = null;
  /** Cleared on open / QR / successful reconnect; holds last blocking error for the web UI. */
  private waUiPairingHint: string | null = null;
  /** True after UI/CLI relink triggers logout+restart until we see pairing progress. */
  private relinkReconnecting = false;
  /** Bumped on each `start()` so Baileys handlers from replaced sockets ignore stale `connection.update` events (those could clear `latestSessionQr` after a new QR appeared). */
  private waSocketGeneration = 0;
  /**
   * While we intentionally clear `wa_auth/` and reconnect, ignore `loggedOut` events from the
   * old socket so we don't flash misleading “logged out” UI over the new pairing flow.
   */
  private manualReconnectInFlight = false;

  constructor(
    private config: AppConfig,
    private readonly env: AppEnv
  ) {
    this.verboseRuntimeLogs = config.runtimeLogMode === "verbose";
    this.logger = pino({ level: this.verboseRuntimeLogs ? "info" : "warn" });
    ensurePersonaScaffold();
    this.gemini = new GeminiClient(env.geminiApiKey);
    this.klipy = env.klipyAppKey ? new KlipyClient(env.klipyAppKey) : null;
    this.voicebox =
      env.voiceboxBaseUrl && env.voiceboxProfileId
        ? new VoiceboxClient({ baseUrl: env.voiceboxBaseUrl })
        : null;
    this.embeddings = config.memoryEmbeddingsEnabled
      ? createEmbeddingProvider(env.geminiApiKey)
      : createEmbeddingProvider(undefined);
    this.memory = new MemoryService({
      mem0ApiKey: env.mem0ApiKey,
      embeddings: this.embeddings,
      backend: config.memoryBackend ?? "hybrid"
    });
    this.summarizer = new Summarizer(this.gemini);
    this.selfChat = new SelfChatAssistant({
      getConfig: () => this.config,
      getOwnerJid: () => this.getOwnerJid(),
      gemini: this.gemini,
      summarizer: this.summarizer,
      memory: this.memory,
      resolveGroupLabel: (jid) => this.resolveGroupLabel(jid),
      resolveGroupJid: (query) => this.resolveGroupJidByQuery(query),
      updateConfigSnapshot: (next) => {
        this.config = next;
        this.verboseRuntimeLogs = next.runtimeLogMode === "verbose";
      },
      getToolDeclarations: () =>
        buildToolDeclarations(this.config, { enableKlipyGif: Boolean(this.klipy) }),
      runTool: (call, chatJid, senderJid) =>
        executeToolCall(call, this.buildToolRuntime(chatJid, senderJid))
    });
    this.scheduler = new Scheduler({
      config: () => this.config,
      ownerJid: () => this.getOwnerJid(),
      summarizer: this.summarizer,
      memory: this.memory,
      embeddings: this.embeddings,
      callbacks: {
        sendDirectMessage: (jid, text) => this.sendProactiveText(jid, text),
        resolveGroupLabel: (jid) => this.resolveGroupLabel(jid)
      },
      logger: {
        info: (payload, label) => this.logger.info(payload, label ?? "scheduler"),
        warn: (payload, label) => this.logger.warn(payload, label ?? "scheduler")
      }
    });
  }

  async start(): Promise<void> {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.verifiedBusiness = false;
    this.waSocketGeneration++;
    const socketGeneration = this.waSocketGeneration;
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    this.authenticatedOwnerJid = jidNormalizedUser(state.creds.me?.id ?? "");
    this.ownJid = this.authenticatedOwnerJid;
    this.ownLidHintJid = jidNormalizedUser(state.creds.me?.lid ?? "");
    const recommended = await fetchLatestBaileysVersion({ signal: AbortSignal.timeout(8_000) });
    const { version } = recommended.isLatest ? recommended : await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8_000) });
    beginSocketIntake(socketGeneration, version.join("."));
    installSoundStickerDecoder();
    this.sock = makeWASocket({
      auth: state,
      version,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      fireInitQueries: false,
      syncFullHistory: false,
      shouldIgnoreJid: shouldIgnoreIncomingJid,
      // For this bot we do not need historical backfill; skipping it avoids
      // startup decrypt storms from stale history/session state.
      shouldSyncHistoryMessage: () => false,
      logger: wrapLoggerWithNoiseFilter(
        this.logger.child({ module: "baileys" }) as unknown as NoiseLogger
      ) as unknown as ReturnType<typeof this.logger.child>
    });

    const socket = this.sock;
    const send = socket.sendMessage.bind(socket);
    socket.sendMessage = (jid: string, content: unknown, options?: { messageId?: string }) => {
      if ((businessSession && !this.verifiedBusiness) || this.config.emergencyPause || !this.evaluateChatPolicy(jid, jid.endsWith("@g.us")).allowed) {
        return Promise.reject(new Error("Envio bloqueado pelas permissões do Atlas."));
      }

      const messageId = options?.messageId ?? generateMessageIDV2(socket.user?.id);
      this.trackGroupId(this.sentMessageIds, messageId);
      this.sentMessageChat.set(messageId,jid);
      while (this.sentMessageChat.size > 3000) this.sentMessageChat.delete(this.sentMessageChat.keys().next().value!);
      const message = content as { text?: unknown; caption?: unknown };
      const decorated = message && typeof message === "object"
        ? { ...message, ...(typeof message.text === "string" ? { text: this.messageStudio(jid,message.text) } : {}),
            ...(typeof message.caption === "string" ? { caption: this.messageStudio(jid,message.caption) } : {}) }
        : content;
      return send(jid, decorated, { ...options, messageId });
    };

    this.sock.ev.on("creds.update", (...args: Parameters<typeof saveCreds>) => {
      if (socketGeneration !== this.waSocketGeneration) return;
      void saveCreds(...args);
    });
    this.logger.info({generation:socketGeneration, ownerPhoneKnown:!!this.authenticatedOwnerJid,
      ownerLidKnown:!!this.ownLidHintJid, timeUtc:new Date().toISOString()}, "WhatsApp diagnostics: listeners attached");
    socket.ws?.on("CB:message", (node: {attrs?: {id?:string; t?:string; offline?:string; from?:string}}) => {
      if (socketGeneration !== this.waSocketGeneration) return;
      const {id,t,offline,from} = node.attrs ?? {};
      const stamp = parseWhatsAppTimestamp(t);
      const trace = diagnosticMessageId(id);
      recordSocketMessage(socketGeneration, offline !== undefined, socket.ev.isBuffering(), trace);
      this.logger.info({generation:socketGeneration, trace, offline:offline !== undefined,
        addressKind:diagnosticJidKind(from), timestampMs:stamp?.ms, timestampUnit:stamp?.unit,
        ageMs:stamp && Date.now()-stamp.ms, buffering:socket.ev.isBuffering?.()}, "WhatsApp diagnostics: wire message");
    });

    const handshakeTimer = setTimeout(() => {
      if (socketGeneration !== this.waSocketGeneration || this.latestSessionQr || this.waConnectionState === "open") return;
      guardianEvent("whatsapp", "negociação sem resposta");
      socket.end(undefined);
    }, 90_000);
    handshakeTimer.unref();
    this.sock.ev.on("connection.update", async (update: any) => {
      if (socketGeneration !== this.waSocketGeneration) return;
      const { connection, lastDisconnect, receivedPendingNotifications } = update;
      if (receivedPendingNotifications === true) recordSocketPendingNotifications(socketGeneration);
      if (connection || typeof receivedPendingNotifications === "boolean") {
        this.logger.info({generation:socketGeneration, connection, receivedPendingNotifications,
          buffering:socket.ev.isBuffering?.(), emergencyPause:this.config.emergencyPause,
          guardianPause:guardianPaused(), timeUtc:new Date().toISOString()}, "WhatsApp diagnostics: connection update");
      }
      const qr = update?.qr ?? (typeof update?.qrcode === "string" ? update.qrcode : undefined);
      if (qr) {
        this.latestSessionQr = qr;
        this.waConnectionState = "connecting";
        this.relinkReconnecting = false;
        this.waUiPairingHint = null;
        console.log("\nScan this QR in WhatsApp > Linked devices:\n");
        qrcode.generate(qr, { small: true });
      }
      if (connection === "open") {
        clearTimeout(handshakeTimer);
        guardianEvent("whatsapp", this.reconnectAttempts ? "conexão recuperada" : "conexão aberta");
        this.reconnectAttempts = 0;
        this.latestSessionQr = null;
        this.waConnectionState = "open";
        this.relinkReconnecting = false;
        this.waUiPairingHint = null;
        this.ownJid = jidNormalizedUser(socket.user?.id ?? "") || this.authenticatedOwnerJid;
        if (businessSession) {
          const expected = loadIdentity()?.bot;
          if (!expected) return;
          while (socketGeneration === this.waSocketGeneration && this.waConnectionState === "open") {
            const current = jidNormalizedUser(socket.user?.id ?? state.creds.me?.id ?? "");
            const lid = /^(\d+)@lid$/u.exec(current)?.[1];
            let resolvedPn: string | undefined | null;
            if (lid) {
              const mapped = phoneDigitsForLid(lid);
              resolvedPn = mapped ? mapped + "@s.whatsapp.net" :
                await socket.signalRepository?.lidMapping?.getPNForLID(current).catch(() => null);
            }
            if (socketGeneration !== this.waSocketGeneration || this.waConnectionState !== "open") return;
            const account = assessBusinessPhone(expected,current,resolvedPn);
            if (account.status === "verified") {
              this.verifiedBusiness = true;
              this.ownJid = account.phone + "@s.whatsapp.net";
              this.waUiPairingHint = null;
              guardianEvent("whatsapp","número Business confirmado");
              break;
            }
            if (account.status === "mismatch") {
              this.waConnectionState = "close";
              this.waUiPairingHint = "O número vinculado não corresponde ao Atlas. Gere outro QR e use o WhatsApp Business do Atlas.";
              guardianEvent("whatsapp","vinculação recusada: número Business divergente");
              this.waSocketGeneration++;
              socket.end(undefined);
              return;
            }
            if (!this.waUiPairingHint) guardianEvent("whatsapp","vinculação aberta; aguardando identificação do número");
            this.waUiPairingHint = "WhatsApp vinculado. Aguardando a confirmação do número antes de liberar o Atlas.";
            await sleep(3000);
          }
          if (!this.verifiedBusiness || socketGeneration !== this.waSocketGeneration || this.waConnectionState !== "open") return;
        }
        this.connectedAtMs = Date.now();
        this.refreshOwnLidHintFromSignal();
        console.log(`Connected as ${this.ownJid}`);
        const graceSeconds = Math.max(0, this.config.startupGraceSeconds ?? 20);
        if (graceSeconds > 0) {
          console.log(
            `Startup grace: ignoring inbound messages for ${graceSeconds}s while Baileys flushes any offline backlog.`
          );
          const scheduledConnectAt = this.connectedAtMs;
          setTimeout(() => {
            if (this.connectedAtMs !== scheduledConnectAt) return;
            console.log(`\n[READY] Listening for new messages as ${this.ownJid}.\n`);
          }, graceSeconds * 1000).unref?.();
        } else {
          console.log(`\n[READY] Listening for new messages as ${this.ownJid}.\n`);
        }
        if (!this.schedulerStarted) {
          this.schedulerStarted = true;
          this.scheduler.start();
          void this.memory.ensureReady().catch(() => undefined);
        }
        if (!this.proactiveStartupTriggered) {
          this.proactiveStartupTriggered = true;
          await this.maybeSendStartupProactiveMessages();
        }
      }
      if (typeof connection !== "undefined" && connection !== "open") {
        if (connection === "close") {
          // Same update can carry a new `qr`; never wipe the pairing string in that edge case.
          if (!qr) {
            this.latestSessionQr = null;
          }
          this.waConnectionState = "close";
        } else if (connection === "connecting") {
          this.waConnectionState = "connecting";
          this.relinkReconnecting = false;
        }
      }
      if (connection === "close") {
        clearTimeout(handshakeTimer);
        const code = lastDisconnect?.error?.output?.statusCode;
        guardianEvent("whatsapp","conexão encerrada",typeof code === "number" ? code : undefined);
        const isLoggedOut = code === DisconnectReason.loggedOut || code === 401;
        const isReplaced = code === DisconnectReason.connectionReplaced || code === 440;
        const isRestart = code === DisconnectReason.restartRequired || code === 515;
        const isBadSession = code === DisconnectReason.badSession || code === 500;
        this.logger.warn({ code }, "connection closed");
        if (isLoggedOut) {
          this.latestSessionQr = null;
          if (this.manualReconnectInFlight) {
            return;
          }
          this.relinkReconnecting = false;
          this.waUiPairingHint =
            "Logged out from WhatsApp. Clear wa_auth and run `bun run start`, or use Relink again.";
          this.waUiPairingHint = "Sessão expirada pelo WhatsApp. Uma nova vinculação manual é necessária.";
          guardianEvent("whatsapp","sessão expirada");
          return;
        }
        if (isReplaced) {
          this.relinkReconnecting = false;
          this.waUiPairingHint =
            "WhatsApp closed this link (connection replaced). Stop other Talky processes or other devices using the same account, then run Repair or Relink.";
          console.log("Connection replaced by another session/process. Stop other Talky runs.");
          return;
        }
        if (isBadSession) {
          this.relinkReconnecting = false;
          this.waUiPairingHint =
            "Bad session (corrupt auth). Run Repair session here, or `bun run session:repair` / `bun run relink` in the terminal.";
          console.log("Bad session (500). State is corrupted. Please run `bun run session:repair` or `bun run relink`.");
          return;
        }
        this.queueReconnect(socketGeneration, isRestart ? 515 : code);
      }
    });

    socket.ev.on("messages.upsert", (event: BaileysEventMap["messages.upsert"]) => {
      if (socketGeneration !== this.waSocketGeneration) return;
      this.routeMessageUpsert(event);
    });
  }

  private queueReconnect(generation: number, code?: number): void {
    if (this.reconnectTimer || generation !== this.waSocketGeneration || this.manualReconnectInFlight) return;
    if (this.reconnectAttempts >= 8) {
      this.waUiPairingHint = "A reconexão automática atingiu o limite. Consulte o Guardian.";
      guardianEvent("whatsapp","limite de reconexões atingido",code);
      return;
    }
    const delay = guardianBackoff(this.reconnectAttempts++);
    guardianEvent("whatsapp","reconexão agendada",code);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (generation !== this.waSocketGeneration || this.waConnectionState === "open") return;
      void this.start().catch(() => {
        guardianEvent("whatsapp","falha ao iniciar socket");
        this.queueReconnect(this.waSocketGeneration,code);
      });
    },delay);
  }

  private routeMessageUpsert({ messages, type, requestId }: BaileysEventMap["messages.upsert"]): void {
    if (!Array.isArray(messages) || (businessSession && !this.verifiedBusiness)) return;
    const dropped: Record<string, number> = {};
    let routed = 0;
    for (const raw of messages) {
      const jid = raw?.key?.remoteJid;
      const id = raw?.key?.id;
      const chat = jid && raw.key.fromMe && this.isSelfSenderJid(jid) ? "self" : jid ? jidNormalizedUser(jid) : "";
      const dedupKey = chat && id ? chat + ":" + id : "";
      let reason = "";
      if (this.config.emergencyPause) reason = "paused";
      else if (!raw?.message || !jid || !id) reason = "missing_content_or_key";
      else if (this.sentMessageIds.has(id) || this.receivedUpsertIds.has(dedupKey)) reason = "own_echo_or_duplicate";
      else if (requestId || (type !== "notify" && type !== "append")) reason = "backfill_or_unknown";
      else if (type === "append") reason = this.appendRejection(raw);
      if (!reason && this.shouldDropMessage(raw)) reason = "stale";
      const stamp = parseWhatsAppTimestamp(raw?.messageTimestamp);
      this.logger.info({
        generation:this.waSocketGeneration, trace:diagnosticMessageId(id), upsertType:type,
        decision:reason || "routed", addressKind:diagnosticJidKind(jid), fromMe:raw?.key?.fromMe === true,
        ownerMatched:jid ? this.isSelfSenderJid(jid) : false,
        ownerAlternateMatched:raw?.key?.remoteJidAlt ? this.isSelfSenderJid(raw.key.remoteJidAlt) : false,
        historyRequest:!!requestId, contentType:raw?.message ? getContentType(normalizeMessageContent(raw.message) ?? raw.message) : undefined,
        timestampMs:stamp?.ms, timestampUnit:stamp?.unit, ageMs:stamp && Date.now()-stamp.ms,
        connectedAtMs:this.connectedAtMs, readyAtMs:this.connectedAtMs + Math.max(0,this.config.startupGraceSeconds ?? 0)*1000
      }, "WhatsApp diagnostics: message decision");
      if (reason) {
        dropped[reason] = (dropped[reason] ?? 0) + 1;
        if (jid?.endsWith("@g.us") && !requestId && stamp && Math.abs(Date.now() - stamp.ms) <= 90_000) {
          recordDecision(jid, "Ignorada no recebimento · " + reason);
        }
        continue;
      }
      this.trackGroupId(this.receivedUpsertIds, dedupKey);
      routed++;
      this.dispatchInboundMessage(raw);
    }
    recordUpsert(messages.length,routed);
    this.logger.info({ upsertType: type, count: messages.length, routed, dropped }, "WhatsApp messages.upsert routed");
  }

  private appendRejection(raw: BaileysMessage): string {
    const now = Date.now();
    const grace = Math.max(0, this.config.startupGraceSeconds ?? 0) * 1000;
    const readyAt = this.connectedAtMs + grace;
    if (this.waConnectionState !== "open" || !this.connectedAtMs || now < readyAt) return "append_before_ready";
    const stamp = parseWhatsAppTimestamp(raw.messageTimestamp);
    if (!stamp) return "append_missing_or_invalid_timestamp";
    const maxAge = Math.min(90, this.config.staleMessageMaxAgeSeconds || 90) * 1000;
    if (stamp.ms > now + 5000) return "append_timestamp_in_future";
    if (now - stamp.ms > maxAge) return "append_too_old";
    // The grace period gates delivery, not when the user is allowed to write the message.
    if (stamp.ms < Math.floor(this.connectedAtMs / 1000) * 1000) return "append_before_connection";
    const jid = raw.key.remoteJid;
    const content = normalizeMessageContent(raw.message);
    const contentType = content ? getContentType(content) : undefined;
    if (!contentType || !["conversation", "extendedTextMessage", "imageMessage", "audioMessage",
      "videoMessage", "documentMessage", "stickerMessage"].includes(contentType)) return "append_control_message";
    if (jid.endsWith("@g.us")) {
      if (!this.evaluateChatPolicy(jid, true).allowed) return "append_group_not_authorized";
      const text = content?.conversation || content?.extendedTextMessage?.text ||
        content?.imageMessage?.caption || content?.videoMessage?.caption || "";
      const mentionList = content?.extendedTextMessage?.contextInfo?.mentionedJid ??
        content?.imageMessage?.contextInfo?.mentionedJid ?? content?.videoMessage?.contextInfo?.mentionedJid ?? [];
      const mentioned = mentionList.some((item) => this.isSelfSenderJid(item));
      const quote = content?.extendedTextMessage?.contextInfo;
      const reply = !!quote?.stanzaId && this.sentMessageChat.get(quote.stanzaId) === jid && (!quote.remoteJid || quote.remoteJid === jid);
      return parseGroupCommand(text, mentioned, this.config.botName) || reply ? "" : "append_group_not_addressed";
    }
    return (businessSession ? !raw.key.fromMe && this.evaluateChatPolicy(jid,false).allowed : raw.key.fromMe === true && this.config.selfChatEnabled && this.isSelfSenderJid(jid))
      ? "" : "append_not_personal";
  }

  // Returns true when the message should be silently discarded before inbound
  // handling. Protects against stale historical messages; startup
  // grace is handled later (after unauthorized/inbox recording) so blocked
  // senders still appear in the inbox during reconnect.
  private shouldDropMessage(raw: BaileysMessage): boolean {
    if (!raw?.message) return false;
    if (raw?.key?.fromMe === true && !raw.key.remoteJid?.endsWith("@g.us")) return false;
    // Startup grace is applied later in handleMessage after policy/unauthorized recording,
    // so blocked contacts still populate the inbox during the grace window.
    const staleLimit = Math.max(0, this.config.staleMessageMaxAgeSeconds ?? 0);
    if (staleLimit > 0) {
      const tsSeconds = extractMessageTimestampSeconds(raw?.messageTimestamp);
      if (tsSeconds !== null) {
        const ageSeconds = Math.floor(Date.now() / 1000) - tsSeconds;
        if (ageSeconds > staleLimit) {
          this.logger.info(
            {
              msgId: raw?.key?.id,
              chatJid: raw?.key?.remoteJid,
              ageSeconds,
              staleLimit
            },
            "skipping stale message (older than staleMessageMaxAgeSeconds)"
          );
          return true;
        }
      }
    }
    return false;
  }

  /** Same timing as legacy shouldDrop grace — skips processing for allowed chats only (caller gates on policy). */
  private shouldSkipInboundDuringStartupGrace(raw: BaileysMessage): boolean {
    if (!raw?.message) return false;
    if (raw?.key?.fromMe === true) return false;
    const graceSeconds = Math.max(0, this.config.startupGraceSeconds ?? 0);
    if (graceSeconds > 0 && this.connectedAtMs > 0) {
      const sinceConnectMs = Date.now() - this.connectedAtMs;
      if (sinceConnectMs < graceSeconds * 1000) {
        return true;
      }
    }
    return false;
  }

  /** Resolve WhatsApp's PN→LID map once after connect so self-chat matches @lid notebook chats without manual config. */
  private refreshOwnLidHintFromSignal(): void {
    void (async () => {
      try {
        const sock = this.sock;
        if (!sock || !this.ownJid) return;
        const lidStore = (
          sock as {
            signalRepository?: {
              lidMapping?: { getLIDForPN?: (pn: string) => Promise<string | undefined> };
            };
          }
        ).signalRepository?.lidMapping;
        if (!lidStore?.getLIDForPN) return;
        const pn = this.ownJid.includes("@") ? this.ownJid : `${this.ownJid}@s.whatsapp.net`;
        const lid = await lidStore.getLIDForPN(pn);
        if (typeof lid !== "string" || !lid) return;
        const first = lid.split(":")[0] ?? "";
        const lidJid = first.endsWith("@lid") ? first : lid;
        if (lidJid.endsWith("@lid")) {
          this.ownLidHintJid = jidNormalizedUser(lidJid);
        }
      } catch {
        // optional; config selfSenderJids still works
      }
    })();
  }

  private dispatchInboundMessage(message: BaileysMessage): void {
    const chatJid = (message?.key?.remoteJid as string | undefined) ?? "__unknown__";
    void guardianTask("mensagens", () => this.handleMessage(message)).catch((error) => {
      this.logger.error({ error, chatJid }, "failed to process message");
    });
  }

  private evaluateChatPolicy(chatJid: string, isGroup: boolean): {
    allowed: boolean;
    reason: string;
  } {
    if ((this.conversationPolicy(chatJid).mutedUntil ?? 0) > Date.now()) {
      return { allowed: false, reason: "Silenciamento temporário" };
    }
    if (isGroup) {
      if (isGroupJidAllowed(chatJid, this.config.mutedGroupJids)) {
        return { allowed: false, reason: "Grupo silenciado." };
      }
      if (this.config.allowedGroupJids.length === 0) {
        return { allowed: false, reason: "Nenhum grupo autorizado." };
      }
      const allowed = isGroupJidAllowed(chatJid, this.config.allowedGroupJids);
      return {
        allowed,
        reason: allowed
          ? "Grupo na lista de autorizados."
          : "Grupo fora da lista de autorizados."
      };
    }
    if (businessSession) {
      if (this.isSelfSenderJid(chatJid)) return {allowed:false,reason:"Número do Atlas."};
      const role = this.identityRole(chatJid);
      if (role !== "user") return {allowed:true,reason: role === "owner" ? "Proprietário verificado." : "Administrador cadastrado."};
    } else if (this.isSelfSenderJid(chatJid)) {
      return { allowed: this.config.selfChatEnabled, reason: "self-chat" };
    }
    const allowed = this.config.directChatMode !== "none" &&
      isDirectJidAllowed(chatJid, this.config.autoReplyDirectJids);
    return { allowed, reason: allowed ? "autorização individual ativa" : "autorização individual necessária" };
  }

  private canSendMoreToday(): boolean {
    const today = new Date().toISOString().slice(0, 10);
    if (this.sentDay !== today) {
      this.sentDay = today;
      this.sentCount = 0;
    }
    return this.sentCount < this.config.dailyMessageLimit;
  }

  public updateConfig(newConfig: typeof this.config): void {
    this.config = newConfig;
    this.verboseRuntimeLogs = newConfig.runtimeLogMode === "verbose";
  }

  public getStore(): any {
    return {
      chats: this.sock?.store?.chats,
      contacts: this.sock?.store?.contacts,
    };
  }

  private directoryError?: string;
  private directoryPhotos = new Map<string, { url?: string; until: number }>();

  private conversationPolicy(jid: string) {
    const policies = this.config.conversationPolicies;
    const alias = jid.endsWith("@g.us") ? undefined :
      Object.keys(policies).find(key => !key.endsWith("@g.us") && isDirectJidAllowed(jid, [key]));
    const {stickerLearning: _globalLearning,...defaults}=this.config.conversationDefaults;
    return { ...defaults, ...policies[alias ?? jid], ...policies[jid] };
  }

  public async getDirectory(refresh: boolean) {
    const groups = new Map((await this.getGroups(refresh)).map(group => [group.jid, group]));
    for (const jid of [...this.config.allowedGroupJids, ...this.config.mutedGroupJids]) {
      if (!groups.has(jid)) groups.set(jid, { jid, name: "Grupo indisponível na sessão" });
    }
    const contacts = new Map(this.getKnownContacts().flatMap(contact => {
      const jid = /^\d+$/.test(contact.jid) ? contact.jid + "@s.whatsapp.net" : jidNormalizedUser(contact.jid);
      if (!/^\d+@(?:lid|s\.whatsapp\.net)$/.test(jid)) return [];
      return [[jid, { jid, name: contact.name === contact.jid ? "Contato sem nome" : contact.name }] as const];
    }));
    for (const value of this.config.autoReplyDirectJids) {
      const jid = /^\d+$/.test(value) ? value + "@s.whatsapp.net" : value;
      if (!contacts.has(jid) && /^\d+@(?:lid|s\.whatsapp\.net)$/.test(jid)) contacts.set(jid, { jid, name: "Contato sem nome" });
    }
    return {
      syncedAt: this.groupsCache.at,
      warning: this.waConnectionState !== "open" ? "WhatsApp desconectado. Exibindo o último catálogo salvo." : this.directoryError,
      rows: [...groups.values(), ...contacts.values()].map(row => {
        const isGroup = row.jid.endsWith("@g.us");
        const permission = this.evaluateChatPolicy(row.jid, isGroup);

        const features = this.conversationPolicy(row.jid);
        const authorized = isGroup ? isGroupJidAllowed(row.jid, this.config.allowedGroupJids) :
          isDirectJidAllowed(row.jid, this.config.autoReplyDirectJids);
        const muted = (features.mutedUntil ?? 0) > Date.now() ||
          (isGroup && isGroupJidAllowed(row.jid, this.config.mutedGroupJids));
        return { ...row, isGroup, authorized, muted, allowed: permission.allowed, lastActivity: readLastActivity(row.jid),
          photo: this.directoryPhotos.get(row.jid)?.url,
          active: permission.allowed && this.waConnectionState === "open" && !this.config.emergencyPause && !guardianPaused(),
          features: { ai: features.ai, images: features.images, stickers: features.stickers, search: features.search, summaries: features.summaries, vision: features.vision, voice: features.voice, documents: features.documents } };
      })
    };
  }

  public canLearnConversation(jid: string) {
    return this.evaluateChatPolicy(jid, jid.endsWith("@g.us")).allowed;
  }

  public styleScope(jid: string) {
    if (jid.endsWith("@g.us")) return jid;
    const normalized = jidNormalizedUser(jid);
    const phone = normalized.endsWith("@lid") ? phoneDigitsForLid(normalized.split("@")[0]) : undefined;
    return phone ? phone + "@s.whatsapp.net" : normalized;
  }

  public legacyStyleManual(jid: string) {
    return this.conversationPolicy(jid).instructions ??
      (jid.endsWith("@g.us") ? loadPersonaContext({ chatJid: jid, senderJid: jid, isGroup: true }).groupProfile.slice(0, 2400) : "");
  }

  private readonly reactionHistory = new Map<string,{at:number; ids:string[]}>();
  private readonly reactionBusy = new Set<string>();
  private readonly brainTopics = new Map<string,number>();
  private readonly brainReplies = new Map<string,Array<{prompt:string;reply:string;at:number}>>();
  private readonly brainNames = new Map<string,string>();
  private readonly brainDiagnostics = new Map<string,Record<string,unknown>[]>();

  private async sendLibraryReaction(chat:string,id:string,raw:BaileysMessage,explicit=false) {
    if (this.reactionBusy.has(chat)) return false;
    const isGroup=chat.endsWith("@g.us");
    const socket=this.sock;
    const allowed=()=> {
      const room=this.conversationPolicy(chat);
      const last=this.reactionHistory.get(chat);
      return socket && this.sock===socket && !guardianPaused() && !this.config.emergencyPause &&
        this.evaluateChatPolicy(chat,isGroup).allowed && room.stickers!==false &&
        (explicit || (room.naturalTools!==false && !!room.stickerFrequency && room.stickerFrequency!=="off" &&
          (!last || (Date.now()-last.at>=stickerInterval(room.stickerFrequency) && (Date.now()-last.at>1_800_000 || !last.ids.includes(id))))));
    };
    this.reactionBusy.add(chat);
    try {
      if (!allowed() || (isGroup && !(await this.checkGroupSendPermission(chat)).allowed) || !allowed()) return false;
      if (!availableStickers(chat).some(item=>item.id===id)) return false;
      const data=previewLibrarySticker(id);
      if (!data) return false;
      const output=await socket.sendMessage(chat,{sticker:data,isAnimated:inspectWebp(data).animated},{quoted:raw});
      if (!output?.key?.id) throw new Error("Envio sem confirmação.");
      this.trackGroupId(this.sentMessageIds,output.key.id);
      const last=this.reactionHistory.get(chat);
      const previous=last && Date.now()-last.at<=1_800_000 ? last.ids : [];
      this.reactionHistory.delete(chat);
      this.reactionHistory.set(chat,{at:Date.now(),ids:[id,...previous.filter(item=>item!==id)].slice(0,3)});
      while(this.reactionHistory.size>150) this.reactionHistory.delete(this.reactionHistory.keys().next().value!);
      return true;
    } catch {
      stickerLibraryError("O WhatsApp não confirmou o envio da figurinha.");
      return false;
    } finally { this.reactionBusy.delete(chat); }
  }

  private async conversationText(prompt: string, jid?: string, draft?: ReturnType<typeof getStyleState>["draft"], context = emptyBrainContext(), live = false) {
    const room = jid ? this.conversationPolicy(jid) : this.config.conversationDefaults;
    const style = communicationStyle(jid ? this.styleScope(jid) : undefined,jid ? this.legacyStyleManual(jid) : "",draft);
    const revision = createHash("sha256").update(style).digest("hex").slice(0,14);
    const lastReaction = jid && this.reactionHistory.get(jid);
    const picks = jid && live && room?.stickers !== false && room?.naturalTools !== false &&
      room?.stickerFrequency !== undefined && room.stickerFrequency !== "off" &&
      Date.now()-(lastReaction ? lastReaction.at : 0)>=stickerInterval(room.stickerFrequency)
      ? chooseStickers(jid,lastReaction && Date.now()-lastReaction.at<=1_800_000 ? lastReaction.ids : [],[prompt,...context.timeline.slice(-3),...context.references].join("\n")) : [];
    const actionGuide = picks.length ? "\nFigurinha opcional: escolha apenas se combinar com a situação, com ou sem texto. Para enviar, use uma única linha no final no formato JSON com action send_sticker e params contendo sticker_id. Só use um ID desta lista: " +
      JSON.stringify(picks.map(({id,name,category})=>({id,name,category}))) : "";
    const input = buildBrainInput(prompt,conversationRules + actionGuide + "\n\n" + style,context);
    const start = performance.now();
    return withRequestTrace(async trace => {
      const result = (generated: string, failed = false) => {
        const used = trace.filter(attempt => attempt.outcome === "ok").at(-1);
        const action = parseStickerAction(generated,new Set(picks.map(item=>item.id)));
        if (action.rejected && live) stickerLibraryError("Ação inválida ou indisponível descartada.");
        let reply = hideWhatsAppIds(action.text);
        if (input.topic && reply.endsWith("?") && comparable(reply).includes(comparable(input.topic)) &&
            /^(?:voce (?:esta|ta) falando d[eo]|voce se refere a|voce quer dizer|ta falando d[eo])\b/u.test(comparable(reply).normalize("NFD").replace(/\p{M}/gu,""))) {
          reply = "Sobre " + input.topic + ", você tem alguma fonte pra essa afirmação?";
        }
        const previous = jid ? (this.brainReplies.get(jid) ?? []).filter(turn=>Date.now()-turn.at < 180_000) : [];
        const canonical = comparable(reply);
        const fingerprint = createHash("sha256").update(canonical).digest("hex");
        const question = createHash("sha256").update(comparable(prompt)).digest("hex");
        const repeated = live && canonical.length >= 28 && previous.some(turn=>turn.reply===fingerprint && turn.prompt!==question);
        if (live && jid && canonical && !repeated) {
          this.brainReplies.delete(jid);
          this.brainReplies.set(jid,[...previous.slice(-3),{reply:fingerprint,prompt:question,at:Date.now()}]);
          while(this.brainReplies.size>150) this.brainReplies.delete(this.brainReplies.keys().next().value!);
        }
        if (repeated) reply = "Minha resposta ficou repetida. Qual ponto você quer que eu desenvolva?";
        const diagnostic = {provider:used?.provider,model:used?.model,personalityVersion:revision,
          contextItems:input.contextItems,estimatedTokens:input.estimatedTokens,truncated:input.truncated,quoteItems:input.quoteItems,
          memories:{grupo:jid?.endsWith("@g.us") ? input.memoryItems : 0,proprietario:jid && !jid.endsWith("@g.us") ? input.memoryItems : 0},
          intent:"conversa",elapsedMs:Math.round(performance.now()-start),failed,
          fallback:!!used && trace.some(attempt=>attempt!==used && attempt.outcome!=="ok" && (attempt.provider!==used.provider || attempt.model!==used.model)),
          repeated};
        if (jid && live) {
          const recent=this.brainDiagnostics.get(jid) ?? [];
          this.brainDiagnostics.delete(jid);
          this.brainDiagnostics.set(jid,[diagnostic,...recent.slice(0,4)]);
          while(this.brainDiagnostics.size>150) this.brainDiagnostics.delete(this.brainDiagnostics.keys().next().value!);
        }
        return {reply,stickerId:repeated ? undefined : action.stickerId,...diagnostic,instructionSources:jid ? "Base geral e perfil da conversa, quando configurado" : "Base e perfil geral"};
      };
      try {
        const requiresSearch=live && searchIntent(prompt);
        if (requiresSearch) return result(room?.search===false ? "A pesquisa está desativada nesta conversa." :
          "Preciso conferir fontes externas para responder. Use !pesquisa seguido do assunto.");
        const generated = await this.gemini.generate({model:this.config.model,systemInstruction:input.systemInstruction,temperature:0.4,
          parts:[{text:input.text}],maxOutputTokens:room?.naturalLength === "short" ? 300 : room?.naturalLength === "long" ? 1200 : 700});
        return result(generated ?? "");
      } catch (error) {
        result("",true);
        if (jid && live) recordDecision(jid,"Conversa indisponível · " + (trace.map(item => item.provider+" "+(item.status ? "HTTP "+item.status : item.outcome)).join(" → ") || "Nenhum provedor elegível respondeu"));
        throw error;
      }
    });
  }

  private participantLabel(jid: string, proposed?: string, chat?:string) {
    if (this.isSelfSenderJid(jid)) return "Atlas";
    const key = this.styleScope(jid);
    return readableParticipant(proposed) ?? (chat ? this.brainNames.get(chat+"|"+key) : undefined) ?? readableParticipant(this.resolveContactDisplayName(jid));
  }

  private messageReferences(raw: BaileysMessage, jid: string) {
    const source = raw.message?.extendedTextMessage?.contextInfo ?? raw.message?.imageMessage?.contextInfo ??
      raw.message?.videoMessage?.contextInfo ?? raw.message?.documentMessage?.contextInfo;
    const mentions = (source?.mentionedJid ?? []).slice(0,6).map((id: string) => this.participantLabel(id,undefined,jid) ?? "participante não identificado");
    const quote = !source?.remoteJid || source.remoteJid === jid ? source?.quotedMessage : undefined;
    const quoteText = quote?.conversation || quote?.extendedTextMessage?.text || quote?.imageMessage?.caption || quote?.videoMessage?.caption;
    const name = this.participantLabel(raw.key.participant ?? jid,raw.pushName,jid);
    return [
      ...(name && name !== "Atlas" ? ["Quem enviou a mensagem: " + name] : []),
      ...(mentions.length ? ["Menções: " + mentions.join(", ")] : []),
      ...(quoteText ? ["Mensagem citada de " + (source?.participant ? this.participantLabel(source.participant,undefined,jid) ?? "participante não identificado" : "participante não identificado") + ": " + hideWhatsAppIds(quoteText).slice(0,500)] : [])
    ];
  }

  private conversationContext(jid: string, excludePrompt?: string, raw?: BaileysMessage) {
    const room = this.conversationPolicy(jid);
    const references = raw ? this.messageReferences(raw,jid) : [];
    if (room.context === false || room.history === false) return {...emptyBrainContext(),references};
    const history = readChatHistoryRaw(jid).slice(-80);
    const sender = raw?.key?.participant ?? jid;
    const found = raw ? [...history].reverse().findIndex(item=>(item.role==="incoming" || item.manualOutbound) && item.text===excludePrompt && this.styleScope(item.senderJid)===this.styleScope(sender)) : -1;
    const last = found<0 ? -1 : history.length-1-found;
    if (last >= 0) history.splice(last,1);
    const valid = history.filter(item=>item.text!=="[media]" && item.text!=="[empty]");
    // Discard an orphaned Atlas reply at the start, while retaining replies tied to earlier turns.
    const firstHuman = valid.findIndex(item=>item.role==="incoming" || item.manualOutbound);
    const usable = firstHuman < 0 ? [] : valid.slice(firstHuman);
    const window = room.brainWindow ?? 30;
    const labels = new Map<string,number>();
    const timeline = (window ? usable.slice(-window) : []).map(item=>{
      const key = this.styleScope(item.senderJid);
      if (!labels.has(key)) labels.set(key,labels.size+1);
      const author = item.role==="outgoing" && !item.manualOutbound ? "Atlas" :
        this.participantLabel(item.senderJid,item.senderName,jid) ?? "Participante "+labels.get(key);
      return author + ": " + item.text;
    });
    const owner = !jid.endsWith("@g.us") && (businessSession ? this.identityRole(jid)==="owner" : this.isSelfSenderJid(jid));
    const category = jid.endsWith("@g.us") ? "Assunto registrado neste grupo" : owner ? "Registro pessoal autorizado do proprietário" : "";
    const memories = category && excludePrompt && excludePrompt.trim().length>=14
      ? searchMemoryLocal(owner ? this.getOwnerJid() || jid : jid,excludePrompt,2).map(item=>category+": "+item.fact) : [];
    return {timeline,references,memories,truncated:usable.length>window};
  }

  public recentConversationDiagnostics(jid: string) {
    return readDecisions(jid).filter(row => /^(?:Personalidade |Intenção ·|Falha ao executar ·|Conversa indisponível ·)/u.test(row.reason)).slice(0,5);
  }

  public brainConversationDiagnostics(jid: string) {
    return this.brainDiagnostics.get(jid) ?? [];
  }


  public async simulatePersonality(prompt: string, jid?: string, useDraft = false, useContext = false) {
    const scope = jid ? this.styleScope(jid) : undefined;
    const draft = useDraft ? getStyleState(scope).draft : undefined;
    if (useDraft && !draft) throw new Error("Crie uma proposta antes de testá-la.");
    const result = await this.conversationText(prompt,jid,draft,useContext && jid ? this.conversationContext(jid,prompt) : emptyBrainContext());
    if (!result.reply?.trim()) throw new Error("O provedor não retornou uma resposta.");
    const receipt = observePersonalStyle(prompt,[result.reply],scope,false);
    return {...result,receipt};
  }

  public async getDirectoryDetails(jid: string) {
    const isGroup = jid.endsWith("@g.us");
    const permission = this.evaluateChatPolicy(jid, isGroup);
    const known = isGroup ? this.groupsCache.rows.some(group => group.jid === jid) : this.getKnownContacts().some(contact => isDirectJidAllowed(jid, [contact.jid]));
    const cachedPhoto = this.directoryPhotos.get(jid);
    let photo = cachedPhoto?.url;
    if (known && this.waConnectionState === "open" && (!cachedPhoto || cachedPhoto.until <= Date.now())) {
      let timeout: ReturnType<typeof setTimeout> | number | undefined;
      try {
        photo = await Promise.race([
          this.sock?.profilePictureUrl(jid, "image").catch(() => undefined),
          new Promise<undefined>(resolve => { timeout = setTimeout(resolve, 4000); })
        ]);
        photo = photo?.startsWith("https://") ? photo : undefined;
        this.directoryPhotos.set(jid, { url: photo, until: Date.now() + (photo ? 900_000 : 60_000) });
      } finally {
        clearTimeout(timeout);
      }
    }
    const authorizationEntries = isGroup ? this.config.allowedGroupJids.filter(entry => isGroupJidAllowed(jid, [entry])) :
      this.config.autoReplyDirectJids.filter(entry => isDirectJidAllowed(jid, [entry]));
    return { permission, authorizationEntries, directEnabled: this.config.directChatMode !== "none",
      decisions: readDecisions(jid), effective: this.conversationPolicy(jid),
      photo: photo?.startsWith("https://") ? photo : undefined };
  }

  public async getGroups(forceRefresh = false): Promise<DirectoryGroup[]> {
    if (!this.sock) return this.groupsCache.rows;
    const waLoggedIn =
      this.waConnectionState === "open" && Boolean(this.sock?.user?.id);
    if (!waLoggedIn) {
      return this.groupsCache.rows;
    }

    const now = Date.now();
    const cacheTtlMs = 60_000;
    const rateLimitBackoffMs = 300_000;

    if (!forceRefresh) {
      if (now < this.groupsRateLimitUntil) {
        return this.groupsCache.rows;
      }
      if (now - this.groupsCache.at < cacheTtlMs) {
        return this.groupsCache.rows;
      }
    }

    if (forceRefresh && now < this.groupsRateLimitUntil) {
      this.logger.info("skipping forced group list refresh during WhatsApp rate-limit backoff");
      return this.groupsCache.rows;
    }

    if (this.groupsFetchInFlight) {
      return this.groupsFetchInFlight;
    }

    const sock = this.sock;
    this.groupsFetchInFlight = (async () => {
      const GROUPS_NETWORK_TIMEOUT_MS = 12_000;
      let timeout: ReturnType<typeof setTimeout> | number | undefined;
      try {
        const raced = await Promise.race([
          fetchJoinedGroups(sock).then((r) => ({ kind: "ok" as const, r })),
          new Promise<{ kind: "timeout" }>(resolve => { timeout = setTimeout(() => resolve({ kind: "timeout" }), GROUPS_NETWORK_TIMEOUT_MS); })
        ]);
        if (raced.kind === "timeout") { this.directoryError = "O WhatsApp demorou para responder. Exibindo o catálogo salvo.";
          this.logger.warn(
            { timeoutMs: GROUPS_NETWORK_TIMEOUT_MS },
            "groupFetchAllParticipating timed out — returning cached groups (proxy-friendly)"
          );
          return this.groupsCache.rows;
        }
        if (this.sock !== sock) return this.groupsCache.rows;
        const rows = raced.r;
        const at = Date.now();
        this.groupsCache = { at, rows };
        this.directoryError = undefined;
        try { saveDirectory(this.groupsCache); }
        catch { this.directoryError = "Catálogo atualizado, mas o cache local não pôde ser gravado."; }
        this.groupsRateLimitUntil = 0;
        return rows;
      } catch (error) {
        const at = Date.now();
        const status = boomHttpStatus(error);
        this.directoryError = "Falha ao sincronizar os grupos. Exibindo o catálogo salvo.";
        if (status === 429) {
          this.groupsRateLimitUntil = at + rateLimitBackoffMs;
          this.logger.warn(
            { retryAfterMs: rateLimitBackoffMs },
            "WhatsApp rate-limited group list (429); using cached groups — longer backoff until retry"
          );
        } else if (status === 428) {
          this.logger.debug(
            { status },
            "skipped group list (428 connection not ready); using cached groups"
          );
        } else {
          this.logger.warn({ error, status }, "failed to fetch groups; returning cached groups");
        }
        return this.groupsCache.rows;
      } finally {
        clearTimeout(timeout);
        this.groupsFetchInFlight = null;
      }
    })();

    return this.groupsFetchInFlight;
  }

  public async newBusinessQr() {
    if (!businessSession) throw new Error("Selecione a sessão Business e reinicie o Atlas.");
    if (this.manualReconnectInFlight) throw new Error("Uma vinculação já está em andamento.");
    this.manualReconnectInFlight = true;
    try {
      clearTimeout(this.reconnectTimer);
      this.waSocketGeneration++;
      this.verifiedBusiness = false;
      this.sock?.end(undefined);
      this.sock = null;
      this.ownJid = "";
      this.authenticatedOwnerJid = "";
      this.ownLidHintJid = "";
      this.latestSessionQr = null;
      this.waConnectionState = "close";
      if (existsSync(AUTH_DIR)) renameSync(AUTH_DIR, AUTH_DIR + ".recovery-" + crypto.randomUUID());
      mkdirSync(AUTH_DIR,{recursive:true});
      this.groupsCache = {at:0,rows:[]};
      this.directoryPhotos.clear();
      saveDirectory(this.groupsCache);
      await this.start();
    } finally { this.manualReconnectInFlight = false; }
  }

  public async resetAuthFolderAndReconnect(): Promise<void> {
    if (businessSession) return this.newBusinessQr();
    this.manualReconnectInFlight = true;
    this.relinkReconnecting = true;
    this.waUiPairingHint = null;
    this.latestSessionQr = null;
    this.groupsCache = { at: 0, rows: [] };
    this.directoryPhotos.clear();
    try { saveDirectory(this.groupsCache); } catch { this.logger.warn("Falha ao limpar o catálogo local."); }
    this.connectedAtMs = 0;
    console.log(
      "Relink: clearing wa_auth/ (same as `bun run relink`) — Baileys will emit a QR for fresh registration."
    );
    try {
      try {
        await this.sock?.logout();
      } catch {
        /* socket may already be dead */
      }
      try {
        this.sock?.end(undefined);
      } catch {
        /* noop */
      }
      this.sock = null;
      this.ownJid = "";
      this.authenticatedOwnerJid = "";
      this.ownLidHintJid = "";
      resetWhatsAppAuth();
      await sleep(600);
      await this.start();
    } catch (err: unknown) {
      this.relinkReconnecting = false;
      const message = boomErrorText(err) || String(err);
      this.waUiPairingHint = `Reconnect failed: ${message}`;
      this.logger.error({ err }, "relink start() failed");
      throw err;
    } finally {
      this.manualReconnectInFlight = false;
    }
  }

  /**
   * Factory reset local runtime state (auth + data + persona + config), then restart WA session.
   * This intentionally wipes inbox/history snapshots and local memory artifacts.
   */
  public async factoryResetAndReconnect(): Promise<void> {
    if (businessSession) throw new Error("A restauração total está indisponível durante a migração Business.");
    this.manualReconnectInFlight = true;
    this.relinkReconnecting = true;
    this.waUiPairingHint = null;
    this.latestSessionQr = null;
    this.groupsCache = { at: 0, rows: [] };
    this.directoryPhotos.clear();
    try { saveDirectory(this.groupsCache); } catch { this.logger.warn("Falha ao limpar o catálogo local."); }
    this.connectedAtMs = 0;
    console.log(
      "Factory reset: clearing wa_auth/, data/, persona/, and config.yaml — Talky will restart from a blank local state."
    );
    try {
      try {
        await this.sock?.logout();
      } catch {
        /* socket may already be dead */
      }
      try {
        this.sock?.end(undefined);
      } catch {
        /* noop */
      }
      this.sock = null;
      this.ownJid = "";
      this.authenticatedOwnerJid = "";
      this.ownLidHintJid = "";
      this.recentOutgoingByChat.clear();
      this.recentIncomingStickersByChat.clear();
      this.stickerRecent.clear();
      this.stickerRecentAudio.clear();
      this.stickerSounds.clear();
      this.groupPermissionCache.clear();
      this.groupsFetchInFlight = null;
      this.groupsRateLimitUntil = 0;
      // Bun sqlite keeps file handles open on Windows; close before deleting data/.
      closeMemoryDb();
      resetTalkyRuntimeState();
      // Reload fresh defaults so in-memory allowlists/modes match wiped config.yaml immediately.
      this.updateConfig(loadConfig());
      await sleep(600);
      await this.start();
    } catch (err: unknown) {
      this.relinkReconnecting = false;
      const message = boomErrorText(err) || String(err);
      this.waUiPairingHint = `Factory reset reconnect failed: ${message}`;
      this.logger.error({ err }, "factory reset start() failed");
      throw err;
    } finally {
      this.manualReconnectInFlight = false;
    }
  }

  /**
   * Same as CLI `bun run relink` + `bun run start`: wipe `wa_auth/` so the next `start()` uses
   * registration mode and WhatsApp sends pairing QRs. A logout-only relink is not enough — if
   * `creds.me` remains on disk, Baileys logs in without `pair-device` and never emits a QR string.
   */
  public async relinkSession(): Promise<void> {
    await this.resetAuthFolderAndReconnect();
  }

  /** Snapshot for `GET /api/status` — Baileys QR string and connection hints. */
  public getUiSessionSnapshot(): {
    whatsappQr: string | null;
    whatsappPairingAccount: { app: string; phone?: string };
    whatsappNeedsQr: boolean;
    whatsappConnected: boolean;
    whatsappConnection: "open" | "close" | "connecting" | null;
    /** Human-readable pairing / failure context for the web Actions page. */
    whatsappUiNote: string | null;
  } {
    const connected =
      this.waConnectionState === "open" && Boolean(this.sock?.user?.id);
    const whatsappUiNote =
      this.waUiPairingHint ??
      (this.relinkReconnecting &&
      this.latestSessionQr === null &&
      this.waConnectionState !== "open"
        ? "Reconnecting after logout — a QR should appear here or in the Talky terminal shortly."
        : null);
    return {
      whatsappQr: this.latestSessionQr,
      whatsappPairingAccount: businessSession ? { app: "WhatsApp Business do Atlas", phone: loadIdentity()?.bot } : { app: "WhatsApp pessoal da sessão anterior", phone: loadIdentity()?.owner },
      whatsappNeedsQr: this.latestSessionQr !== null,
      whatsappConnected: connected,
      whatsappConnection: this.waConnectionState,
      whatsappUiNote
    };
  }

  public async repairSession(): Promise<void> {
    if (this.sock) {
      this.sock.end(undefined);
    }
  }

  private resolveContactDisplayName(jid: string, pushName?: string): string | undefined {
    const blockedValues = new Set(this.possibleContactKeys(jid).map((value) => value.toLowerCase()));
    const candidates: string[] = [];

    const maybePushName = this.normalizeContactName(pushName, blockedValues);
    if (maybePushName) {
      candidates.push(maybePushName);
    }

    const storeContacts = this.sock?.store?.contacts as Record<string, unknown> | undefined;
    if (storeContacts) {
      for (const key of this.possibleContactKeys(jid)) {
        const entry = storeContacts[key] as
          | {
              name?: string;
              notify?: string;
              verifiedName?: string;
              short?: string;
              vname?: string;
              subject?: string;
            }
          | undefined;
        if (!entry) continue;
        for (const value of [
          entry.name,
          entry.notify,
          entry.verifiedName,
          entry.short,
          entry.vname,
          entry.subject
        ]) {
          const normalized = this.normalizeContactName(value, blockedValues);
          if (normalized) candidates.push(normalized);
        }
      }
    }

    return candidates[0];
  }

  private possibleContactKeys(jid: string): string[] {
    const keys = new Set<string>();
    const normalized = jidNormalizedUser(jid);
    if (jid) keys.add(jid);
    if (normalized) keys.add(normalized);
    const linked = this.styleScope(jid);
    if (linked) keys.add(linked);
    return [...keys];
  }

  private normalizeContactName(
    value: string | undefined,
    blockedValues: Set<string>
  ): string | undefined {
    const normalized = compactText(value ?? "");
    if (!normalized) return undefined;
    const lowered = normalized.toLowerCase();
    if (lowered === "unknown" || lowered === "null" || lowered === "undefined") {
      return undefined;
    }
    if (blockedValues.has(lowered)) return undefined;
    return normalized;
  }

  private async handleMessage(raw: BaileysMessage): Promise<void> {
    if (!this.sock) return;
    if (!raw?.message || this.config.emergencyPause) return;
    const remoteJid = raw?.key?.remoteJid as string | undefined;
    if (!remoteJid) return;
    if (remoteJid === "status@broadcast") return;
    if (remoteJid.endsWith("@newsletter") || remoteJid.endsWith("@broadcast")) {
      this.logger.info({ msgId: raw?.key?.id, chatJid: remoteJid }, "skipping newsletter/broadcast");
      return;
    }

    // Self-chat detection: fromMe=true AND remoteJid is one of our own identities
    // (ownJid, socket user jid, or any selfSenderJids entry — covers phone and @lid
    // forms). In groups remoteJid ends with @g.us so this never matches there.
    if (businessSession && (!this.verifiedBusiness || raw.key.fromMe)) return;
    const identity = businessSession ? this.identityRole(remoteJid) : "user";
    const isSelfChat = !remoteJid.endsWith("@g.us") &&
      (businessSession ? identity === "owner" : raw?.key?.fromMe === true && this.isSelfSenderJid(remoteJid));

    if (isSelfChat && !businessSession && !this.config.selfChatEnabled) {
      this.logger.info(
        { msgId: raw?.key?.id, chatJid: remoteJid },
        "skipping self-chat (selfChatEnabled=false)"
      );
      return;
    }

    const privateImage = Boolean(raw.message.viewOnceMessage || raw.message.viewOnceMessageV2 || raw.message.viewOnceMessageV2Extension);
    const content = normalizeMessageContent(raw.message);
    if (content) raw = { ...raw, message: content };
    const group = remoteJid.endsWith("@g.us");
    const permission = this.evaluateChatPolicy(remoteJid, group);
    if (!permission.allowed || (!group && this.isSelfSenderJid(remoteJid) && !isSelfChat)) {
      recordDecision(remoteJid, permission.allowed ? "Mensagem do número proprietário sem marcação de envio próprio." : permission.reason);
      this.logger.info({ group, fromMe: raw.key.fromMe === true,
        reason: permission.allowed ? "owner_message_without_from_me" : permission.reason }, "WhatsApp message filtered by chat policy");
      if (!group && !this.isSelfSenderJid(remoteJid)) {
        const label = this.resolveContactDisplayName(remoteJid, raw.pushName) || undefined;
        recordUnauthorized(remoteJid, false, permission.reason, label);
      }
      return;
    }
    if (raw.key.id && this.sentMessageIds.has(raw.key.id)) return;
    if (remoteJid.endsWith("@g.us") && raw.key.id) {
      if (this.receivedGroupIds.has(raw.key.id)) return;
      this.trackGroupId(this.receivedGroupIds, raw.key.id);
    }
    const context = await this.parseIncoming(raw);
    if (!context) return;
    const push = readableParticipant(raw.pushName);
    if (push && !raw.key.fromMe && context.senderJid) {
      const key = context.chatJid+"|"+this.styleScope(context.senderJid);
      this.brainNames.delete(key);
      this.brainNames.set(key,push);
      while(this.brainNames.size>500) this.brainNames.delete(this.brainNames.keys().next().value!);
    }
    this.rememberIncomingSticker(context.chatJid, context.media);
    let incomingText = compactText(context.text || context.media?.caption || "");

    // You sent this from the phone app (not the self-chat notebook) — update inbox + chat files, never run the bot.
    if (raw?.key?.fromMe === true && !isSelfChat && !context.isGroup) {
      const rawPushManual = (raw as { pushName?: string } | undefined)?.pushName;
      const inboxNameManual = context.isGroup
        ? this.resolveGroupLabel(context.chatJid)
        : this.resolveContactDisplayName(context.chatJid, rawPushManual) ?? rawPushManual;
      const policyManual = this.evaluateChatPolicy(context.chatJid, context.isGroup);
      if (!policyManual.allowed && policyManual.reason !== "self message") {
        recordUnauthorized(
          context.chatJid,
          context.isGroup,
          policyManual.reason,
          inboxNameManual || undefined,
          incomingText || undefined
        );
      }
      if (this.config.recordManualOutboundMessages) {
        const ownerJid = this.getEffectiveOwnJid();
        if (ownerJid) {
          this.writeManualOutboundHistory(context, ownerJid);
        }
      }
      this.logger.info(
        { msgId: raw?.key?.id, chatJid: context.chatJid, preview: previewText(incomingText || "[media]") },
        "manual outbound from WhatsApp; skipping bot reply path"
      );
      return;
    }

    if (incomingText && this.isRecentOutgoing(context.chatJid, incomingText)) {
      this.logger.warn(
        { msgId: raw?.key?.id, chatJid: context.chatJid, textPreview: incomingText.slice(0, 80) },
        "skipping echo of recently-sent outgoing message (loop guard)"
      );
      return;
    }
    if (!context.isGroup && !isSelfChat && this.isSelfSender(raw, context.senderJid)) {
      this.logger.info(
        { msgId: raw?.key?.id, chatJid: context.chatJid, senderJid: context.senderJid },
        "skipping own direct message (self sender id)"
      );
      return;
    }
    this.logger.info(
      {
        msgId: raw?.key?.id,
        chatJid: context.chatJid,
        senderJid: context.senderJid,
        isGroup: context.isGroup,
        hasMedia: Boolean(context.media),
        textPreview: (context.text || context.media?.caption || "[media]").slice(0, 120)
      },
      "inbound message received"
    );
    const rawPush = (raw as { pushName?: string } | undefined)?.pushName;
    const inboxName = context.isGroup
      ? this.resolveGroupLabel(context.chatJid)
      : this.resolveContactDisplayName(context.chatJid, rawPush) ?? rawPush;

    const policy = this.evaluateChatPolicy(context.chatJid, context.isGroup);
    if (!policy.allowed) {
      if (policy.reason !== "self message") {
        recordUnauthorized(
          context.chatJid,
          context.isGroup,
          policy.reason,
          inboxName || undefined,
          incomingText || undefined
        );
      }
      if (this.config.appendHistoryForDisallowedChats) {
        this.writeHistory(context, "incoming");
      }
      this.logger.info(
        {
          msgId: raw?.key?.id,
          chatJid: context.chatJid,
          senderJid: context.senderJid,
          reason: policy.reason
        },
        "skipping message: chat not allowed by config"
      );
      return;
    }
    this.logger.info(
      { msgId: raw?.key?.id, chatJid: context.chatJid, senderJid: context.senderJid, reason: policy.reason },
      "chat allowed by policy"
    );

    const privateMedia = privateImage || !!raw.message?.imageMessage?.viewOnce || !!raw.message?.audioMessage?.viewOnce;
    if (!privateMedia && !raw.key.fromMe && !guardianPaused() && this.conversationPolicy(remoteJid).stickerLearning === true &&
        this.conversationPolicy(remoteJid).stickers !== false && context.media?.kind==="sticker") {
      try {
        const quoted = raw.message?.stickerMessage?.contextInfo;
        const description = !quoted?.remoteJid || quoted.remoteJid===remoteJid ? quoted?.quotedMessage?.conversation ?? quoted?.quotedMessage?.extendedTextMessage?.text : "";
        learnSticker(context.media.bytes,remoteJid,description ?? "");
      } catch { stickerLibraryError("Não consegui guardar uma figurinha para revisão."); }
    }
    const named = directAddress(incomingText,this.config.botName);
    const settings = this.conversationPolicy(remoteJid);
    const explicitReaction = explicitLibrarySticker(incomingText);
    const categoryReaction = settings.naturalTools !== false && settings.naturalIntents !== false &&
      (!context.isGroup || named !== undefined || context.mentionedMe)
      ? requestedStickerCategory((named ?? incomingText).replace(/@\d+/gu,"").trim()) : undefined;
    if (explicitReaction || categoryReaction) {
      if (settings.stickers === false || guardianPaused() ||
          (explicitReaction && settings.commands === false) ||
          !groupTrigger(settings.replyMode,incomingText,context.mentionedMe) || !takeConversationTurn(remoteJid,settings.dailyLimit)) return;
      const id = explicitReaction ?? chooseStickers(remoteJid,[],"").find(item=>item.category===categoryReaction)?.id;
      const sent = id ? await this.sendLibraryReaction(remoteJid,id,raw,true) : false;
      if (!sent && this.sock && !guardianPaused() && this.evaluateChatPolicy(remoteJid,context.isGroup).allowed &&
          (!context.isGroup || (await this.checkGroupSendPermission(remoteJid)).allowed)) {
        await this.sock.sendMessage(remoteJid,{text:"Essa figurinha não está disponível aqui agora."},{quoted:raw});
      }
      return;
    }
    if (await this.handleSticker(context, raw, incomingText, isSelfChat, privateMedia)) return;
    if (await this.handleNatural(context, raw, incomingText, isSelfChat, privateMedia)) return;
    if (!privateMedia && await this.handleVision(context, raw, incomingText, isSelfChat)) return;

    if (context.isGroup) {
      const room = this.conversationPolicy(context.chatJid);
      const detected = room.commands === false && incomingText.trim().startsWith("!")
        ? undefined : parseGroupCommand(incomingText, context.mentionedMe, this.config.botName);
      const command = groupTrigger(room.replyMode, incomingText, context.mentionedMe)
        ? detected ?? (room.replyMode === "automatic" && /^(?:e (?:a[ií]|ent[aã]o)|fala com a gente)[,!?\s]*$/iu.test(incomingText) && !raw.key.fromMe && !incomingText.trim().startsWith("!")
          ? { name: "atlas", input: incomingText } : undefined)
        : undefined;
      if (!command && this.shouldSkipInboundDuringStartupGrace(raw)) {
        recordDecision(context.chatJid, "Período inicial de conexão.");
        return;
      }
      if (room?.history !== false && (!raw.key.fromMe || command || this.config.recordManualOutboundMessages)) {
        if (raw.key.fromMe && !command) this.writeManualOutboundHistory(context, this.getEffectiveOwnJid());
        else this.writeHistory(context, "incoming");
      }
      if (!command || guardianPaused()) {
        recordDecision(context.chatJid, guardianPaused() ? "Guardian pausado." :
          detected && room.replyMode === "mention" ? "O grupo exige menção ao Atlas." :
          detected && room.replyMode === "commands" ? "O grupo exige comando com !." :
          room.commands === false && incomingText.trim().startsWith("!") ? "Comandos desabilitados." : "Sem comando reconhecido ou chamada ao Atlas.");
      } else {
        await this.handleGroupCommand(command, context, raw);
      }
      return;
    }

    if (!isSelfChat && this.shouldSkipInboundDuringStartupGrace(raw)) {
      this.logger.info(
        { msgId: raw?.key?.id, chatJid: context.chatJid },
        "skipping allowed chat during startup grace (suppress reply/history)"
      );
      return;
    }

    if (isSelfChat && !incomingText && context.media?.kind === "audio" &&
        !this.shouldMediateWithClaude(context.chatJid)) {
      incomingText = await transcribeAudio(context.media.bytes, context.media.mimeType, {
        env: this.env,
        gemini: this.gemini,
        geminiModel: this.config.model
      });
      if (!incomingText) {
        await this.sendReplies(context.chatJid, ["Não consegui interpretar este áudio. Tente reenviar ou escreva o pedido."], raw, context.senderJid);
        return;
      }
      context.text = incomingText;
    }

    if (businessSession && (identity === "owner" || identity === "administrator") && /^!(?:pausar|retomar)\s*$/iu.test(incomingText)) {
      const paused = /^!pausar/iu.test(incomingText);
      pauseGuardian(paused);
      await this.sendReplies(context.chatJid,[paused ? "Novas tarefas pausadas." : "Novas tarefas retomadas."],raw,context.senderJid);
      return;
    }
    if (isSelfChat && /^!(?:status|diagn[oó]stico|uptime|apis|backup|reiniciar)(?:\s|$)/iu.test(incomingText)) {
      const text = incomingText.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu,"");
      let response: string;
      let restart = false;
      if (text === "!reiniciar confirmar" && this.restartConfirmationUntil > Date.now() && process.env.ATLAS_SUPERVISOR_ID) {
        this.restartConfirmationUntil = 0;
        response = "Reinicialização confirmada.";
        restart = true;
      } else if (text.startsWith("!reiniciar")) {
        this.restartConfirmationUntil = Date.now()+60_000;
        response = process.env.ATLAS_SUPERVISOR_ID ? "Envie !reiniciar confirmar em até 60 segundos." :
          "Inicie com bun run start:guardian para reiniciar pelo WhatsApp.";
      } else if (text === "!backup") {
        try { response = "Backup local criado. ID: " + createBackup().id; }
        catch { response = "Não consegui criar o backup. Consulte o Guardian."; }
      } else if (text === "!apis") {
        response = Object.entries(apiUsage()).map(([name, v]) => name + " · " +
          (v.lastSuccess ?? "sem sucesso registrado") + (v.lastError ? " · última falha: " + v.lastError : "")).join("\n") ||
          "As APIs ainda não foram utilizadas neste processo.";
      } else {
        const m = guardianMetrics();
        response = "ATLAS GUARDIAN · " + m.uptimeSeconds + " s online";
        if (text !== "!uptime") response += "\nWhatsApp: " + (this.waConnectionState ?? "sem estado") +
          "\nRecebidas: " + m.intake.received + " · Encaminhadas: " + m.intake.routed +
          "\nNovas tarefas: " + (m.paused ? "pausadas" : "ativas");
        if (text === "!diagnostico") response += "\n\nEventos recentes:\n" +
          (m.events.slice(0,5).map(event => event.category + " · " + event.event).join("\n") || "Nenhum evento registrado.");
      }
      await this.sendReplies(context.chatJid,[response],raw,context.senderJid);
      if (restart) guardianRestart();
      return;
    }
    if (guardianPaused()) return;

    if (isSelfChat && incomingText) {
      const prefs = this.conversationPolicy(context.chatJid);
      const prompt = incomingText.startsWith("/") || (prefs.naturalIntents !== false && prefs.naturalTools !== false) ? imageIntent(incomingText) : undefined;
      const hasPhoto = Boolean(context.media?.kind === "image" || raw.message?.imageMessage ||
        raw.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage);
      const editing = imageEditingIntent(incomingText) && (prompt !== undefined || hasPhoto);
      if (editing || prompt !== undefined) {
        this.writeHistory(context, "incoming");
        if (editing || hasPhoto) {
          await this.sendReplies(context.chatJid, ["A API da Imajinarium aceita geração por texto. Para criar uma nova imagem, envie /img seguido da descrição."], raw, context.senderJid);
        } else if (prompt) {
          await this.sendImageStudio(context.chatJid, prompt, raw);
        } else {
          await this.sendReplies(context.chatJid, ["Descreva a imagem em até 2.000 caracteres. Exemplo /img um cachorro astronauta"], raw, context.senderJid);
        }
        return;
      }
    }

    if (isSelfChat && incomingText) {
      if (/^!help$/i.test(incomingText)) {
        await this.sendReplies(context.chatJid, [groupHelp], raw, context.senderJid);
        return;
      }
      const prefs = this.conversationPolicy(context.chatJid);
      const query = incomingText.startsWith("!") || (prefs.naturalIntents !== false && prefs.naturalTools !== false) ? searchIntent(incomingText) : undefined;
      if (query) {
        this.writeHistory(context, "incoming");
        await this.sendSearchPanel(context.chatJid, query, raw);
        return;
      }
    }

    if (isSelfChat && (businessSession || this.config.selfChatEnabled) && incomingText) {
      // Slash commands (/help, /remind, …) keep the built-in assistant; when the Claude
      // mediator is on, every other self-message falls through to the mediator hook below
      // so Claude is the one replying in your own DM.
      const slashCommand = incomingText.trimStart().startsWith("/");
      const mediateSelfChat = !slashCommand && this.shouldMediateWithClaude(context.chatJid);
      if (!mediateSelfChat) {
        this.writeHistory(context, "incoming");
        const handled = await this.handleSelfChatMessage(context, incomingText, raw);
        if (handled) return;
      }
    }

    if (!isSelfChat && !context.isGroup) {
      // Check the explicit opt-in before any AI call, including this isolated flow.
      if (this.config.emergencyPause || this.config.directChatMode === "none" ||
          !(businessSession && identity === "administrator") && !isDirectJidAllowed(context.chatJid, this.config.autoReplyDirectJids) ||
          !incomingText || raw.key.fromMe) return;
      const room = this.conversationPolicy(context.chatJid);
      if (room?.history !== false) this.writeHistory(context, "incoming");
      const command = room.commands !== false && incomingText.trim().startsWith("!")
        ? parseGroupCommand(incomingText, false, this.config.botName) : undefined;
      if (command && groupTrigger(room.replyMode, incomingText, context.mentionedMe)) {
        await this.handleGroupCommand(command, context, raw);
        return;
      }
      const skipReason = room.ai === false ? "IA desativada para este contato." :
        room.replyMode === "commands" ? "O contato exige comando com !." :
        room.replyMode === "mention" && !context.mentionedMe ? "O contato exige menção ao Atlas." :
        !takeConversationTurn(context.chatJid, room.dailyLimit) ? "Limite diário de solicitações da conversa atingido." : undefined;
      if (skipReason) {
        recordDecision(context.chatJid, skipReason);
        return;
      }
      const answer = await this.conversationText(incomingText,context.chatJid,undefined,this.conversationContext(context.chatJid,incomingText,raw),true)
        .catch(() => ({reply:"As inteligências artificiais estão indisponíveis no momento.",repeated:false}));
      if ((answer.reply || ("stickerId" in answer && answer.stickerId)) && !this.config.emergencyPause &&
          this.evaluateChatPolicy(context.chatJid,false).allowed) {
        if (answer.reply) await this.sendReplies(context.chatJid, [answer.reply], raw, context.senderJid);
        const stickerSent = "stickerId" in answer && answer.stickerId
          ? await this.sendLibraryReaction(context.chatJid,answer.stickerId,raw) : false;
        if (!answer.reply && !stickerSent) await this.sendReplies(context.chatJid,["Não consegui enviar a figurinha agora."],raw,context.senderJid);
        if (answer.reply && this.canLearnConversation(context.chatJid) && !answer.repeated && !answer.reply.startsWith("As inteligências artificiais estão indisponíveis")) observePersonalStyle(incomingText, [answer.reply], this.styleScope(context.chatJid));
      }
      return;
    }

    this.logMinimalFlow(
      "USER",
      `${context.chatJid} | msg: ${previewText(context.text || context.media?.caption || "[media]")}`,
      context.senderJid
    );

    this.writeHistory(context, "incoming");
    const incomingPushName = (raw as { pushName?: string } | undefined)?.pushName;
    if (context.isGroup) {
      ensureGroupProfile(context.chatJid);
      ensureContactProfile(
        context.senderJid,
        this.resolveContactDisplayName(context.senderJid, incomingPushName)
      );
    } else {
      ensureContactProfile(
        context.chatJid,
        this.resolveContactDisplayName(context.chatJid, incomingPushName)
      );
    }

    // Claude mediator bridge: queue this message (attachment persisted to disk) so an
    // external Claude Code agent can pull it and reply through this live session.
    if (this.shouldMediateWithClaude(context.chatJid)) {
      const queued = await this.enqueueForClaudeMediator(context, raw, {
        chatName: inboxName ?? undefined,
        senderName: context.isGroup
          ? this.resolveContactDisplayName(context.senderJid, incomingPushName)
          : inboxName ?? undefined
      });
      if (queued && this.config.claudeMediatorExclusive) {
        this.aiStage("CLAUDE", `queued for Claude mediator (exclusive) — ${context.chatJid}`);
        this.logMinimalFlow(
          "AI",
          `${context.chatJid} | queued for Claude mediator`,
          context.senderJid
        );
        await this.persistIncomingAutoMemory(context);
        return;
      }
    }

    const recentHistory = readRecentChatHistory(context.chatJid, this.config.historyWindow);
    const recentSenderMessages = readRecentSenderMessages(
      context.chatJid,
      context.senderJid,
      this.config.senderHistoryWindow
    );
    const memoryQuery = context.text || context.media?.caption || "general";
    const memories = await this.memory.retrieve(
      context.senderJid,
      memoryQuery,
      this.config.memoryTopK
    );
    this.aiStage(
      "THINK",
      `processing ${context.chatJid} (${context.senderJid}) and scoring reply`
    );
    this.logMinimalFlow("AI", `${context.chatJid} | thinking...`, context.senderJid);
    this.logger.info(
      {
        msgId: raw?.key?.id,
        chatJid: context.chatJid,
        senderJid: context.senderJid,
        historyCount: recentHistory.length,
        senderHistoryCount: recentSenderMessages.length,
        memoryCount: memories.length
      },
      "tracking inbound context"
    );

    const decision = context.isGroup
      ? this.config.alwaysReplyInAllowedGroups
        ? "YES"
        : await decideReply({
            gemini: this.gemini,
            config: this.config,
            botName: this.config.botName,
            isGroup: context.isGroup,
            mentionedMe: context.mentionedMe,
            messageText: context.text || context.media?.caption || "[media]",
            recentHistory,
            memories
          })
      : "YES";
    this.logger.info(
      {
        msgId: raw?.key?.id,
        chatJid: context.chatJid,
        senderJid: context.senderJid,
        decision
      },
      "reply decision computed"
    );
    this.aiStage("DECISION", `${decision} for ${context.chatJid}`);
    if (!context.isGroup) {
      this.aiStage("DECISION", `1:1 chat forced YES for ${context.chatJid}`);
    } else if (this.config.alwaysReplyInAllowedGroups) {
      this.aiStage("DECISION", `group forced YES (alwaysReplyInAllowedGroups=true)`);
    }

    appendDecisionLog(
      `${new Date().toISOString()} | chat=${context.chatJid} | sender=${context.senderJid} | decision=${decision}`
    );

    if (decision !== "YES") {
      this.aiStage("SKIP", `${decision} -> no reply for ${context.chatJid}`);
      this.logger.info(
        { msgId: raw?.key?.id, chatJid: context.chatJid, senderJid: context.senderJid, decision },
        "no outgoing reply for this inbound message"
      );
      return;
    }
    if (context.isGroup && !this.canSendMoreToday()) {
      this.aiStage("SKIP", `daily limit reached for ${context.chatJid}`);
      this.logger.info(
        { msgId: raw?.key?.id, chatJid: context.chatJid },
        "skipping reply: daily limit reached"
      );
      appendDecisionLog(`${new Date().toISOString()} | skipped: daily limit reached`);
      return;
    }
    if (context.isGroup && this.config.askBeforeReply && !context.mentionedMe) {
      this.aiStage("SKIP", `askBeforeReply enabled for ${context.chatJid}`);
      this.logger.info(
        { msgId: raw?.key?.id, chatJid: context.chatJid },
        "skipping reply: askBeforeReply mode"
      );
      appendDecisionLog(`${new Date().toISOString()} | defer: askBeforeReply mode`);
      return;
    }

    if (context.isGroup) {
      const permission = await this.checkGroupSendPermission(context.chatJid);
      if (!permission.allowed) {
        this.aiStage("SKIP", `cannot send to group: ${permission.reason}`);
        this.logger.warn(
          {
            msgId: raw?.key?.id,
            chatJid: context.chatJid,
            reason: permission.reason
          },
          "skipping reply: no group send permission"
        );
        appendDecisionLog(
          `${new Date().toISOString()} | skipped: no group send permission | chat=${context.chatJid} | reason=${permission.reason}`
        );
        return;
      }
    }

    const replyResult = await this.generateReply(context, memories, recentHistory);
    const reply = replyResult.replyText;

    if (!reply && replyResult.sentViaTools > 0) {
      this.aiStage(
        "SENT",
        `tool actions sent ${replyResult.sentViaTools} message(s) to ${context.chatJid}`
      );
      this.sentCount += 1;
      return;
    }

    if (!reply && context.isGroup) {
      this.aiStage("SKIP", `model returned NO_REPLY for ${context.chatJid}`);
      this.logger.info(
        { msgId: raw?.key?.id, chatJid: context.chatJid, senderJid: context.senderJid },
        "model returned NO_REPLY/empty output"
      );
      return;
    }
    const finalReply = reply || this.directFallbackReply(context.text);
    if (!reply) {
      this.aiStage("REPLY", `using fallback direct reply for ${context.chatJid}`);
    }
    this.logger.info(
      {
        msgId: raw?.key?.id,
        chatJid: context.chatJid,
        senderJid: context.senderJid,
        replyPreview: finalReply.slice(0, 120)
      },
      "reply generated, sending now"
    );
    this.logMinimalFlow("AI", `${context.chatJid} | draft: ${previewText(finalReply)}`, context.senderJid);
    const messageChunks = splitReplyOutputToMessages(finalReply);
    this.aiStage(
      "REPLY",
      `sending ${messageChunks.length} msg(s) to ${context.chatJid}: ${messageChunks[0]?.slice(0, 80) ?? ""}`
    );

    await this.sendReplies(context.chatJid, messageChunks, raw, context.senderJid);
    this.sentCount += 1;

    await this.persistIncomingAutoMemory(context);
  }

  private async sendReplies(
    chatJid: string,
    texts: string[],
    quoted: BaileysMessage,
    senderJid: string
  ): Promise<void> {
    if (!this.sock) return;
    if (texts.length === 0) return;

    const delay = randomBetween(this.config.minReplyDelayMs, this.config.maxReplyDelayMs);
    await this.sock.sendPresenceUpdate("composing", chatJid);
    await sleep(delay);
    await this.sock.sendPresenceUpdate("paused", chatJid);

    for (let index = 0; index < texts.length; index += 1) {
      const text = this.messageStudio(chatJid,texts[index] ?? "");
      if (!text.trim()) continue;
      if (index > 0) {
        await sleep(randomBetween(550, 1300));
      }
      await this.sendChunkWithRetry({
        chatJid,
        text,
        quoted: index === 0 && !chatJid.endsWith("@g.us") ? quoted : undefined
      });
      this.logger.info(
        {
          chatJid,
          quotedMsgId: quoted?.key?.id,
          part: index + 1,
          totalParts: texts.length,
          textPreview: text.slice(0, 120)
        },
        "reply sent"
      );
      this.logMinimalFlow("ME", `${chatJid} | sent: ${previewText(text)}`, senderJid);
      this.rememberOutgoing(chatJid, text);
      const out: MessageRecord = {
        chatJid,
        senderJid: this.ownJid || "me",
        timestampISO: new Date().toISOString(),
        role: "outgoing",
        text
      };
      if (this.config.conversationPolicies[chatJid]?.history !== false) appendChatHistory(out);
    }
    this.aiStage("SENT", `sent ${texts.length} msg(s) to ${chatJid}`);
  }

  /** Heuristic prefilter + Gemini classification, dedup, per-contact profile line, owner copy in groups. */
  private async persistIncomingAutoMemory(context: IncomingContext): Promise<void> {
    const prefilter = inferMemoryFact(context.text);
    if (!prefilter) return;

    let fact = prefilter;
    let confidence = 0.7;

    const extracted = await classifyMessageForMemory(this.gemini, this.config.model, context.text, {
      senderJid: context.senderJid,
      isGroup: context.isGroup,
      chatLabel: context.groupName
    });
    if (extracted) {
      if (!extracted.store || !extracted.fact.trim()) return;
      fact = extracted.fact.trim();
      confidence = extracted.confidence;
    }

    if (!(await this.memory.isNearDuplicate(context.senderJid, fact))) {
      await this.memory.remember(context.senderJid, fact, "chat_auto", { confidence });
      appendExtractedFactToContactProfile(context.senderJid, fact);
    }

    if (context.isGroup && this.ownJid) {
      const senderLabel = this.resolveGroupLabel(context.senderJid);
      const groupLabel = this.resolveGroupLabel(context.chatJid);
      const ownerFact = `[from ${senderLabel} in ${groupLabel}] ${fact}`;
      const dupOwner = await this.memory.isNearDuplicate(this.ownJid, ownerFact);
      if (!dupOwner) {
        await this.memory.remember(this.ownJid, ownerFact, "group_mention", { confidence });
      }
    }
  }

  private async sendChunkWithRetry(args: {
    chatJid: string;
    text: string;
    quoted?: BaileysMessage;
  }): Promise<void> {
    if (!this.sock) return;
    const { chatJid, text, quoted } = args;

    const attempts: Array<{ quoted?: BaileysMessage }> = quoted
      ? [{ quoted }, {}, {}]
      : [{}, {}, {}];
    let lastError: unknown = undefined;
    const isGroup = chatJid.endsWith("@g.us");

    // Pre-warm group sessions before the first attempt — clears stale
    // sender-key-memory and refreshes device sessions so the first send has
    // a clean slate. Without this, cached "already delivered" flags cause
    // encrypt() to throw "No sessions" on first attempt.
    if (isGroup) {
      await this.warmSessionsForChat(chatJid);
    }

    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i] ?? {};
      try {
        this.logger.info(
          {
            chatJid,
            attempt: i + 1,
            usingQuote: Boolean(attempt.quoted),
            textPreview: text.slice(0, 80)
          },
          "sending message chunk"
        );
        if (attempt.quoted) {
          await this.sock.sendMessage(
            chatJid,
            { text },
            { quoted: attempt.quoted, useCachedGroupMetadata: false }
          );
        } else {
          await this.sock.sendMessage(chatJid, { text }, { useCachedGroupMetadata: false });
        }
        return;
      } catch (error) {
        lastError = error;
        const errorName = (error as { name?: string } | undefined)?.name;
        const errData = (error as { data?: unknown } | undefined)?.data;
        const errStatus = (error as { output?: { statusCode?: number } } | undefined)?.output
          ?.statusCode;
        const is406 =
          errData === 406 ||
          String((error as { message?: string } | undefined)?.message ?? "").includes(
            "not-acceptable"
          );
        if (errorName === "SessionError" || (isGroup && is406)) {
          await this.warmSessionsForChat(chatJid);
        }
        const willRetry = i < attempts.length - 1;
        this.logger.warn(
          {
            chatJid,
            willRetry,
            attempt: i + 1,
            errorName,
            errorData: errData,
            errorStatusCode: errStatus,
            errorMessage: (error as { message?: string } | undefined)?.message
          },
          "send chunk failed"
        );
        if (!willRetry) break;
        await sleep(randomBetween(700, 1400));
      }
    }

    throw lastError instanceof Error ? lastError : new Error("failed to send message chunk");
  }

  private async warmSessionsForChat(chatJid: string): Promise<void> {
    if (!this.sock) return;
    try {
      const sock = this.sock as {
        assertSessions?: (jids: string[], force: boolean) => Promise<unknown>;
        getUSyncDevices?: (
          jids: string[],
          useCache: boolean,
          ignoreZeroDevices: boolean
        ) => Promise<Array<{ user: string; device?: number }>>;
        groupMetadata?: (jid: string) => Promise<any>;
        authState?: { keys?: { set?: (data: Record<string, any>) => Promise<void> | void } };
      };
      if (typeof sock.assertSessions !== "function") return;

      if (chatJid.endsWith("@g.us")) {
        const meta = await sock.groupMetadata?.(chatJid);
        const participantJids: string[] = (meta?.participants ?? [])
          .map((p: { id?: string }) => p?.id)
          .filter((jid: string | undefined): jid is string => Boolean(jid))
          .filter((jid: string) => !this.isSelfSenderJid(jid));

        // Clear stale sender-key-memory so Baileys re-sends sender key distribution
        // to every device on the next sendMessage (otherwise encrypt() throws
        // "No sessions" when a cached entry says "already sent" but the signal
        // session underneath is actually missing).
        try {
          await sock.authState?.keys?.set?.({ "sender-key-memory": { [chatJid]: {} } });
        } catch (clearError) {
          this.logger.warn({ chatJid, error: clearError }, "failed to clear sender-key-memory");
        }

        // Warm device-level sessions via USync — user-level JIDs aren't what
        // Baileys actually encrypts against.
        const isLidGroup = participantJids.some((jid) => jid.endsWith("@lid"));
        let deviceJids: string[] = [];
        if (typeof sock.getUSyncDevices === "function" && participantJids.length > 0) {
          try {
            const devices = await sock.getUSyncDevices(participantJids, false, false);
            deviceJids = devices.map(({ user, device }) => {
              const server = isLidGroup ? "lid" : "s.whatsapp.net";
              return device ? `${user}:${device}@${server}` : `${user}@${server}`;
            });
          } catch (usyncError) {
            this.logger.warn({ chatJid, error: usyncError }, "USync device fetch failed, falling back to participant JIDs");
          }
        }
        const jidsToWarm = deviceJids.length > 0 ? deviceJids : participantJids;
        if (jidsToWarm.length === 0) return;
        await sock.assertSessions(jidsToWarm, true);
        return;
      }
      const directJid = jidNormalizedUser(chatJid);
      if (!directJid) return;
      await sock.assertSessions([directJid], true);
    } catch (error) {
      this.logger.warn({ chatJid, error }, "session warmup failed");
    }
  }

  private async checkGroupSendPermission(
    chatJid: string,
    forceRefresh = false
  ): Promise<{ allowed: boolean; reason: string }> {
    if (!this.sock) return { allowed: false, reason: "socket not ready" };
    const now = Date.now();
    const cached = this.groupPermissionCache.get(chatJid);
    if (!forceRefresh && cached && now - cached.ts < 60_000) {
      return { allowed: cached.allowed, reason: cached.reason };
    }

    try {
      const metadata = await this.sock.groupMetadata(chatJid);
      const announce = Boolean((metadata as { announce?: boolean } | undefined)?.announce);
      const participants = ((metadata as { participants?: Array<{ id?: string; admin?: string }> })
        ?.participants ?? []) as Array<{ id?: string; admin?: string }>;
      const own = participants.find((p) => p?.id && this.isSelfSenderJid(p.id));
      const isAdmin = own?.admin === "admin" || own?.admin === "superadmin";
      const allowed = !announce || isAdmin;
      const reason = allowed
        ? announce
          ? "group is announce-only but account is admin"
          : "group allows all members to send"
        : "Grupo restrito a administradores e a conta do Atlas não é administradora.";

      this.groupPermissionCache.set(chatJid, { ts: now, allowed, reason });
      this.logger.info(
        {
          chatJid,
          announce,
          ownParticipant: own?.id ?? null,
          ownAdminRole: own?.admin ?? null,
          participantCount: participants.length,
          allowed,
          reason
        },
        "group send permission check"
      );
      return { allowed, reason };
    } catch (error) {
      const reason = `failed to read group metadata: ${
        (error as { message?: string } | undefined)?.message ?? "unknown"
      }`;
      this.logger.warn({ chatJid, error }, "group send permission check failed");
      return { allowed: true, reason };
    }
  }

  private async generateReply(
    context: IncomingContext,
    memories: MemoryItem[],
    recentHistory: string[]
  ): Promise<{ replyText: string; sentViaTools: number }> {
    const recentSenderMessages = readRecentSenderMessages(
      context.chatJid,
      context.senderJid,
      this.config.senderHistoryWindow
    );
    const ownRecentMessages = readRecentOutgoingMessages(
      context.chatJid,
      this.config.selfHistoryWindow
    );
    const persona = loadPersonaContext({
      chatJid: context.chatJid,
      senderJid: context.senderJid,
      isGroup: context.isGroup
    });

    const system = buildReplySystemPrompt({
      botName: this.config.botName,
      memories,
      recentHistory,
      recentSenderMessages,
      ownRecentMessages,
      persona,
      isGroup: context.isGroup
    });

    const stickerModeInstruction =
      this.config.stickerReplyMode === "always-sticker"
        ? "Default behavior: use sticker actions first. Prefer send_sticker and send_klipy_gif for reactions; use plain text only when sticker/GIF cannot carry the intent."
        : this.config.stickerReplyMode === "explicit-only"
        ? "Use send_sticker only when user explicitly asks for a sticker/reaction."
        : "Prefer sticker-based reactions for emotional/chill replies; use text for factual or complex replies.";

    const toolInstructionLines = [
      "You may use tools when useful:",
      "- list_available_tools: list exact callable tool names currently available.",
      "- list_local_files: inspect allowed local folders.",
      "- read_local_file: read an allowed file within size limits.",
      "- share_local_file: send local file(s) to chat; folder path can send multiple images/files.",
      "- send_sticker: send a sticker from recent incoming or local sticker pack.",
      "- send_voice_reply: send PTT-style voice note from text.",
      "- send_image_reply: generate and send an image reply.",
      "- send_meme_reply: generate and send meme-style image reaction.",
      "- send_styled_quote_card: generate and send stylish quote-card image.",
      "- send_voice_plus_text: send voice note and short text together.",
      "- send_reaction_combo: auto-choose sticker, GIF, or voice reaction by tone.",
      "Prefer sticker-focused tools for reactions: use send_sticker first, then send_gif/send_klipy_gif for animated/contextual GIF reactions when available."
    ];
    if (this.klipy) {
      toolInstructionLines.push(
        "- send_gif / send_klipy_gif: search KLIPY and send one relevant reaction GIF.",
        "If incoming media is animated (gif/video/sticker) and a reaction is needed, prefer send_gif with a short vibe query."
      );
    }
    toolInstructionLines.push(
      "If user asks which tools you can call (for example: tool list, ki ki tool call korte paris), first call list_available_tools and then answer from its result.",
      "Use tools autonomously when needed, and chain multiple tool calls in one reply flow if it improves the result.",
      "When a tool is needed, execute it first and do not pretend it already happened.",
      "Never expose tool syntax or function-call JSON in user-facing chat text.",
      "If you use tools, keep final user-facing text concise or empty when the action itself is enough.",
      "HARD RULE — no narrated tool use: if your reply text mentions or implies sending/sharing a sticker, voice note, GIF, image, meme, or file (phrases like 'sticker pathachchi', 'ekta sticker send kori', 'sending sticker', 'ei nao sticker', 'sending voice', 'wait, sending gif', 'ekhoni pathachchi', etc.), you MUST call the matching tool (send_sticker / send_voice_reply / send_gif / send_image_reply / send_meme_reply / share_local_file) in the SAME turn. Narrating the action without invoking the tool is a failure — either call the tool or don't mention the action."
    );

    const toolInstruction = this.config.toolCallingEnabled ? toolInstructionLines.join("\n") : "";

    const finalSystem = [system, stickerModeInstruction, toolInstruction]
      .filter(Boolean)
      .join("\n\n");

    const audioUnderstanding =
      context.media?.kind === "audio"
        ? await this.describeIncomingAudio(context.media)
        : "";
    const mediaSummary = context.media
      ? `Media: kind=${context.media.kind}, mime=${context.media.mimeType}, file=${context.media.fileName ?? "n/a"}, animated=${context.media.isAnimated ? "yes" : "no"}`
      : "Media: none";

    const parts: GeminiTextPart[] = [
      {
        text: [
          `Incoming message from ${context.senderJid} in ${context.chatJid}:`,
          context.text || context.media?.caption || "[media message]",
          mediaSummary,
          audioUnderstanding ? `Audio insight: ${audioUnderstanding}` : "",
          "Reply naturally. For multi-burst replies, separate chunks with |||."
        ]
          .filter(Boolean)
          .join("\n")
      }
    ];

    if (context.media) {
      parts.push({
        inline_data: {
          mime_type: normalizeGeminiInlineMimeType(context.media.mimeType),
          data: context.media.bytes.toString("base64")
        }
      });
    }

    if (!this.config.toolCallingEnabled) {
      const output = await this.gemini.generate({
        model: this.config.model,
        systemInstruction: finalSystem,
        parts,
        temperature: 0.6,
        maxOutputTokens: 180
      });
      return { replyText: normalizeReplyOutput(output), sentViaTools: 0 };
    }

    const tools = buildToolDeclarations(this.config, {
      enableKlipyGif: Boolean(this.klipy)
    });
    if (tools.length === 0) {
      const output = await this.gemini.generate({
        model: this.config.model,
        systemInstruction: finalSystem,
        parts,
        temperature: 0.6,
        maxOutputTokens: 180
      });
      return { replyText: normalizeReplyOutput(output), sentViaTools: 0 };
    }

    const conversation: GeminiConversationContent[] = [{ role: "user", parts }];
    const maxSteps = Math.max(1, Math.min(8, this.config.toolLoopMaxSteps));
    let sentViaTools = 0;
    const toolRuntime = this.buildToolRuntime(
      context.chatJid,
      context.senderJid,
      tools.map((tool) => tool.name)
    );

    const incomingIntentText = context.text || context.media?.caption || "";
    const explicitTextCalls = parseTextToolCalls(incomingIntentText);
    const explicitVoiceCall = explicitTextCalls.find(
      (call) => call.name === "send_voice_reply" || call.name === "end_voice_reply"
    );
    if (explicitVoiceCall || isExplicitVoiceToolIntent(incomingIntentText)) {
      const voiceArgs = {
        ...(explicitVoiceCall?.args ?? {}),
        text:
          compactText(String(explicitVoiceCall?.args?.text ?? "")) ||
          defaultExplicitVoiceReplyText()
      };

      const explicitVoiceResult = await executeToolCall(
        {
          name: "send_voice_reply",
          args: voiceArgs
        },
        toolRuntime
      );

      if (explicitVoiceResult.sentMessage) {
        return { replyText: "", sentViaTools: sentViaTools + 1 };
      }

      return {
        replyText: `Voice message send failed: ${explicitVoiceResult.message}`,
        sentViaTools
      };
    }

    if (isToolListIntent(context.text || context.media?.caption || "")) {
      const inventoryResult = await executeToolCall(
        {
          name: "list_available_tools",
          args: {}
        },
        toolRuntime
      );
      const names =
        (inventoryResult.data as { tools?: string[] } | undefined)?.tools?.filter(Boolean) ?? [];
      if (names.length > 0) {
        return {
          replyText: `Ami ei tool gula call korte pari:\n- ${names.join("\n- ")}`,
          sentViaTools
        };
      }
    }

    for (let step = 0; step < maxSteps; step += 1) {
      const response = await this.gemini.generateWithTools({
        model: this.config.model,
        systemInstruction: finalSystem,
        contents: conversation,
        tools,
        temperature: 0.58,
        maxOutputTokens: 220
      });

      const fallbackTextCalls =
        response.toolCalls.length === 0
          ? parseTextToolCalls(response.text)
          : [];
      const effectiveToolCalls =
        response.toolCalls.length > 0 ? response.toolCalls : fallbackTextCalls;
      const sanitizedResponseText = stripParsedToolCallText(response.text);

      if (effectiveToolCalls.length === 0) {
        const narratedGifQuery = extractNarratedGifQuery(
          sanitizedResponseText,
          incomingIntentText || context.media?.caption || ""
        );
        if (narratedGifQuery && this.klipy) {
          const gifResult = await executeToolCall(
            {
              name: "send_gif",
              args: {
                query: narratedGifQuery
              }
            },
            toolRuntime
          );
          if (gifResult.sentMessage) {
            sentViaTools += 1;
            appendToolActionLog({
              tool: "tool_planner",
              ok: true,
              chatJid: context.chatJid,
              message: `step=${step + 1} | decision=auto_send_gif | query=${narratedGifQuery}`
            });
            return { replyText: "", sentViaTools };
          }
        }

        appendToolActionLog({
          tool: "tool_planner",
          ok: true,
          chatJid: context.chatJid,
          message: `step=${step + 1} | decision=no_tool_call | text=${compactText(sanitizedResponseText || "(empty)").slice(0, 140)}`
        });
        return {
          replyText: normalizeReplyOutput(sanitizedResponseText),
          sentViaTools
        };
      }

      appendToolActionLog({
        tool: "tool_planner",
        ok: true,
        chatJid: context.chatJid,
        message: `step=${step + 1} | decision=call_tool | names=${effectiveToolCalls
          .map((call) => call.name)
          .join(",")}`
      });

      const toolResults: Array<Record<string, unknown>> = [];
      const functionResponseParts: GeminiConversationPart[] = [];
      for (const call of effectiveToolCalls) {
        const result = await executeToolCall(call, toolRuntime);

        if (result.sentMessage) {
          sentViaTools += 1;
        }

        toolResults.push({
          id: call.id,
          name: call.name,
          ok: result.ok,
          message: result.message,
          sentMessage: Boolean(result.sentMessage),
          dataPreview: this.toolDataPreview(result.data)
        });

        functionResponseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response: {
              ok: result.ok,
              message: result.message,
              sentMessage: Boolean(result.sentMessage),
              dataPreview: this.toolDataPreview(result.data)
            }
          }
        });
      }

      // Use the real SDK parts (including functionCall) so the model knows what it called.
      // Fall back to plain text only if no parts came back (shouldn't happen).
      const modelHistoryParts: GeminiConversationPart[] =
        response.modelParts.length > 0
          ? response.modelParts
          : [{ text: sanitizedResponseText || `Executed ${effectiveToolCalls.length} tool call(s).` }];

      conversation.push({
        role: "model",
        parts: modelHistoryParts
      });
      conversation.push({
        role: "user",
        parts:
          functionResponseParts.length > 0
            ? functionResponseParts
            : [{ text: `Tool call results (JSON):\n${JSON.stringify(toolResults)}` }]
      });
    }

    return { replyText: "", sentViaTools };
  }

  private async describeIncomingAudio(
    media: NonNullable<IncomingContext["media"]>
  ): Promise<string> {
    if (media.kind !== "audio") return "";
    try {
      const summary = await this.gemini.generate({
        model: this.config.model,
        systemInstruction:
          "You analyze short WhatsApp audio clips. Return one compact line with: what was said, tone, and intent.",
        parts: [
          {
            text:
              "Understand this incoming audio. Output only concise factual understanding. No markdown, no bullet points."
          },
          {
            inline_data: {
              mime_type: normalizeGeminiInlineMimeType(media.mimeType),
              data: media.bytes.toString("base64")
            }
          }
        ],
        temperature: 0.1,
        maxOutputTokens: 140
      });
      return compactText(summary).slice(0, 280);
    } catch (error) {
      this.logger.warn(
        { error, mimeType: media.mimeType },
        "audio understanding pre-pass failed"
      );
      return "";
    }
  }

  private getEffectiveOwnJid(): string {
    if (this.ownJid && this.ownJid.length > 0) return this.ownJid;
    const id = this.sock?.user?.id;
    return id ? jidNormalizedUser(String(id)) : "";
  }

  private writeManualOutboundHistory(context: IncomingContext, ownerJid: string): void {
    const row: MessageRecord = {
      chatJid: context.chatJid,
      senderJid: ownerJid,
      timestampISO: new Date().toISOString(),
      role: "outgoing",
      text: context.text || context.media?.caption || "[media]",
      manualOutbound: true
    };
    appendChatHistory(row);
  }

  private writeHistory(context: IncomingContext, role: "incoming" | "outgoing"): void {
    const row: MessageRecord = {
      chatJid: context.chatJid,
      senderJid: context.senderJid,
      timestampISO: new Date().toISOString(),
      role,
      senderName:role === "incoming" ? this.participantLabel(context.senderJid,undefined,context.chatJid) : undefined,
      text: context.text || context.media?.caption || "[media]"
    };
    appendChatHistory(row);
  }

  private messageStudio(jid: string, text: string) {
    const policy = this.conversationPolicy(jid);
    return formatWhatsApp(hideWhatsAppIds(parseStickerAction(text).text), { adaptive: policy.naturalFormat });
  }

  private naturalScope(raw: BaileysMessage) {
    const chat = raw.key.remoteJid ?? "";
    return mediaKey(this.styleScope(chat),this.styleScope(raw.key.participant || (raw.key.fromMe ? this.getEffectiveOwnJid() : chat)),chat.endsWith("@g.us"));
  }

  private rememberNatural(map: Map<string, number>, key: string, duration: number) {
    map.delete(key);
    map.set(key, Date.now() + duration);
    while (map.size > 150) map.delete(map.keys().next().value!);
  }


  private readonly stickerRecent = new Map<string,{ media:NonNullable<IncomingContext["media"]>; expires:number }>();
  private readonly stickerRecentAudio = new Map<string,{ media:NonNullable<IncomingContext["media"]>; expires:number }>();
  private readonly stickerSounds = new Map<string,{ audio:import("baileys").proto.Message.IAudioMessage; expires:number }>();

  private async handleSticker(context: IncomingContext, raw: BaileysMessage, text: string, owner: boolean, privateMedia: boolean) {
    const {chatJid:chat,isGroup,senderJid} = context;
    const room = this.conversationPolicy(chat);
    const key = this.naturalScope(raw);
    const command = /^[/!]([^\s]+)(?:\s+([\s\S]*))?$/u.exec(text.trim());
    const addressed = directAddress(text,this.config.botName);
    const normalized = (addressed ?? text).replace(/^!atlas\s*/iu,"").replace(/@\d+/gu,"").trim();
    const message = raw.message;
    const quote = message?.extendedTextMessage?.contextInfo ?? message?.imageMessage?.contextInfo ??
      message?.videoMessage?.contextInfo ?? message?.documentMessage?.contextInfo ?? message?.audioMessage?.contextInfo;
    const quoteHere = !quote?.remoteJid || quote.remoteJid === chat;
    const repliedToAtlas = quoteHere && !!quote?.stanzaId && this.sentMessageChat.get(quote.stanzaId) === chat;
    const now = Date.now();
    for (const [id,item] of this.stickerRecent) if (item.expires <= now) this.stickerRecent.delete(id);
    for (const [id,item] of this.stickerSounds) if (item.expires <= now) this.stickerSounds.delete(id);
    for (const [id,item] of this.stickerRecentAudio) if (item.expires <= now) this.stickerRecentAudio.delete(id);
    const contextual = room.naturalContext !== false && room.context !== false;
    const recent = contextual ? this.stickerRecent.get(key)?.media : undefined;
    const recentAudio = contextual ? this.stickerRecentAudio.get(key)?.media : undefined;
    const natural = (!command || /^!atlas\s/iu.test(text)) && room.naturalIntents !== false && room.naturalTools !== false
      && (!isGroup || addressed !== undefined || context.mentionedMe || repliedToAtlas ||
        (room.replyMode === "automatic" && quoteHere && !!quote?.quotedMessage) ||
        (room.naturalContext !== false && !!recent && (this.recentNaturalTurns.get(key) ?? 0) > now))
      ? naturalSticker(normalized) : undefined;
    const operation = natural || stickerOperation(command?.[1]?.toLowerCase() ?? "");
    if (room.stickers === false || guardianPaused() || (isGroup && !senderJid)) return !!operation;
    if (!owner && !groupTrigger(room.replyMode,text,context.mentionedMe)) return !!operation;
    if (!owner && command && room.commands === false) return !!operation;
    if (privateMedia || message?.videoMessage?.viewOnce) {
      if (operation && (!isGroup || (await this.checkGroupSendPermission(chat)).allowed))
        await this.sendReplies(chat,["Envie uma mídia que possa ser aberta novamente."],raw,senderJid);
      return !!operation;
    }
    if (!operation) {
      const media = context.media;
      if (!raw.key.fromMe && contextual && media && media.bytes.length <= Math.min(stickerInputLimit(),4*1024*1024)
          && ["image","video","sticker","audio"].includes(media.kind)) {
        this.stickerRecent.delete(key);
        this.stickerRecent.set(key,{media,expires:now+120_000});
        while (this.stickerRecent.size > 8) this.stickerRecent.delete(this.stickerRecent.keys().next().value!);
      }
      if (!raw.key.fromMe && raw.key.id) {
        const audio = stickerAudio(message?.stickerMessage);
        if (audio) this.rememberStickerSound(chat,raw.key.id,audio);
      }
      return false;
    }
    const socket = this.sock;
    if (!socket || (isGroup && !(await this.checkGroupSendPermission(chat)).allowed)) return true;
    const allowed = () => this.sock === socket && this.evaluateChatPolicy(chat,isGroup).allowed &&
      !this.config.emergencyPause && !guardianPaused() && this.conversationPolicy(chat).stickers !== false;
    const send = async (content:import("baileys").AnyMessageContent) => {
      if (!allowed()) throw new ConversionError("A conversa está pausada.","PAUSA");
      const result = await socket.sendMessage(chat,content,{quoted:raw});
      if (!result?.key?.id) throw new Error("WhatsApp não confirmou o envio.");
      this.trackGroupId(this.sentMessageIds,result.key.id);
    };
    if (operation === "cancelar-figurinha") {
      if (allowed()) await send({text:cancelSticker(key) ? "Cancelei a figurinha." : "Não tem figurinha em andamento aqui."});
      return true;
    }
    if (!takeConversationTurn(chat,room.dailyLimit)) {
      recordDecision(chat,"Limite diário de solicitações da conversa atingido.");
      return true;
    }
    let progress: import("baileys").WAMessageKey | undefined;
    let finalStatus: string | undefined;
    const finish = async (text:string) => {
      finalStatus = text;
      if (!progress || !allowed()) return;
      try { await socket.sendMessage(chat,{text,edit:progress}); } catch {}
    };
    try {
      await guardianTask("figurinhas", () => queueSticker(chat+"|"+(raw.key.id ?? crypto.randomUUID()),key,async signal=>{
        if (!allowed()) return;
        const payload = quote?.quotedMessage;
        const quoted = quoteHere && quote?.stanzaId && payload && !payload.viewOnceMessage && !payload.viewOnceMessageV2 &&
          !payload.viewOnceMessageV2Extension ? normalizeMessageContent(payload) : undefined;
        if (payload && (!quoted || quoted.imageMessage?.viewOnce || quoted.videoMessage?.viewOnce || quoted.audioMessage?.viewOnce)) {
          throw new ConversionError("Cite uma mídia que possa ser aberta novamente nesta conversa.","MIDIA-PRIVADA");
        }
        const quotedMessage = quoted ? {
          key:{remoteJid:chat,id:quote.stanzaId,participant:quote.participant,fromMe:this.isSelfSenderJid(quote.participant ?? "")},
          message:quoted
        } : undefined;
        const attached = context.media;
        const expectsAttachment = message?.imageMessage || message?.videoMessage || message?.documentMessage || message?.audioMessage || message?.stickerMessage;
        if (expectsAttachment && !attached) throw new ConversionError("Não consegui baixar o anexo. Confira o formato e o tamanho.","ANEXO");
        const quotedMedia = quotedMessage && (!attached || attached.kind === "audio" || operation === "som" && !!quoted?.audioMessage)
          ? await this.extractMedia(quotedMessage,stickerInputLimit(),signal) : undefined;
        if (quotedMessage && !attached && !quotedMedia && !quoted?.conversation && !quoted?.extendedTextMessage) throw new ConversionError("Não consegui baixar a mídia citada. Confira o tamanho e tente novamente.","DOWNLOAD");
        const audioSource = attached?.kind === "audio" ? attached : quotedMedia?.kind === "audio" ? quotedMedia : operation === "som" && /\b(?:audio|áudio)\b/iu.test(normalized) ? recentAudio : undefined;
        const source = attached && attached.kind !== "audio" ? attached : quotedMedia && quotedMedia.kind !== "audio" ? quotedMedia : operation === "extrair-audio" ? audioSource : undefined;
        const media = source ?? (contextual && ((!quotedMessage && !attached) || (operation === "som" && quoteHere && audioSource && recent?.kind !== "audio")) ? recent : undefined);
        if (!media) throw new ConversionError("Anexe ou responda a uma foto, vídeo, GIF ou figurinha.","SEM-MIDIA");
        let linked: Buffer | undefined;
        if (operation === "som" && audioSource && audioSource !== media) {
          const result = await convertSticker("extrair-audio", "",audioSource);
          if ("audio" in result) linked = result.audio;
        } else if (quotedMedia?.kind === "sticker" && ["foto","video","roubar","extrair-audio"].includes(operation)) {
          const audio = stickerAudio(quoted?.stickerMessage) ?? this.stickerSounds.get(chat+"|"+quote.stanzaId)?.audio;
          if (audio) {
            const result = await this.extractMedia({...quotedMessage,message:{audioMessage:audio}},stickerInputLimit(),signal);
            if (!result) throw new ConversionError("Não consegui recuperar o som dessa figurinha.","DOWNLOAD-AUDIO");
            linked = result.bytes;
          }
        }
        signal.throwIfAborted();

        const timer = setTimeout(() => {
          if (!allowed() || signal.aborted) return;
          void Promise.resolve().then(() => socket.sendMessage(chat,{text:"Tô preparando sua figurinha."},{quoted:raw}))
            .then((result:import("baileys").WAMessage | undefined)=>{ progress = result?.key; if (finalStatus) void finish(finalStatus); })
            .catch(()=>{});
        },1600);
        let output: Awaited<ReturnType<typeof convertSticker>>;
        try { output = await convertSticker(operation,natural ? "" : command?.[2] ?? "",media,linked); }
        finally { clearTimeout(timer); if (signal.aborted) void finish("Operação cancelada."); }
        signal.throwIfAborted();
        if (!allowed()) throw new ConversionError("A conversa está pausada.","PAUSA");
        if ("sticker" in output && output.audio) {
          const result = await sendSoundSticker(socket,chat,{sticker:output.sticker,audio:output.audio,
            durationMs:output.durationMs ?? 1000,quoted:raw, beforeRelay:()=>{signal.throwIfAborted(); if (!allowed()) throw new Error("Envio pausado.");}});
          this.trackGroupId(this.sentMessageIds,result.id);
          this.sentMessageChat.set(result.id,chat);
          while (this.sentMessageChat.size > 3000) this.sentMessageChat.delete(this.sentMessageChat.keys().next().value!);
          this.rememberStickerSound(chat,result.id,result.audio);
        } else if ("sticker" in output) {
          await send({sticker:output.sticker,isAnimated:!!output.durationMs});
        } else { await send(output); }
        if ("sticker" in output) countSticker();
        recordDecision(chat,"Resposta enviada · figurinhas");
        void finish("Pronto.");
      }));
    } catch (error) {
      if (allowed()) {
        const text = error instanceof ConversionError ? error.message : "Não consegui processar essa mídia agora.";
        recordDecision(chat,"Falha em figurinhas · "+(error instanceof ConversionError ? error.code : "PROCESSAMENTO"));
        await (progress ? finish(text) : send({text})).catch(()=>{});
      }
    }
    return true;
  }

  private rememberStickerSound(chat:string, id:string, audio:import("baileys").proto.Message.IAudioMessage) {
    this.stickerSounds.set(chat+"|"+id,{audio,expires:Date.now()+10*60_000});
    while (this.stickerSounds.size>100) this.stickerSounds.delete(this.stickerSounds.keys().next().value!);
  }


  private async handleNatural(context: IncomingContext, raw: BaileysMessage, text: string, self: boolean, privateMedia: boolean) {
    if (!text.trim() || guardianPaused() || (context.isGroup && !context.senderJid) || (!self && !context.isGroup && raw.key.fromMe)) return false;
    const chat = context.chatJid;
    const room = this.conversationPolicy(chat);
    const key = this.naturalScope(raw);
    const mediaScope = mediaKey(this.styleScope(chat),this.styleScope(context.senderJid),context.isGroup);
    const quote = raw.message?.extendedTextMessage?.contextInfo;
    const quotedHere = !quote?.remoteJid || quote.remoteJid === chat;
    const replying = quotedHere && !!quote?.stanzaId && this.sentMessageChat.get(quote.stanzaId) === chat;
    const addressed = directAddress(text,this.config.botName);
    const continuation = room.naturalContext !== false && (this.recentNaturalTurns.get(key) ?? 0) > Date.now() &&
      /^(?:agora (?:deixa|deixe|refaz|refaça|troca|troque|pinta|pinte|muda|mude)|tem outr[oa]|(?:faz|faça|cria|crie) uma figurinha disso|(?:o que|oq) esse cara falou|(?:cancela|cancele) isso)/iu.test(text.trim());
    const topic = this.brainTopics.get(chat);
    const contextualFollowup = context.isGroup && room.replyMode === "automatic" && room.context !== false &&
      room.history !== false && room.naturalContext !== false && !!topic && topic > Date.now() && conversationalReference(text);
    const contacted = self || !context.isGroup || context.mentionedMe || addressed !== undefined || replying || continuation || contextualFollowup || /^!atlas(?:\s|$)/iu.test(text);
    if (!self && !groupTrigger(room.replyMode,text,context.mentionedMe)) return false;
    if (!self && /^\s*!/u.test(text) && room.commands === false) return false;
    const reply = (message: string) => this.sendReplies(chat,[this.messageStudio(chat,message)],raw,context.senderJid);
    if (/^[!/]help(?:\s+(?:avan[çc]ad[oa]|detalhad[oa]))?\s*$/iu.test(text)) {
      if (!context.isGroup || ((await this.checkGroupSendPermission(chat)).allowed && takeConversationTurn(chat,room.dailyLimit)))
        await reply(naturalHelp(room,self,context.isGroup,!!process.env.IMAJINARIUM_API_KEY,/\s/u.test(text.trim())));
      return true;
    }
    if (self && /^!ping\s*$/iu.test(text)) { await reply("Pong! Estou online."); return true; }
    const hardCancel = /^!cancelar\s*$/iu.test(text);
    if (!hardCancel && (!contacted || room.naturalIntents === false || (/^[!/]/u.test(text) && !/^!atlas(?:\s|$)/iu.test(text)))) return false;
    const incoming = (addressed ?? text).replace(/^!atlas\s*/iu,"").replace(/@\d+/gu,"").trim();
    const quotedPayload = quotedHere ? quote?.quotedMessage : undefined;
    const quoted = quotedPayload && !quotedPayload.viewOnceMessage && !quotedPayload.viewOnceMessageV2 && !quotedPayload.viewOnceMessageV2Extension
      ? normalizeMessageContent(quotedPayload) : undefined;
    const stored = room.naturalContext !== false ? rememberedMediaKind(mediaScope) : undefined;
    const media = privateMedia ? undefined : isVisionMedia(context.media) ? context.media.kind :
      quoted?.audioMessage?.viewOnce ? undefined : quoted?.audioMessage ? "audio" : quoted?.imageMessage?.viewOnce ? undefined : quoted?.imageMessage ? "image" : quoted?.documentMessage ? "document" : stored;
    let intent = hardCancel ? {name:"cancelar" as const,input:"",reason:"comando"} : naturalIntent(incoming,{
      group:context.isGroup,self,media,imageRecent:room.naturalContext !== false && (this.recentImages.get(key) ?? 0) > Date.now(),
      active:this.naturalJobs.has(key) || mediaTaskActive(mediaScope) || stickerActive(key)
    });
    if (intent.name === "atlas" && room.naturalTools !== false && /^(?:faz|faça|fazer|cria|crie|gera|gere)\s+(?:um|uma)\s+pé\s+de\s+\p{L}+(?:\s+[\p{L}\s]+)?[.!?]*$/iu.test(incoming)) {
      if (context.isGroup && !(await this.checkGroupSendPermission(chat)).allowed) return true;
      if (takeConversationTurn(chat,room.dailyLimit) && !guardianPaused()) await reply("Você quer que eu gere uma imagem ou quer ajuda para cultivar a planta?");
      return true;
    }
    const mediaPermitted = media === "image" ? room.vision ?? self : media === "audio" ? room.voice ?? self : room.documents ?? self;
    if (intent.name === "atlas" && room.naturalSemantic === true && room.naturalTools !== false && room.ai !== false &&
        (quoted || context.media) && media && mediaPermitted && incoming.length <= 600) {
      const candidate = await this.gemini.generate({ model:this.config.model,maxOutputTokens:60,temperature:0,
        systemInstruction:"Classifique o pedido. Responda JSON com intent: vision, ler, resolver, meme, transcrever, documento, resumir ou atlas. Se incerto, use atlas.",
        parts:[{text:JSON.stringify({pedido:incoming,tipo:media})}] }).catch(() => "");
      const selected = semanticChoice(candidate,media);
      if (selected) intent = {name:selected,input:incoming,reason:"classificação estruturada de mídia"};
    }
    if (intent.name === "atlas") {
      if (context.isGroup && (addressed !== undefined || replying || continuation || contextualFollowup) && incoming && !/^[!/]/u.test(text)) {
        if (room.history !== false) this.writeHistory(context,"incoming");
        this.rememberNatural(this.recentNaturalTurns,key,180_000);
        await this.handleGroupCommand({name:"atlas",input:incoming},context,raw);
        return true;
      }
      return false;
    }
    if (room.naturalTools === false && !hardCancel) return false;
    if (!this.evaluateChatPolicy(chat,context.isGroup).allowed || guardianPaused()) return true;
    if (context.isGroup && !(await this.checkGroupSendPermission(chat)).allowed) return true;
    const started = performance.now();
    return withRequestTrace(async trace => {
    if (intent.name === "atlas") return false;
    try {
      if (intent.name === "cancelar") {
        const active = this.naturalJobs.get(key);
        if (active) active.cancelled = true;
        const mediaStopped = cancelMedia(mediaScope);
        const stickerStopped = cancelSticker(key);
        await reply(active || mediaStopped || stickerStopped ? "Parei sua operação." : "Você não tem uma operação ativa aqui.");
        return true;
      }
      if (intent.name === "edicao") {
        await reply("A Imajinarium gera imagens a partir de texto. Posso criar uma nova com a cor ou os detalhes que você escolher.");
        return true;
      }
      const tool = tools[intent.name];
      if (tool.max && intent.input.length > tool.max) { await reply("Esse pedido ficou comprido demais. Pode mandar só o essencial?"); return true; }
      if (tool.permission === "owner") {
        if (!self) { await reply("Memória pessoal e lembretes ficam no chat com o proprietário."); return true; }
        if (room.history !== false) this.writeHistory(context,"incoming");
        let request = incoming;
        if (intent.name === "memoria" && !/^(?:busque|procure|pesquise) no hist[oó]rico\b/iu.test(request)) request = "/ask " + request;
        if (intent.name === "lembrete") request = request.replace(/^(?:crie|agenda) um lembrete(?: para)?\s+/iu,"me lembra ");
        if (intent.name === "tarefas") {
          if (/^(?:lista|liste|mostra|mostre|quais)\b/iu.test(request)) request = "/reminders";
          else {
            const id = /\b([a-f0-9]{6,})\b/iu.exec(request)?.[1];
            if (!id) { await reply("Qual lembrete você quer cancelar? Peça para eu listar seus lembretes e mande o ID."); return true; }
            request = "/cancel " + id;
          }
        }
        return await this.handleSelfChatMessage(context, request, raw);
      }
      if (["vision","ler","meme","resolver","transcrever","documento","resumir"].includes(intent.name)) {
        if (privateMedia) { await reply("Envie uma mídia que possa ser aberta novamente para eu analisar."); return true; }
        this.rememberNatural(this.recentNaturalTurns,key,180_000);
        return await this.handleVision(context,raw,"!" + intent.name + " " + intent.input,self,true);
      }

      if (room.history !== false) this.writeHistory(context,"incoming");
      this.rememberNatural(this.recentNaturalTurns,key,180_000);
      await this.handleGroupCommand({name:intent.name,input:intent.input},context,raw,intent.search);
      return true;
    } finally {
      if (room.naturalDiagnostics !== false) {
        const used = trace.map(({provider,outcome}) => provider + " " + outcome);
        const fallback = trace.some((item,index) => item.outcome === "ok" && trace.slice(0,index).some(previous=>previous.outcome !== "ok" && previous.provider !== item.provider));
        recordDecision(chat,"Intenção · " + intent.name + " · " + intent.reason + " · " + Math.round(performance.now()-started) + " ms" +
          (used.length ? " · " + used.join(" → ") : "") + (fallback ? " · fallback" : ""));
      }
    }
    });
  }

  private async sendImageStudio(chatJid: string, prompt: string, raw: BaileysMessage): Promise<void> {
    const socket = this.sock;
    if (!socket) return;
    const scope = this.naturalScope(raw);
    if (this.naturalJobs.has(scope) || mediaTaskActive(scope)) {
      await this.sendReplies(chatJid,["Já estou trabalhando em outro pedido seu aqui."],raw,raw.key.participant ?? chatJid);
      return;
    }
    const job = { cancelled: false };
    this.naturalJobs.set(scope,job);
    const preference = this.conversationPolicy(chatJid);
    const permitted = () => socket === this.sock && !this.config.emergencyPause && !guardianPaused() &&
      this.evaluateChatPolicy(chatJid, chatJid.endsWith("@g.us")).allowed;
    let panelKey: import("baileys").WAMessageKey | undefined;
    const finish = async () => {
      this.naturalJobs.delete(scope);
      if (job.cancelled && panelKey?.id && permitted())
        await panelOperation(() => socket.sendMessage(chatJid,{text:"Operação cancelada aqui.",edit:panelKey})).catch(() => undefined);
    };
    const allowed = () => !job.cancelled && permitted();
    const send = async (content: object, quoted = false) => {
      if (!allowed()) throw new Error("Envio bloqueado pelas permissões do Atlas.");
      const messageId = generateMessageIDV2(socket.user?.id);
      this.trackGroupId(this.sentMessageIds, messageId);
      const result = await socket.sendMessage(chatJid, content, { messageId, ...(quoted ? { quoted: raw } : {}) });
      if (!result?.key?.id) throw new Error("O WhatsApp não confirmou o envio.");
      return result;
    };
    const messageKey = chatJid + ":" + (raw.key.id ?? crypto.randomUUID());
    try {
      await guardianTask("imagens", () => runImageStudio(prompt, messageKey, {
        allowed,
        open: async (text) => preference.naturalProgress === false ? {} : (panelKey = (await send({ text }, true)).key),
        edit: async (key, text) => { await send({ text, edit: key }); },
        sendImage: async (image, caption) => { await send({ image, ...(caption ? { caption } : {}) }, true); this.rememberNatural(this.recentImages,scope,480_000); this.rememberNatural(this.recentNaturalTurns,scope,480_000); recordDecision(chatJid, "Imagem entregue."); },
        sendError: async (text) => { recordDecision(chatJid, "Falha na geração ou envio da imagem."); await send({ text }, true); }
      }));
    } catch (error) {
      imageLog(imageTrace(messageKey), "studio", { event: "error", code: imageNetworkCode(error) });
    } finally { await finish(); }
  }

  private readonly recentSearches = new Map<string,{subject:string;at:number}>();

  private async sendSearchPanel(chatJid: string, intent: SearchIntent, raw: BaileysMessage): Promise<void> {
    const socket = this.sock;
    if (!socket) return;
    const scope = this.naturalScope(raw);
    if (this.naturalJobs.has(scope) || mediaTaskActive(scope)) {
      await this.sendReplies(chatJid,["Já estou trabalhando em outro pedido seu aqui."],raw,raw.key.participant ?? chatJid);
      return;
    }
    const job = { cancelled: false };
    this.naturalJobs.set(scope,job);
    const preference = this.conversationPolicy(chatJid);
    if (preference.search===false) {
      this.naturalJobs.delete(scope);
      await this.sendReplies(chatJid,["A pesquisa está desativada nesta conversa."],raw,raw.key.participant ?? chatJid);
      return;
    }
    if (intent.mode==="followup") {
      const last=this.recentSearches.get(scope);
      if (last && preference.naturalContext!==false && Date.now()-last.at<30*60_000)
        intent={mode:"news",query:"Últimas notícias sobre "+last.subject};
    } else if (intent.mode==="news" && preference.naturalContext!==false) {
      const topic=intent.query.replace(/^(?:pesquis[ae]\s+)?(?:quais são as\s+)?(?:últimas\s+)?notícias\s*(?:recentes\s*)?(?:sobre|de)\s+/iu,"").replace(/[?!]+$/u,"").trim();
      if(topic && topic.length<=320 && /[\p{L}]{3}/u.test(topic) && !/^(?:quais|notícias|manchetes|últimas|hoje|ontem|amanhã|esta semana)\b/iu.test(topic)) {
        this.recentSearches.delete(scope);
        this.recentSearches.set(scope,{subject:topic,at:Date.now()});
        while(this.recentSearches.size>150) this.recentSearches.delete(this.recentSearches.keys().next().value!);
      }
    }
    const permitted = () => socket === this.sock && !this.config.emergencyPause && !guardianPaused() &&
      this.evaluateChatPolicy(chatJid, chatJid.endsWith("@g.us")).allowed;
    let panelKey: import("baileys").WAMessageKey | undefined;
    const finish = async () => {
      this.naturalJobs.delete(scope);
      if (job.cancelled && panelKey?.id && permitted())
        await panelOperation(() => socket.sendMessage(chatJid,{text:"Operação cancelada aqui.",edit:panelKey})).catch(() => undefined);
    };
    const allowed = () => !job.cancelled && permitted();
    const send = async (content: object, quoted = false) => {
      if (!allowed()) throw new Error("Pesquisa não autorizada.");
      const messageId = generateMessageIDV2(socket.user?.id);
      this.trackGroupId(this.sentMessageIds, messageId);
      const result = await socket.sendMessage(chatJid, content, { messageId, ...(quoted ? { quoted: raw } : {}) });
      if (!result?.key?.id) throw new Error("WhatsApp não confirmou o painel de pesquisa.");
      return result.key;
    };
    try {
      await guardianTask("pesquisas", () => runSearchPanel(intent, {
        allowed,
        open: async (text) => preference.naturalProgress === false ? {} : (panelKey = await send({ text }, true)),
        edit: async (key, text) => { await send({ text, edit: key }); },
        send: async (text) => { await send({ text }, true); recordDecision(chatJid, "Resposta da pesquisa enviada."); }
      }));
    } catch {
      recordDecision(chatJid, "Falha ao entregar a pesquisa.");
      this.logger.warn("Falha ao entregar a pesquisa pelo WhatsApp.");
    } finally { await finish(); }
  }

  private async handleGroupCommand(
    command: NonNullable<ReturnType<typeof parseGroupCommand>>,
    context: IncomingContext,
    raw: BaileysMessage,
    selectedSearch?: SearchIntent
  ): Promise<void> {
    const chat = context.chatJid;
    const socket = this.sock;
    const room = this.conversationPolicy(chat);
    const permission = context.isGroup ? await this.checkGroupSendPermission(chat) : { allowed: true, reason: "" };
    if (!socket || !permission.allowed) {
      recordDecision(chat, socket ? permission.reason : "WhatsApp desconectado.");
      return;
    }
    if (!takeConversationTurn(chat, room.dailyLimit)) {
      recordDecision(chat, "Limite diário de solicitações da conversa atingido.");
      return;
    }
    const send = async (content: { text: string } | { image: Buffer } | { sticker: Buffer }) => {
      if (!this.evaluateChatPolicy(chat, context.isGroup).allowed || this.sock !== socket || guardianPaused()) throw new Error("Envio bloqueado pela política atual.");
      if ("text" in content) content = {text:this.messageStudio(chat,content.text)};
      const result = await socket.sendMessage(chat, content, { quoted: raw });
      if (!result?.key?.id) throw new Error("WhatsApp não confirmou o envio.");
      recordDecision(chat, "Resposta enviada · " + command.name);
      if ("text" in content && room.history !== false) {
        this.rememberOutgoing(chat, content.text);
        appendChatHistory({
          chatJid: chat, senderJid: this.getEffectiveOwnJid(), timestampISO: new Date().toISOString(),
          role: "outgoing", text: content.text
        });
      }
    };

    try {
      const query = selectedSearch ?? (command.name === "atlas" && room.naturalTools !== false && room.naturalIntents !== false ? searchIntent(command.input) :
        ["pesquisa", "search", "noticias", "notícias", "preco", "preço", "site"].includes(command.name)
          ? searchIntent("!" + command.name + " " + command.input) : undefined);
      const feature = query ? "search" : ({ atlas: "ai", img: "images", figurinha: "stickers", resumo: "summaries" } as const)[command.name as "atlas" | "img" | "figurinha" | "resumo"];
      if (feature && room[feature] === false) {
        recordDecision(chat, "Funcionalidade desabilitada · " + feature);
        if (feature==="search") await send({text:"A pesquisa está desativada nesta conversa."});
        return;
      }
      if (query) {
        recordDecision(chat, "Pesquisa iniciada.");
        await this.sendSearchPanel(chat, query, raw);
        return;
      }
      switch (command.name) {
        case "help":
          await send({ text: naturalHelp(room,this.isSelfSenderJid(chat),context.isGroup,!!process.env.IMAJINARIUM_API_KEY,Boolean(command.input)) });
          return;
        case "ping":
          await send({ text: "Pong! Estou online." });
          return;
        case "img": {
          if (!command.input || [...command.input].length > 2000) {
            await send({ text: "Use !img seguido de uma descrição de até 2.000 caracteres." });
            return;
          }
          const key = process.env.IMAJINARIUM_API_KEY?.trim();
          if (!key) {
            await send({ text: "A geração de imagens está indisponível agora." });
            return;
          }
          const sender = jidNormalizedUser(raw.key.participantAlt?.endsWith("@s.whatsapp.net")
            ? raw.key.participantAlt : context.senderJid);
          const lid = sender.endsWith("@lid") ? sender.split("@")[0] : "";
          const phone = lid ? phoneDigitsForLid(lid) : undefined;
          const participant = raw.key.fromMe ? this.getEffectiveOwnJid() : phone ? phone + "@s.whatsapp.net" : sender;
          if (!participant) {
            await send({ text: "Não consegui identificar quem pediu a imagem." });
            return;
          }
          const limit = reserveGroupImage(chat, participant, {
            participant: this.config.groupImageLimitPerParticipant,
            group: this.config.groupImageLimitPerGroup
          });
          if (limit) {
            await send({ text: limit });
            return;
          }
          await this.sendImageStudio(chat, command.input, raw);
          return;
        }
        case "resumo": {
          if (room.history === false || room.context === false) {
            await send({ text: "O histórico deste grupo está desativado para resumos." });
            return;
          }
          const result = await this.summarizer.summarizeChat({
            chatJid: chat, chatLabel: this.resolveGroupLabel(chat), hours: 24, model: this.config.model,
            style: communicationStyle(this.styleScope(chat), this.legacyStyleManual(chat))
          });
          const actions = result.actionItems.map((item) => "• " + item);
          await send({ text: ["Resumo das últimas 24 horas", result.summary, ...actions].join("\n") });
          return;
        }
        case "atlas": {
          if (!command.input) {
            await send({ text: "Envie !atlas seguido de uma pergunta." });
            return;
          }

          const {reply,repeated,stickerId} = await this.conversationText(command.input,chat,undefined,this.conversationContext(chat,context.text,raw),true);
          if (reply) await send({text:reply});
          const stickerSent = stickerId ? await this.sendLibraryReaction(chat,stickerId,raw) : false;
          if (!reply && !stickerSent) await send({text:stickerId ? "Não consegui enviar a figurinha agora." : "A IA não retornou uma resposta. Tente novamente."});
          if (reply && context.isGroup) {
            this.brainTopics.delete(chat);
            this.brainTopics.set(chat,Date.now()+90_000);
            while(this.brainTopics.size>150) this.brainTopics.delete(this.brainTopics.keys().next().value!);
          }
          if (reply && !repeated && this.canLearnConversation(chat)) observePersonalStyle(command.input, [reply], this.styleScope(chat));
        }
      }
    } catch (error) {
      recordDecision(chat, "Falha ao executar · " + command.name);
      const status = boomHttpStatus(error);
      this.logger.warn({ status, kind: error instanceof Error ? error.name : "unknown", command: command.name }, "group command failed");
      if (this.sock === socket && this.evaluateChatPolicy(chat, context.isGroup).allowed && !guardianPaused()) {
        await send({ text: command.name === "figurinha"
          ? "Não consegui criar a figurinha desta foto."
          : command.name === "atlas" ? "Não consegui gerar uma resposta agora. Pode tentar de novo daqui a pouco?" : "Não consegui concluir esse pedido agora. Tenta de novo daqui a pouco." });
      }
    }
  }

  private async handleVision(context: IncomingContext, raw: BaileysMessage, text: string, self: boolean, natural = false) {
    const { chatJid, senderJid, isGroup, mentionedMe } = context;
    if (guardianPaused() || (raw.key.fromMe && !isGroup && !self)) return false;
    const room = this.conversationPolicy(chatJid);
    const enabled = (kind: "image" | "audio" | "document") => {
      const setting = kind === "image" ? room.vision : kind === "audio" ? room.voice : room.documents;
      return setting ?? self;
    };
    const anyEnabled = enabled("image") || enabled("audio") || enabled("document");
    const scopedKey = mediaKey(this.styleScope(chatJid), this.styleScope(senderJid), isGroup);
    const policy = () => !this.config.emergencyPause && !guardianPaused() && this.evaluateChatPolicy(chatJid,isGroup).allowed;
    const quoted = raw.message?.extendedTextMessage?.contextInfo ?? raw.message?.imageMessage?.contextInfo ??
      raw.message?.documentMessage?.contextInfo;
    const remote = quoted?.remoteJid;
    const sameChat = !remote || remote === chatJid || (!isGroup && isDirectJidAllowed(remote,[chatJid]));
    const quote = sameChat ? quoted?.quotedMessage : undefined;
    const normalizedQuote = quote && !quote.viewOnceMessage && !quote.viewOnceMessageV2 && !quote.viewOnceMessageV2Extension
      ? normalizeMessageContent(quote) : undefined;
    const quotedMessage = !normalizedQuote?.imageMessage?.viewOnce && !normalizedQuote?.audioMessage?.viewOnce &&
      (normalizedQuote?.imageMessage || normalizedQuote?.audioMessage || normalizedQuote?.documentMessage) ? normalizedQuote : undefined;
    const directMedia = isVisionMedia(context.media) ? context.media : undefined;
    const relevant = /\?|(?:^|\s)(?:analise|explique|leia|transcreva|resuma|resolva|descreva|o que|como|qual)\b/iu.test(text);
    const addressed = self || !isGroup || mentionedMe ||
      !!parseGroupCommand(text,false,this.config.botName) ||
      (room.replyMode === "automatic" && relevant && Boolean(quotedMessage || directMedia));
    const explicit = mediaMode(text, false, false);
    const controlledVoice = self && directMedia?.kind === "audio" && (room.voice !== undefined || room.mediaCloud !== undefined);
    const canFollow = Boolean(quotedMessage || directMedia || hasRememberedMedia(scopedKey));
    const mode = explicit ?? (controlledVoice && !text.trim() ? "question" : undefined) ?? (!imageIntent(text) && canFollow && (text.trim() || self && directMedia?.kind !== "audio")
      ? mediaMode(text, Boolean(quotedMessage || directMedia), addressed) : undefined);
    if (directMedia && anyEnabled && enabled(directMedia.kind) && directMedia.bytes.length <= mediaLimit) rememberMedia(scopedKey, directMedia);
    if (!mode || (!explicit && (room.naturalIntents === false || room.naturalTools === false) && !controlledVoice)) return false;
    if (isGroup && !natural && (!groupTrigger(room.replyMode, text, mentionedMe) || (text.trim().startsWith("!") && room.commands === false))) {
      recordDecision(chatJid, "Multimídia ignorada pelo modo de resposta do grupo.");
      return true;
    }
    if (!anyEnabled && !explicit && !controlledVoice) return false;
    if (isGroup && !(await this.checkGroupSendPermission(chatJid)).allowed) return true;
    const reply = async (message: string) => {
      if (!policy()) return;
      await this.sendReplies(chatJid, [message], raw, senderJid);
      recordDecision(chatJid, "Multimídia · resposta enviada.");
    };
    if (!anyEnabled && mode !== "cancel") {
      await reply("As ferramentas de multimídia estão desativadas nesta conversa.");
      return true;
    }
    if (mode !== "cancel" && this.naturalJobs.has(this.naturalScope(raw))) {
      await reply("Já estou trabalhando em outro pedido seu aqui.");
      return true;
    }
    if (mode !== "cancel" && !takeConversationTurn(chatJid, room.dailyLimit)) {
      recordDecision(chatJid, "Multimídia ignorada pelo limite diário.");
      return true;
    }
    let media = directMedia;
    if (mode !== "cancel" && !media && quotedMessage && quoted?.stanzaId && policy()) {
      const content = quotedMessage;
      const kind = content?.imageMessage ? "image" : content?.audioMessage ? "audio" : content?.documentMessage ? "document" : undefined;
      if (kind && enabled(kind)) {
        const result = await this.extractMedia({
          key: { remoteJid: chatJid, id: quoted.stanzaId, participant: quoted.participant, fromMe: this.isSelfSenderJid(quoted.participant ?? "") },
          message: content
        }, mediaLimit);
        if (isVisionMedia(result)) media = result;
        else { await reply("Não consegui baixar a mídia citada dentro do limite permitido."); return true; }
        if (media.bytes.length <= mediaLimit) rememberMedia(scopedKey, media);
      } else if (kind) {
        await reply("Este tipo de mídia está desativado nesta conversa.");
        return true;
      }
    }
    if (media && !enabled(media.kind) && mode !== "cancel") {
      await reply("Este tipo de mídia está desativado nesta conversa.");
      return true;
    }
    const socket = this.sock;
    let panel: ReturnType<NonNullable<typeof socket>["sendMessage"]> | undefined;
    const statusId = socket && generateMessageIDV2(socket.user?.id);
    const progress = room.naturalProgress !== false && mode !== "cancel" && (media || hasRememberedMedia(scopedKey))
      ? setTimeout(() => {
          if (!socket || !policy() || !statusId) return;
          this.trackGroupId(this.sentMessageIds,statusId);
          const text = mode === "transcribe" || media?.kind === "audio" ? "Transcrevendo o áudio…" :
            media?.kind === "document" || mode === "document" ? "Lendo o documento…" : "Analisando a mídia…";
          panel = panelOperation(() => socket.sendMessage(chatJid,{text},{quoted:raw,messageId:statusId})).catch(() => undefined);
        },1250) : undefined;
    const result = await guardianTask("multimídia", () => runMedia({
      key: scopedKey, mode, question: text || media?.caption || "", media, cloud: room.mediaCloud === true,
      allowed: () => policy() && (!room.mediaCloud || this.conversationPolicy(chatJid).mediaCloud === true), eligible: kind => {
        const latest = this.conversationPolicy(chatJid);
        return (kind === "image" ? latest.vision : kind === "audio" ? latest.voice : latest.documents) ?? self;
      },
      style: communicationStyle(self ? undefined : this.styleScope(chatJid), self ? "" : this.legacyStyleManual(chatJid)),
      gemini: this.gemini, model: this.config.model, env: this.env
    }));
    clearTimeout(progress);
    const message = await panel;
    if (!policy()) return true;
    if (message?.key?.id && socket === this.sock) {
      try {
        const delivered = await panelOperation(async () => !!(await socket!.sendMessage(chatJid,{text:this.messageStudio(chatJid,result),edit:message.key}))?.key?.id);
        if (delivered) {
          recordDecision(chatJid,"Multimídia · resultado entregue no painel.");
          return true;
        }
      } catch {}
    }
    if (result !== "Análise cancelada.") await reply(result);
    return true;
  }

  private async parseIncoming(raw: BaileysMessage): Promise<IncomingContext | null> {
    const chatJid = raw?.key?.remoteJid as string | undefined;
    if (!chatJid) return null;

    const isGroup = chatJid.endsWith("@g.us");
    const senderJid = isGroup
      ? (raw?.key?.participant as string | undefined) ?? (raw?.key?.fromMe ? this.getEffectiveOwnJid() : "")
      : chatJid;
    const message = raw?.message ?? {};

    const text =
      message?.conversation ??
      message?.extendedTextMessage?.text ??
      message?.imageMessage?.caption ??
      message?.videoMessage?.caption ??
      message?.documentMessage?.caption ??
      "";

    const mentionedJids: string[] =
      message?.extendedTextMessage?.contextInfo?.mentionedJid ??
      message?.imageMessage?.contextInfo?.mentionedJid ??
      message?.videoMessage?.contextInfo?.mentionedJid ??
      message?.documentMessage?.contextInfo?.mentionedJid ??
      [];

    const mentionedMe =
      mentionedJids.some((jid) => this.isSelfSenderJid(jid));

    const shortcut = /^[/!]([^\s]+)/u.exec(text.trim());
    const stickerRequest = stickerOperation(shortcut?.[1]?.toLowerCase() ?? "") ||
      naturalSticker((directAddress(text,this.config.botName) ?? text).replace(/^!atlas\s*/iu,"").replace(/@\d+/gu,"").trim());
    const media = await this.extractMedia(raw,stickerRequest ? stickerInputLimit() : this.config.maxInputMediaBytes);

    return {
      chatJid,
      senderJid,
      isGroup,
      text: compactText(text),
      mentionedMe,
      media
    };
  }

  private async extractMedia(raw: BaileysMessage, limit = this.config.maxInputMediaBytes, signal?: AbortSignal): Promise<IncomingContext["media"] | undefined> {
    const message = raw?.message ?? {};
    const candidate =
      message?.stickerMessage
        ? { kind: "sticker" as const, data: message.stickerMessage }
        : message?.documentMessage
        ? { kind: "document" as const, data: message.documentMessage }
        : message?.imageMessage
        ? { kind: "image" as const, data: message.imageMessage }
        : message?.audioMessage
        ? { kind: "audio" as const, data: message.audioMessage }
        : message?.videoMessage
        ? { kind: "video" as const, data: message.videoMessage }
        : undefined;

    if (!candidate) return undefined;

    const mimeType =
      (candidate.data?.mimetype as string | undefined) ??
      (candidate.kind === "sticker" ? "image/webp" : undefined);
    if (!mimeType) return undefined;
    if (!this.sock) return undefined;

    try {
      const announcedLength = Number(candidate.data.fileLength ?? 0);
      if (announcedLength > limit) return undefined;
      const stream = await downloadMediaMessage(raw, "stream", { options: { signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000) } },
        {
          logger: this.logger,
          reuploadRequest: this.sock.updateMediaMessage
        }
      );
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > limit) { stream.destroy(); return undefined; }
        chunks.push(bytes);
      }
      if (!size) return undefined;
      const bytes = Buffer.concat(chunks, size);

      return {
        kind: candidate.kind,
        mimeType,
        bytes,
        fileName:
          candidate.kind === "document"
            ? ((candidate.data?.fileName as string | undefined) ?? undefined)
            : undefined,
        isAnimated:
          candidate.kind === "video"
            ? Boolean(message?.videoMessage?.gifPlayback)
            : candidate.kind === "sticker"
            ? Boolean(message?.stickerMessage?.isAnimated)
            : undefined,
        caption: compactText(
          message?.imageMessage?.caption ??
            message?.videoMessage?.caption ??
            message?.documentMessage?.caption ??
            ""
        )
      };
    } catch (error) {
      this.logger.warn({ name: error instanceof Error ? error.name : "unknown", status: boomHttpStatus(error) }, "failed to download media");
      return undefined;
    }
  }

  private rememberIncomingSticker(
    chatJid: string,
    media: IncomingContext["media"] | undefined
  ): void {
    if (!media || media.kind !== "sticker") return;
    if (!this.config.allowForwardIncomingStickers) return;

    const list = this.recentIncomingStickersByChat.get(chatJid) ?? [];
    list.push({ bytes: media.bytes, mimeType: media.mimeType, at: Date.now() });
    while (list.length > 10) list.shift();
    this.recentIncomingStickersByChat.set(chatJid, list);
  }

  private toolDataPreview(data: unknown): string {
    if (data === undefined) return "";
    if (typeof data === "string") {
      return data.length > 1800 ? `${data.slice(0, 1800)}...` : data;
    }
    try {
      const serialized = JSON.stringify(data);
      if (!serialized) return "";
      return serialized.length > 1800 ? `${serialized.slice(0, 1800)}...` : serialized;
    } catch {
      return "[unserializable tool data]";
    }
  }

  private buildToolRuntime(
    chatJid: string,
    senderJid: string,
    availableToolNames?: string[]
  ): ToolRuntimeContext {
    return {
      config: this.config,
      currentChatJid: chatJid,
      currentSenderJid: senderJid,
      availableToolNames,
      sendFile: async ({ chatJid: target, absolutePath, fileName, caption }) => {
        await this.sendLocalFile({ chatJid: target, absolutePath, fileName, caption });
      },
      sendStickerByQuery: async ({ chatJid: target, query }) => {
        return this.sendStickerByQuery({ chatJid: target, query });
      },
      sendKlipyGifByQuery: async ({
        chatJid: target,
        query,
        customerId,
        locale,
        contentFilter,
        perPage
      }) => {
        return this.sendKlipyGifByQuery({
          chatJid: target,
          query,
          customerId,
          locale,
          contentFilter,
          perPage
        });
      },
      sendVoiceReply: async (args) => {
        return this.sendVoiceReply(args);
      },
      sendImageReply: async (args) => {
        return this.sendImageReply(args);
      },
      sendTextMessage: async ({ chatJid: target, text }) => {
        await this.sendToolTextMessage({ chatJid: target, text });
      },
      rememberFact: async ({ fact, scope, source }) => {
        const targetScope = scope === "sender" ? "sender" : "owner";
        const scopeJid =
          targetScope === "owner" ? this.getOwnerJid() || senderJid : senderJid;
        const tag = source || "tool_call";
        await this.memory.remember(scopeJid, fact, tag);
        return {
          ok: true,
          message: `remembered for ${targetScope} (${scopeJid})`,
          data: { scopeJid, source: tag }
        };
      },
      recallMemory: async ({ query, limit, scope }) => {
        const targetScope = scope === "sender" ? "sender" : "owner";
        const scopeJid =
          targetScope === "owner" ? this.getOwnerJid() || senderJid : senderJid;
        await this.memory.ensureReady();
        const items = await this.memory.retrieve(scopeJid, query, limit ?? 6);
        return {
          ok: true,
          message:
            items.length > 0
              ? `found ${items.length} memory item(s) for ${targetScope}`
              : `no memory matches for "${query}" in ${targetScope} scope`,
          data: {
            items: items.map((item) => ({
              fact: item.fact,
              confidence: item.confidence,
              source: item.source
            }))
          }
        };
      }
    };
  }

  private async sendLocalFile(args: {
    chatJid: string;
    absolutePath: string;
    fileName?: string;
    caption?: string;
  }): Promise<void> {
    if (!this.sock) throw new Error("socket not ready");

    const fileName = args.fileName ?? path.basename(args.absolutePath);
    const ext = path.extname(args.absolutePath).toLowerCase();
    const mime = guessMimeTypeFromPath(args.absolutePath);

    if (isImageExt(ext)) {
      await this.sock.sendMessage(
        args.chatJid,
        {
          image: { url: args.absolutePath },
          caption: args.caption
        },
        { useCachedGroupMetadata: false }
      );
      this.logMinimalFlow("ME", `${args.chatJid} | shared image: ${fileName}`);
      return;
    }

    if (isVideoExt(ext)) {
      await this.sock.sendMessage(
        args.chatJid,
        {
          video: { url: args.absolutePath },
          caption: args.caption
        },
        { useCachedGroupMetadata: false }
      );
      this.logMinimalFlow("ME", `${args.chatJid} | shared video: ${fileName}`);
      return;
    }

    if (isAudioExt(ext)) {
      await this.sock.sendMessage(
        args.chatJid,
        {
          audio: { url: args.absolutePath },
          mimetype: mime,
          ptt: false
        },
        { useCachedGroupMetadata: false }
      );
      this.logMinimalFlow("ME", `${args.chatJid} | shared audio: ${fileName}`);
      return;
    }

    await this.sock.sendMessage(
      args.chatJid,
      {
        document: { url: args.absolutePath },
        fileName,
        mimetype: mime,
        caption: args.caption
      },
      { useCachedGroupMetadata: false }
    );
    this.logMinimalFlow("ME", `${args.chatJid} | shared file: ${fileName}`);
  }

  private async sendStickerByQuery(args: {
    chatJid: string;
    query?: string;
  }): Promise<{ ok: boolean; message: string; source?: string }> {
    if (!this.sock) {
      return { ok: false, message: "socket not ready" };
    }

    const candidate = this.resolveStickerCandidate(args.chatJid, args.query);
    if (!candidate) {
      return {
        ok: false,
        message: "no sticker available (need incoming sticker or .webp in stickerPackDir)"
      };
    }

    try {
      await this.sock.sendMessage(
        args.chatJid,
        { sticker: candidate.bytes },
        { useCachedGroupMetadata: false }
      );
      this.logMinimalFlow("ME", `${args.chatJid} | sent sticker (${candidate.source})`);
      return {
        ok: true,
        message: `sticker sent via ${candidate.source}`,
        source: candidate.source
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `failed to send sticker: ${message}` };
    }
  }

  private async sendKlipyGifByQuery(args: {
    chatJid: string;
    query: string;
    customerId?: string;
    locale?: string;
    contentFilter?: "off" | "low" | "medium" | "high";
    perPage?: number;
  }): Promise<{
    ok: boolean;
    message: string;
    data?: {
      slug?: string;
      title?: string;
      query?: string;
      mediaUrl?: string;
      mediaFormat?: "mp4" | "gif" | "webm";
    };
  }> {
    if (!this.sock) {
      return { ok: false, message: "socket not ready" };
    }
    if (!this.klipy) {
      return { ok: false, message: "KLIPY app key missing (set KLIPY_APP_KEY or KLIPY_API_KEY)" };
    }

    const query = compactText(args.query);
    if (!query) {
      return { ok: false, message: "query is required" };
    }

    const customerId = toKlipyCustomerId(args.customerId ?? this.ownJid ?? args.chatJid);
    const locale = normalizeKlipyLocale(args.locale ?? this.env.klipyLocale);
    const contentFilter = args.contentFilter ?? this.env.klipyContentFilter;
    const perPage = clampInt(args.perPage ?? 8, 1, 20);

    try {
      const found = await this.klipy.searchGifs({
        query,
        customerId,
        locale,
        contentFilter,
        page: 1,
        perPage
      });

      const picked = found.picked;
      if (!picked) {
        return { ok: false, message: `no KLIPY GIF found for query: ${query}` };
      }

      const media = picked.mp4?.url
        ? { format: "mp4" as const, url: picked.mp4.url }
        : picked.webm?.url
        ? { format: "webm" as const, url: picked.webm.url }
        : picked.gif?.url
        ? { format: "gif" as const, url: picked.gif.url }
        : null;

      if (!media) {
        return { ok: false, message: `KLIPY result has no usable media for query: ${query}` };
      }

      if (media.format === "gif") {
        await this.sock.sendMessage(
          args.chatJid,
          {
            document: { url: media.url },
            fileName: `${picked.slug || "klipy"}.gif`,
            mimetype: "image/gif"
          },
          { useCachedGroupMetadata: false }
        );
      } else {
        await this.sock.sendMessage(
          args.chatJid,
          {
            video: { url: media.url },
            mimetype: media.format === "webm" ? "video/webm" : "video/mp4",
            gifPlayback: true
          },
          { useCachedGroupMetadata: false }
        );
      }

      this.logMinimalFlow(
        "ME",
        `${args.chatJid} | sent klipy gif: ${picked.title || picked.slug || "result"}`
      );

      return {
        ok: true,
        message: `sent KLIPY GIF for '${query}'`,
        data: {
          slug: picked.slug,
          title: picked.title,
          query,
          mediaUrl: media.url,
          mediaFormat: media.format
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `failed to send KLIPY GIF: ${message}` };
    }
  }

  private async sendVoiceReply(args: {
    chatJid: string;
    text: string;
    voice?: string;
    language?: string;
    speed?: number;
    speaker1Name?: string;
    speaker1Voice?: string;
    speaker2Name?: string;
    speaker2Voice?: string;
  }): Promise<{
    ok: boolean;
    message: string;
    data?: {
      provider?: string;
      voice?: string;
      language?: string;
      speed?: number;
      model?: string;
      multiSpeaker?: boolean;
    };
  }> {
    if (!this.sock) {
      return { ok: false, message: "socket not ready" };
    }

    const text = compactText(args.text).slice(0, 4_000);
    if (!text) {
      return { ok: false, message: "text is required" };
    }

    const language = normalizeTtsLanguage(args.language);
    const speed = clampFloat(args.speed ?? 1, 0.5, 1.6);
    const speaker1Name = compactText(args.speaker1Name ?? "");
    const speaker2Name = compactText(args.speaker2Name ?? "");
    const voice1 = normalizeGeminiTtsVoice(args.speaker1Voice ?? args.voice, "Kore");
    const voice2 = normalizeGeminiTtsVoice(args.speaker2Voice, "Puck");

    if (this.voicebox && !speaker1Name && !speaker2Name) {
      const viaVoicebox = await this.sendVoiceReplyViaVoicebox({
        chatJid: args.chatJid,
        text,
        language
      });
      if (viaVoicebox.ok) {
        return viaVoicebox;
      }
    }

    const multiSpeaker = Boolean(speaker1Name && speaker2Name);
    const prompt = multiSpeaker
      ? buildGeminiMultiSpeakerPrompt({
          script: text,
          speaker1Name,
          speaker2Name,
          language,
          speed
        })
      : buildGeminiSingleSpeakerPrompt({
          transcript: text,
          language,
          speed
        });

    const ttsModel = compactText(this.env.geminiTtsModel ?? "") || DEFAULT_GEMINI_TTS_MODEL;

    try {
      const speech = await this.gemini.generateSpeech({
        model: ttsModel,
        prompt,
        voiceName: voice1,
        speakers: multiSpeaker
          ? [
              { speaker: speaker1Name, voiceName: voice1 },
              { speaker: speaker2Name, voiceName: voice2 }
            ]
          : undefined
      });

      const preparedAudio = prepareGeminiTtsAudioForWhatsApp({
        data: speech.pcmData,
        mimeType: speech.mimeType,
        sampleRateHz: speech.sampleRateHz
      });

      const opusAudio =
        preparedAudio.format === "ogg_opus"
          ? preparedAudio.data
          : await transcodeAudioToOggOpus({
              data: preparedAudio.data,
              mimeType: preparedAudio.mimeType,
              sampleRateHz: speech.sampleRateHz
            });

      const outboundAudio = opusAudio
        ? {
            data: opusAudio,
            mimeType: "audio/ogg; codecs=opus",
            ptt: true,
            format: "ogg_opus"
          }
        : preparedAudio;

      const sentChatJid = await this.sendAudioMessageWithRetry({
        chatJid: args.chatJid,
        audio: outboundAudio.data,
        mimetype: outboundAudio.mimeType,
        ptt: outboundAudio.ptt
      });
      this.logMinimalFlow(
        "ME",
        `${sentChatJid} | sent voice reply (gemini_tts:${outboundAudio.format})`
      );

      const selectedVoice = multiSpeaker ? `${voice1},${voice2}` : voice1;
      return {
        ok: true,
        message: multiSpeaker
          ? "voice note sent via gemini_tts (multi-speaker)"
          : "voice note sent via gemini_tts",
        data: {
          provider: "gemini_tts",
          voice: selectedVoice,
          language,
          speed,
          model: speech.model,
          multiSpeaker
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `failed to send voice note: ${message}` };
    }
  }

  private async sendVoiceReplyViaVoicebox(args: {
    chatJid: string;
    text: string;
    language: string;
  }): Promise<{
    ok: boolean;
    message: string;
    data?: {
      provider?: string;
      voice?: string;
      language?: string;
      speed?: number;
      model?: string;
      multiSpeaker?: boolean;
    };
  }> {
    if (!this.voicebox) {
      return { ok: false, message: "voicebox not configured" };
    }

    const profileId = compactText(this.env.voiceboxProfileId ?? "");
    if (!profileId) {
      return { ok: false, message: "voicebox profile id missing" };
    }

    try {
      const healthy = await this.voicebox.checkHealth();
      if (!healthy) {
        return { ok: false, message: "voicebox health check failed" };
      }

      const generation = await this.voicebox.generate({
        profileId,
        text: args.text,
        language: compactText(this.env.voiceboxLanguage ?? "") || args.language,
        engine: compactText(this.env.voiceboxEngine ?? "") || undefined,
        modelSize: compactText(this.env.voiceboxModelSize ?? "") || undefined,
        normalize: true
      });

      const status = await this.voicebox.waitForCompletion({
        generationId: generation.generationId,
        pollIntervalMs: 1_500,
        maxWaitMs: 150_000
      });
      if (status.status !== "completed") {
        return {
          ok: false,
          message: status.error
            ? `voicebox generation failed: ${status.error}`
            : `voicebox generation failed with status=${status.status}`
        };
      }

      const wavAudio = await this.voicebox.downloadAudio(generation.generationId);
      if (!wavAudio || wavAudio.length === 0) {
        return { ok: false, message: "voicebox returned empty audio" };
      }

      const opusAudio = await transcodeAudioToOggOpus({
        data: wavAudio,
        mimeType: "audio/wav",
        sampleRateHz: 24_000
      });
      const outboundAudio = opusAudio
        ? {
            data: opusAudio,
            mimeType: "audio/ogg; codecs=opus",
            ptt: true
          }
        : {
            data: wavAudio,
            mimeType: "audio/wav",
            ptt: true
          };

      const sentChatJid = await this.sendAudioMessageWithRetry({
        chatJid: args.chatJid,
        audio: outboundAudio.data,
        mimetype: outboundAudio.mimeType,
        ptt: outboundAudio.ptt
      });
      this.logMinimalFlow("ME", `${sentChatJid} | sent voice reply (voicebox)`);

      return {
        ok: true,
        message: "voice note sent via voicebox",
        data: {
          provider: "voicebox",
          language: compactText(this.env.voiceboxLanguage ?? "") || args.language,
          model: compactText(this.env.voiceboxModelSize ?? "") || undefined,
          multiSpeaker: false
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `voicebox failed: ${message}` };
    }
  }

  private async sendAudioMessageWithRetry(args: {
    chatJid: string;
    audio: Buffer;
    mimetype: string;
    ptt: boolean;
  }): Promise<string> {
    if (!this.sock) throw new Error("socket not ready");

    const targets = buildMediaSendTargets(args.chatJid);
    let lastError: unknown;

    for (const targetJid of targets) {
      await this.warmSessionsForChat(targetJid);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await this.sock.sendMessage(
            targetJid,
            {
              audio: args.audio,
              mimetype: args.mimetype,
              ptt: args.ptt
            },
            { useCachedGroupMetadata: false }
          );
          return targetJid;
        } catch (error) {
          lastError = error;
          const errorName = (error as { name?: string } | undefined)?.name;
          const errData = (error as { data?: unknown } | undefined)?.data;
          const is406 =
            errData === 406 ||
            String((error as { message?: string } | undefined)?.message ?? "").includes(
              "not-acceptable"
            );
          if (errorName === "SessionError" || is406) {
            await this.warmSessionsForChat(targetJid);
          }
          if (attempt < 2) {
            await sleep(randomBetween(400, 900));
          }
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error("failed to send audio message");
  }

  private async sendImageReply(args: {
    chatJid: string;
    prompt: string;
    caption?: string;
    width?: number;
    height?: number;
    style?: "image" | "meme" | "quote_card";
  }): Promise<{
    ok: boolean;
    message: string;
    data?: { imageUrl?: string; prompt?: string; style?: string };
  }> {
    if (!this.sock) {
      return { ok: false, message: "socket not ready" };
    }

    const prompt = compactText(args.prompt).slice(0, 420);
    if (!prompt) {
      return { ok: false, message: "prompt is required" };
    }

    const width = clampInt(args.width ?? 1024, 512, 1536);
    const height = clampInt(args.height ?? 1024, 512, 1536);
    const style = args.style ?? "image";
    const imageUrl = buildPollinationsImageUrl({
      prompt,
      width,
      height,
      seed: Date.now(),
      style
    });

    const caption = compactText(args.caption ?? "") || defaultImageCaption(style, prompt);

    try {
      await this.sock.sendMessage(
        args.chatJid,
        {
          image: { url: imageUrl },
          caption
        },
        { useCachedGroupMetadata: false }
      );

      this.logMinimalFlow("ME", `${args.chatJid} | sent generated image (${style})`);
      return {
        ok: true,
        message: `image sent (${style})`,
        data: {
          imageUrl,
          prompt,
          style
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `failed to send image: ${message}` };
    }
  }

  private async sendToolTextMessage(args: {
    chatJid: string;
    text: string;
  }): Promise<void> {
    if (!this.sock) throw new Error("socket not ready");
    const text = compactText(args.text);
    if (!text) return;

    await this.sock.sendMessage(
      args.chatJid,
      { text },
      { useCachedGroupMetadata: false }
    );
    this.logMinimalFlow("ME", `${args.chatJid} | sent tool text`);
  }

  private resolveStickerCandidate(
    chatJid: string,
    query?: string
  ): { bytes: Buffer; source: string } | null {
    const normalizedQuery = compactText(query ?? "").toLowerCase();
    const preferRecent =
      !normalizedQuery ||
      ["recent", "same", "incoming", "react", "reply"].some((token) =>
        normalizedQuery.includes(token)
      );

    if (preferRecent && this.config.allowForwardIncomingStickers) {
      const recent = this.recentIncomingStickersByChat.get(chatJid);
      const latest = recent?.[recent.length - 1];
      if (latest?.bytes) {
        return { bytes: latest.bytes, source: "recent_incoming" };
      }
    }

    const pickedPath = this.pickStickerPackFile(normalizedQuery);
    if (pickedPath) {
      return {
        bytes: readFileSync(pickedPath),
        source: `pack:${path.basename(pickedPath)}`
      };
    }

    if (!preferRecent && this.config.allowForwardIncomingStickers) {
      const recent = this.recentIncomingStickersByChat.get(chatJid);
      const latest = recent?.[recent.length - 1];
      if (latest?.bytes) {
        return { bytes: latest.bytes, source: "recent_incoming_fallback" };
      }
    }

    return null;
  }

  private pickStickerPackFile(query: string): string | undefined {
    const root = this.config.stickerPackDir;
    if (!root || !existsSync(root) || !lstatSync(root).isDirectory()) {
      return undefined;
    }

    const all = collectStickerFiles(root, 3, 1000);
    if (all.length === 0) return undefined;

    const filtered =
      query.length > 0
        ? all.filter((file) => path.basename(file).toLowerCase().includes(query))
        : all;
    const pool = filtered.length > 0 ? filtered : all;
    const index = randomBetween(0, Math.max(0, pool.length - 1));
    return pool[index];
  }

  private directFallbackReply(inputText: string): string {
    if (!inputText.trim()) return "Oho, ping peyechi. Ki khobor bolun?";
    return "Bujhlam boss, ekdom noted. Aar bolo, ki scene?";
  }

  private isSelfSender(raw: BaileysMessage, senderJid: string): boolean {
    if (raw?.key?.fromMe) return true;
    if (this.isSelfSenderJid(senderJid)) return true;
    const participantPn =
      raw?.key?.participantPn ??
      raw?.message?.extendedTextMessage?.contextInfo?.participantPn ??
      raw?.message?.imageMessage?.contextInfo?.participantPn ??
      raw?.message?.videoMessage?.contextInfo?.participantPn;
    if (typeof participantPn === "string" && this.isSelfSenderJid(participantPn)) return true;
    return false;
  }

  private isSelfSenderJid(senderJid: string): boolean {
    const socketUserJid = jidNormalizedUser(this.sock?.user?.id ?? "");
    const own = [
      this.ownJid,
      this.authenticatedOwnerJid,
      socketUserJid,
      this.ownLidHintJid,
      this.sock?.user?.lid ?? ""
    ].filter(Boolean);
    return isDirectJidAllowed(senderJid, own);
  }

  private rememberOutgoing(chatJid: string, text: string): void {
    const normalized = compactText(text);
    if (!normalized) return;
    const list = this.recentOutgoingByChat.get(chatJid) ?? [];
    list.push(normalized);
    while (list.length > 10) list.shift();
    this.recentOutgoingByChat.set(chatJid, list);
  }

  private isRecentOutgoing(chatJid: string, text: string): boolean {
    const list = this.recentOutgoingByChat.get(chatJid);
    if (!list || list.length === 0) return false;
    return list.includes(text);
  }

  private async maybeSendStartupProactiveMessages(): Promise<void> {
    if (!this.sock) return;
    if (!this.config.proactiveOnStartupEnabled) return;
    const targets = this.config.proactiveOnStartupDirectJids ?? [];
    if (targets.length === 0) return;

    for (const rawTarget of targets) {
      const targetJid = toDirectTargetJid(rawTarget);
      try {
        const text = await this.createProactiveStarter(targetJid);
        this.aiStage("REPLY", `startup proactive -> ${targetJid}: ${text.slice(0, 80)}`);
        await this.sock.sendPresenceUpdate("composing", targetJid);
        await sleep(randomBetween(900, 1800));
        await this.sock.sendPresenceUpdate("paused", targetJid);
        await this.sock.sendMessage(targetJid, { text });
        this.aiStage("SENT", `startup proactive sent -> ${targetJid}`);
      } catch (error) {
        this.logger.warn({ error, targetJid }, "failed startup proactive message");
      }
    }
  }

  private async createProactiveStarter(targetJid: string): Promise<string> {
    const memories = await this.memory.retrieve(targetJid, "conversation starter", 3);
    const memoryText =
      memories.length === 0
        ? "none"
        : memories.map((item, index) => `${index + 1}. ${item.fact}`).join("\n");
    const output = await this.gemini.generate({
      model: this.config.model,
      systemInstruction: [
        `You are ${this.config.botName}.`,
        "Write one short funny Banglish/Benglish WhatsApp opener.",
        "Keep it warm, casual, and natural. Max 1-2 short lines.",
        "No emojis spam. No NO_REPLY token."
      ].join("\n"),
      parts: [{ text: `Target JID: ${targetJid}\nRelevant memory:\n${memoryText}` }],
      temperature: 0.8,
      maxOutputTokens: 80
    });
    const cleaned = normalizeReplyOutput(output);
    return cleaned || "Ki re boss, bhalo? Ajke ki update?";
  }

  private aiStage(
    stage: "THINK" | "DECISION" | "REPLY" | "SENT" | "SKIP" | "CLAUDE",
    message: string
  ): void {
    if (!this.verboseRuntimeLogs) return;
    this.logger.info({ stage, detail: message }, "ai stage");
  }

  private logMinimalFlow(
    role: "USER" | "AI" | "ME",
    detail: string,
    senderJid?: string
  ): void {
    if (this.verboseRuntimeLogs) return;
    const stamp = new Date().toISOString().slice(11, 19);
    const actorColor = senderJid ? colorForActor(senderJid) : "";
    const roleColor =
      role === "AI" ? ANSI_AI : role === "ME" ? ANSI_ME : actorColor || "\u001b[37m";
    const roleLabel = this.paint(`[${role}]`, roleColor);
    const timeLabel = this.paint(stamp, ANSI_DIM);
    const actorLabel = senderJid
      ? `${this.paint(shortActorLabel(senderJid), actorColor || "\u001b[37m")} `
      : "";
    console.log(`${timeLabel} ${roleLabel} ${actorLabel}${detail}`);
  }

  private paint(value: string, color: string): string {
    if (!this.colorEnabled || !color) return value;
    return `${color}${value}${ANSI_RESET}`;
  }

  private async handleSelfChatMessage(
    context: IncomingContext,
    incomingText: string,
    raw: BaileysMessage
  ): Promise<boolean> {
    try {
      this.logMinimalFlow(
        "USER",
        `self-chat | ${previewText(incomingText)}`,
        context.senderJid
      );
      this.aiStage("THINK", `self-chat intent for ${context.chatJid}`);
      let reaction:string|undefined;
      const brainContext = this.conversationContext(context.chatJid,incomingText,raw);
      const result = await this.selfChat.handle(incomingText, {
        chatJid: context.chatJid,
        senderJid: context.senderJid,
        brainContext,
        styleScope:this.styleScope(context.chatJid),
        conversation: async (text) => {
          const result=await this.conversationText(text,context.chatJid,undefined,brainContext,true);
          reaction=result.stickerId;
          return result.reply || (reaction ? "" : "A IA não retornou uma resposta.");
        }
      });
      this.aiStage("REPLY", `self-chat intent=${result.intent}`);
      if (result.replies.length > 0) {
        await this.sendReplies(context.chatJid, result.replies, raw, context.senderJid);
        if (result.intent === "assistant_chat" && raw.key.fromMe && this.isSelfSenderJid(context.chatJid) &&
            !result.replies.some((reply) => /^(?:A IA está indisponível|As inteligências artificiais|[()])/i.test(reply))) {
          observePersonalStyle(incomingText, result.replies);
        }
        this.sentCount += 1;
      } else {
        this.logger.info(
          { msgId: raw?.key?.id, chatJid: context.chatJid, intent: result.intent },
          "self-chat handled (tool sent message directly, no text follow-up)"
        );
      }
      if (reaction && !await this.sendLibraryReaction(context.chatJid,reaction,raw) && !result.replies.length)
        await this.sendReplies(context.chatJid,["Não consegui enviar a figurinha agora."],raw,context.senderJid);
      appendDecisionLog(
        `${new Date().toISOString()} | chat=${context.chatJid} | sender=${context.senderJid} | decision=SELF_CHAT | intent=${result.intent}`
      );
      return true;
    } catch (error) {
      this.logger.warn({ err: stringifyErrorForLog(error) }, "self-chat handler failed");
      try {
        await this.sendReplies(
          context.chatJid,
          [`Self-chat error: ${stringifyErrorForLog(error)}`],
          raw,
          context.senderJid
        );
      } catch {
        // nothing we can do
      }
      return true;
    }
  }

  private resolveGroupLabel(jid: string): string {
    if (!jid) return jid;
    if (jid.endsWith("@g.us")) {
      const row = this.groupsCache.rows.find((r) => r.jid === jid);
      if (row && row.name) return row.name;
      const user = jid.split("@")[0] ?? jid;
      return `Group ${user.slice(-6)}`;
    }
    try {
      const storeContacts = this.sock?.store?.contacts as Record<string, unknown> | undefined;
      const entry = storeContacts?.[jid] as { name?: string; notify?: string } | undefined;
      return entry?.name || entry?.notify || (jid.split("@")[0] ?? jid);
    } catch {
      return jid.split("@")[0] ?? jid;
    }
  }

  private async resolveGroupJidByQuery(query: string): Promise<string | null> {
    const trimmed = query.trim();
    if (!trimmed) return null;
    if (trimmed.endsWith("@g.us") || trimmed.includes("@")) return trimmed;

    const groups = await this.getGroups();
    const needle = trimmed.toLowerCase();
    const matches = groups.filter((g) => (g.name ?? "").toLowerCase().includes(needle));
    if (matches.length === 0) return null;
    matches.sort((a, b) => (a.name ?? "").length - (b.name ?? "").length);
    return matches[0]?.jid ?? null;
  }

  private async sendProactiveText(targetJid: string, text: string): Promise<void> {
    if (!this.sock) return;
    const body = compactText(text);
    if (!body) return;
    try {
      await this.sock.sendPresenceUpdate("composing", targetJid);
      await sleep(randomBetween(400, 900));
      await this.sock.sendPresenceUpdate("paused", targetJid);
      await this.sock.sendMessage(targetJid, { text: body });
      this.rememberOutgoing(targetJid, body);
      const out: MessageRecord = {
        chatJid: targetJid,
        senderJid: this.ownJid || "me",
        timestampISO: new Date().toISOString(),
        role: "outgoing",
        text: body
      };
      appendChatHistory(out);
    } catch (error) {
      this.logger.warn({ err: stringifyErrorForLog(error), targetJid }, "proactive send failed");
      throw error;
    }
  }

  private shouldMediateWithClaude(chatJid: string): boolean {
    if (!this.config.claudeMediatorEnabled) return false;
    const filter = this.config.claudeMediatorChats;
    if (filter.length === 0) return true;
    if (chatJid.endsWith("@g.us")) return isGroupJidAllowed(chatJid, filter);
    // LID-aware: a filter entry in either phone or @lid form matches both.
    return isDirectJidAllowed(chatJid, filter);
  }

  /** Persist media, optionally transcribe audio with Gemini, enqueue the event, and fire trigger. */
  private async enqueueForClaudeMediator(
    context: IncomingContext,
    raw: BaileysMessage,
    names: { chatName?: string; senderName?: string }
  ): Promise<boolean> {
    try {
      let media: ClaudeBridgeMedia | undefined;
      let transcription = "";

      if (context.media) {
        const savedPath = saveIncomingMediaToDisk(
          context.media,
          context.chatJid,
          raw?.key?.id as string | undefined
        );
        media = {
          kind: context.media.kind,
          mimeType: context.media.mimeType,
          path: savedPath,
          fileName: context.media.fileName,
          caption: context.media.caption
        };

        // Auto-transcribe audio (Groq → Gladia → Gemini) so the queued event has readable text.
        if (context.media.kind === "audio" && context.media.bytes.length > 0) {
          transcription = await transcribeAudio(
            context.media.bytes,
            context.media.mimeType,
            {
              env: this.env,
              gemini: this.gemini,
              geminiModel: this.config.model,
              onLog: (msg) => this.logger.info({ chatJid: context.chatJid, provider: msg }, "voice note transcribed for Claude mediator")
            }
          ).catch((err) => {
            this.logger.warn({ err }, "voice note transcription failed, queuing without transcript");
            return "";
          });
        }
      }

      const rawId = (raw?.key?.id as string | undefined) ?? "";
      const event: ClaudeBridgeEvent = {
        id: `${Date.now()}-${rawId.replace(/[^A-Za-z0-9_-]/g, "").slice(-16) || "msg"}`,
        timestampISO: new Date().toISOString(),
        chatJid: context.chatJid,
        senderJid: context.senderJid,
        senderName: names.senderName,
        chatName: names.chatName,
        isGroup: context.isGroup,
        mentionedMe: context.mentionedMe,
        styleInstructions: conversationRules + "\n\n" + communicationStyle(this.isSelfSenderJid(context.chatJid) ? undefined : this.styleScope(context.chatJid),
          this.conversationPolicy(context.chatJid).instructions),
        // Prefer explicit text, then audio transcript, then caption
        text: context.text || transcription || context.media?.caption || "",
        // Tag so consumers know this text is a voice transcription
        ...(transcription && !context.text ? { voiceTranscript: true } : {}),
        media
      };
      enqueueClaudeEvent(event);
      const spawned = maybeSpawnClaudeTrigger(this.config, (message) =>
        this.logger.warn({ message }, "claude trigger spawn failed")
      );
      this.logger.info(
        { chatJid: context.chatJid, eventId: event.id, hasMedia: Boolean(media), hasTranscript: Boolean(transcription), spawned },
        "queued event for Claude mediator"
      );
      return true;
    } catch (error) {
      this.logger.warn({ error }, "failed to enqueue Claude mediator event");
      return false;
    }
  }

  /**
   * Send a text on behalf of the Claude mediator with the usual human-like typing delay.
   * Accepts a phone number, @s.whatsapp.net, @lid, or @g.us target. `|||` splits the
   * text into multiple messages (max 5). Outgoing lines land in data/chats/ as usual.
   */
  public async sendMediatedText(
    targetInput: string,
    text: string
  ): Promise<{ jid: string; parts: number }> {
    if (!this.sock) throw new Error("WhatsApp socket not connected");
    const jid = toDirectTargetJid(targetInput);
    const chunks = text
      .split("|||")
      .map((part) => compactText(part))
      .filter((part) => part.length > 0)
      .slice(0, 5);
    if (chunks.length === 0) throw new Error("text is empty");
    if (jid.endsWith("@g.us")) {
      const permission = await this.checkGroupSendPermission(jid);
      if (!permission.allowed) {
        throw new Error(`cannot send to group: ${permission.reason}`);
      }
    }
    await this.sendReplies(jid, chunks, undefined, jid);
    this.sentCount += 1;
    return { jid, parts: chunks.length };
  }

  public getKnownContacts(): Array<{ jid: string; name: string }> {
    const jids = new Set([
      ...listKnownDirectChatJidsFromLocal(),
      ...this.config.allowedDirectJids,
      ...this.config.autoReplyDirectJids
    ]);
    return [...jids].filter((jid) => !this.isSelfSenderJid(jid))
      .map((jid) => ({ jid, name: this.resolveContactDisplayName(jid) ?? jid }));
  }

  public getOwnerJid() { const owner = loadIdentity()?.owner; return businessSession ? (owner ? owner + "@s.whatsapp.net" : "") : this.ownJid; }

  public identityRole(jid: string) {
    if (!businessSession || jid.endsWith("@g.us") || this.isSelfSenderJid(jid)) return "user";
    const identity = loadIdentity();
    if (identity?.owner && isDirectJidAllowed(jid,phoneAliases(identity.owner))) return "owner";
    if (identity && isDirectJidAllowed(jid,identity.administrators.flatMap(phoneAliases))) return "administrator";
    return "user";
  }

  public async identitySnapshot() {
    const configured = loadIdentity();
    const status = this.getUiSessionSnapshot();
    const cached = this.directoryPhotos.get(this.ownJid);
    let photo = cached?.url;
    if (status.whatsappConnected && (!businessSession || this.verifiedBusiness) && this.ownJid && this.sock && (!cached || cached.until < Date.now())) {
      this.directoryPhotos.set(this.ownJid,{until:Date.now()+60_000});
      photo = await Promise.race([this.sock.profilePictureUrl(this.ownJid,"image").catch(() => undefined),sleep(2500).then(() => undefined)]);
      if (photo?.startsWith("https://")) this.directoryPhotos.set(this.ownJid,{url:photo,until:Date.now()+300_000});
    }
    return {configured,activeMode:businessSession ? "business" : "legacy",connectedJid:status.whatsappConnected ? this.ownJid : undefined,
      botName:this.config.botName,photo:photo?.startsWith("https://") ? photo : undefined,status };
  }

  public getOwnJid(): string {
    return this.ownJid;
  }

  /** Send a local file as a WhatsApp attachment on behalf of the Claude mediator. */
  public async sendMediatedFile(args: {
    to: string;
    absolutePath: string;
    fileName?: string;
    caption?: string;
  }): Promise<{ jid: string; fileName: string }> {
    if (!this.sock) throw new Error("WhatsApp socket not connected");
    const jid = toDirectTargetJid(args.to);
    await this.sendLocalFile({
      chatJid: jid,
      absolutePath: args.absolutePath,
      fileName: args.fileName,
      caption: args.caption
    });
    return { jid, fileName: args.fileName ?? path.basename(args.absolutePath) };
  }

  /** Memory retrieval for the Claude mediator (hybrid SQLite + embeddings, same path the Gemini pipeline uses). */
  public async retrieveMemoriesForClaude(
    scopeJid: string,
    query: string,
    limit: number
  ): Promise<MemoryItem[]> {
    await this.memory.ensureReady();
    return this.memory.retrieve(scopeJid, query, limit);
  }

  /**
   * Owner-scope memories (facts about/for the account owner) for the Claude mediator.
   * The owner has several identities (phone JID, @lid, selfSenderJids) and auto-memory
   * may have written under any of them — retrieve from every scope and dedupe.
   */
  public async retrieveOwnerMemoriesForClaude(query: string, limit: number): Promise<MemoryItem[]> {
    if (!this.getOwnerJid()) return [];
    await this.memory.ensureReady();
    const scopes = new Set<string>([this.getOwnerJid()]);
    if (this.ownLidHintJid) scopes.add(this.ownLidHintJid);
    for (const jid of businessSession ? [] : this.config.selfSenderJids ?? []) {
      const trimmed = jid.trim();
      if (trimmed) scopes.add(trimmed);
    }
    const batches = await Promise.all(
      [...scopes].map((scope) => this.memory.retrieve(scope, query, limit).catch(() => []))
    );
    const seen = new Set<string>();
    const merged: MemoryItem[] = [];
    for (const item of batches.flat()) {
      const key = item.fact.trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged.slice(0, limit);
  }
}

function stringifyErrorForLog(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function collectStickerFiles(rootDir: string, maxDepth: number, maxFiles: number): string[] {
  const files: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];

  while (queue.length > 0 && files.length < maxFiles) {
    const current = queue.shift();
    if (!current) break;

    for (const entry of readdirSync(current.dir)) {
      const absolute = path.join(current.dir, entry);
      const isDir = lstatSync(absolute).isDirectory();
      if (isDir) {
        if (current.depth < maxDepth) {
          queue.push({ dir: absolute, depth: current.depth + 1 });
        }
        continue;
      }
      if (path.extname(absolute).toLowerCase() === ".webp") {
        files.push(absolute);
      }
      if (files.length >= maxFiles) break;
    }
  }

  return files;
}

function guessMimeTypeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".pdf":
      return "application/pdf";
    case ".txt":
      return "text/plain";
    case ".md":
      return "text/markdown";
    case ".json":
      return "application/json";
    case ".csv":
      return "text/csv";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".mp4":
      return "video/mp4";
    default:
      return "application/octet-stream";
  }
}

function isImageExt(ext: string): boolean {
  return [".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"].includes(ext);
}

function isVideoExt(ext: string): boolean {
  return [".mp4", ".mov", ".mkv", ".webm"].includes(ext);
}

function isAudioExt(ext: string): boolean {
  return [".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac"].includes(ext);
}

function normalizeGeminiInlineMimeType(mimeType: string): string {
  const raw = compactText(mimeType).toLowerCase();
  if (!raw) return "application/octet-stream";
  const base = raw.split(";")[0]?.trim() ?? raw;
  if (!base) return "application/octet-stream";
  if (base === "audio/opus") return "audio/ogg";
  return base;
}

function isExplicitVoiceToolIntent(input: string): boolean {
  const text = compactText(input).toLowerCase();
  if (!text) return false;

  if (text.includes("send_voice_reply") || text.includes("end_voice_reply")) {
    return true;
  }

  return (
    /voice\s*(msg|message|note)/.test(text) ||
    /voice\s*reply/.test(text) ||
    /tool\s*call.*voice/.test(text) ||
    /voice.*tool\s*call/.test(text)
  );
}

function defaultExplicitVoiceReplyText(): string {
  return "Ami voice-e reply dicchi, bolo ki niye kotha bolbo.";
}

function buildMediaSendTargets(chatJid: string): string[] {
  const targets = new Set<string>();
  targets.add(chatJid);

  if (chatJid.endsWith("@g.us")) {
    return [...targets];
  }

  const user = compactText(chatJid.split("@")[0] ?? "");
  if (!user) {
    return [...targets];
  }

  if (chatJid.endsWith("@lid")) {
    targets.add(`${user}@s.whatsapp.net`);
  } else if (chatJid.endsWith("@s.whatsapp.net")) {
    targets.add(`${user}@lid`);
  }

  return [...targets];
}

function parseTextToolCalls(
  text: string
): Array<{ id?: string; name: string; args: Record<string, unknown> }> {
  if (!text) return [];

  const allowedNames = new Set([
    "list_available_tools",
    "list_local_files",
    "read_local_file",
    "share_local_file",
    "send_sticker",
    "send_gif",
    "send_klipy_gif",
    "send_voice_reply",
    "end_voice_reply",
    "send_image_reply",
    "send_meme_reply",
    "send_styled_quote_card",
    "send_voice_plus_text",
    "send_reaction_combo"
  ]);

  const calls: Array<{ id?: string; name: string; args: Record<string, unknown> }> = [];
  const pattern =
    /(?:default_api\.)?(list_available_tools|list_local_files|read_local_file|share_local_file|send_sticker|send_gif|send_klipy_gif|send_voice_reply|end_voice_reply|send_image_reply|send_meme_reply|send_styled_quote_card|send_voice_plus_text|send_reaction_combo)\s*\(([^)]*)\)/gim;

  let match: RegExpExecArray | null = null;
  while ((match = pattern.exec(text)) !== null) {
    const name = compactText(match[1] ?? "");
    if (!name || !allowedNames.has(name)) continue;
    const rawArgs = match[2] ?? "";
    calls.push({
      name,
      args: parseTextToolArgs(rawArgs)
    });
  }

  return calls;
}

function parseTextToolArgs(raw: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const input = compactText(raw);
  if (!input) return args;

  const keyValuePattern =
    /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*('(?:\\'|[^'])*'|"(?:\\"|[^"])*"|`(?:\\`|[^`])*`|[^,]+)(?:,|$)/g;

  let match: RegExpExecArray | null = null;
  while ((match = keyValuePattern.exec(raw)) !== null) {
    const key = compactText(match[1] ?? "");
    const valueRaw = compactText(match[2] ?? "");
    if (!key) continue;
    args[key] = parseTextToolArgValue(valueRaw);
  }

  if (Object.keys(args).length === 0 && input) {
    args.path = parseTextToolArgValue(input);
  }

  return args;
}

function parseTextToolArgValue(raw: string): unknown {
  const value = compactText(raw);
  if (!value) return "";

  const wrappedSingle = value.startsWith("'") && value.endsWith("'");
  const wrappedDouble = value.startsWith('"') && value.endsWith('"');
  const wrappedBacktick = value.startsWith("`") && value.endsWith("`");
  if (wrappedSingle || wrappedDouble || wrappedBacktick) {
    return value.slice(1, -1);
  }

  const lowered = value.toLowerCase();
  if (lowered === "true") return true;
  if (lowered === "false") return false;
  if (lowered === "null") return null;

  const asNumber = Number(value);
  if (Number.isFinite(asNumber)) return asNumber;

  return value;
}

function stripParsedToolCallText(text: string): string {
  if (!text) return "";
  // Strip call-style: send_gif(query='...') or default_api.send_gif(...)
  let result = text.replace(
    /`?\s*(?:default_api\.)?(list_available_tools|list_local_files|read_local_file|share_local_file|send_sticker|send_gif|send_klipy_gif|send_voice_reply|end_voice_reply|send_image_reply|send_meme_reply|send_styled_quote_card|send_voice_plus_text|send_reaction_combo)\s*\([^`)]*\)\s*`?/gim,
    " "
  );
  // Strip ```tool_outputs {...}``` blocks that the model sometimes emits in text
  result = result.replace(/```tool_outputs[\s\S]*?```/gi, " ");
  // Strip any remaining fenced code block that contains only JSON/dict-like content (tool result blobs)
  result = result.replace(/```[a-z_]*\s*\{[\s\S]*?\}\s*```/gi, " ");
  return compactText(result);
}

function extractNarratedGifQuery(replyText: string, fallbackContext: string): string {
  const text = compactText(replyText).toLowerCase();
  if (!text) return "";

  const hasGifWord = /\bgif\b|giphy|tenor|klipy/.test(text);
  if (!hasGifWord) return "";

  const hasSendIntent =
    /(send|sending|patha|pathao|pathachi|pathachchi|pathabo|pathaun|bhej|share)/.test(text) ||
    /(?:i|ami|main)\s+(?:will|can|gonna)\s+send/.test(text);
  if (!hasSendIntent) return "";

  const fromQuoted = replyText.match(/["'`]{1}([^"'`]{2,80})["'`]{1}/);
  if (fromQuoted?.[1]) {
    return deriveGifQuery(fromQuoted[1]);
  }

  const fallback = compactText(fallbackContext);
  if (fallback) {
    return deriveGifQuery(fallback);
  }

  return "reaction gif";
}

function deriveGifQuery(source: string): string {
  const normalized = compactText(source).toLowerCase();
  if (!normalized) return "reaction gif";
  return normalized
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .join(" ");
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function clampFloat(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeTtsLanguage(value: string | undefined): string {
  const compact = compactText(value ?? "").toLowerCase();
  if (!compact) return "en";
  if (/^[a-z]{2}$/.test(compact)) return compact;
  if (/^[a-z]{2}[-_][a-z]{2}$/.test(compact)) {
    return compact.replace("_", "-");
  }
  return "en";
}

function normalizeGeminiTtsVoice(value: string | undefined, fallback: string): string {
  const compact = compactText(value ?? "").toLowerCase();
  if (compact) {
    const matched = GEMINI_TTS_VOICE_LOOKUP.get(compact);
    if (matched) return matched;
  }

  const fallbackMatched = GEMINI_TTS_VOICE_LOOKUP.get(fallback.toLowerCase());
  return fallbackMatched ?? "Kore";
}

function buildGeminiSingleSpeakerPrompt(args: {
  transcript: string;
  language: string;
  speed: number;
}): string {
  return [
    "Read the transcript exactly as written. Do not add extra words or headings.",
    `Language: ${args.language}.`,
    `Pacing: ${toPacingInstruction(args.speed)}.`,
    "Style: expressive, natural, and conversational.",
    "TRANSCRIPT:",
    args.transcript
  ].join("\n");
}

function buildGeminiMultiSpeakerPrompt(args: {
  script: string;
  speaker1Name: string;
  speaker2Name: string;
  language: string;
  speed: number;
}): string {
  const script = ensureSpeakerScript(args.script, args.speaker1Name, args.speaker2Name);
  return [
    "Generate two-speaker TTS dialogue exactly from the transcript.",
    `Speakers are ${args.speaker1Name} and ${args.speaker2Name}.`,
    `Language: ${args.language}.`,
    `Pacing: ${toPacingInstruction(args.speed)}.`,
    "Do not add any narration or extra lines.",
    "TRANSCRIPT:",
    script
  ].join("\n");
}

function toPacingInstruction(speed: number): string {
  if (speed <= 0.8) return "slow and calm with clear pauses";
  if (speed >= 1.3) return "fast and energetic but still intelligible";
  return "natural conversational pace";
}

function ensureSpeakerScript(script: string, speaker1Name: string, speaker2Name: string): string {
  const compact = compactText(script);
  const speaker1Pattern = new RegExp(`\\b${escapeRegExp(speaker1Name)}\\s*:`, "i");
  const speaker2Pattern = new RegExp(`\\b${escapeRegExp(speaker2Name)}\\s*:`, "i");
  if (speaker1Pattern.test(compact) && speaker2Pattern.test(compact)) {
    return compact;
  }

  const turns = compact
    .split(/(?<=[.!?])\s+/)
    .map((segment) => compactText(segment))
    .filter(Boolean)
    .slice(0, 10);

  if (turns.length === 0) {
    return `${speaker1Name}: ${compact}`;
  }

  return turns
    .map((turn, index) => `${index % 2 === 0 ? speaker1Name : speaker2Name}: ${turn}`)
    .join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wrapPcm16LeAsWav(pcmData: Buffer, sampleRateHz: number): Buffer {
  const safeRate = clampInt(sampleRateHz, 8_000, 96_000);
  const channels = 1;
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = safeRate * blockAlign;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(safeRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

function prepareGeminiTtsAudioForWhatsApp(args: {
  data: Buffer;
  mimeType: string;
  sampleRateHz: number;
}): {
  data: Buffer;
  mimeType: string;
  ptt: boolean;
  format: "ogg_opus" | "wav" | "pcm_to_wav" | "audio_generic";
} {
  const normalizedMime = compactText(args.mimeType).toLowerCase();
  const baseMime = normalizedMime.split(";")[0]?.trim() || normalizedMime;

  if (
    normalizedMime.includes("audio/ogg") ||
    normalizedMime.includes("audio/opus") ||
    normalizedMime.includes("codecs=opus")
  ) {
    return {
      data: args.data,
      mimeType: "audio/ogg; codecs=opus",
      ptt: true,
      format: "ogg_opus"
    };
  }

  if (
    baseMime === "audio/wav" ||
    baseMime === "audio/x-wav" ||
    baseMime === "audio/wave"
  ) {
    return {
      data: args.data,
      mimeType: "audio/wav",
      ptt: false,
      format: "wav"
    };
  }

  if (
    normalizedMime.includes("audio/pcm") ||
    normalizedMime.includes("audio/l16") ||
    normalizedMime.includes("audio/raw") ||
    normalizedMime.includes("rate=")
  ) {
    return {
      data: wrapPcm16LeAsWav(args.data, args.sampleRateHz),
      mimeType: "audio/wav",
      ptt: false,
      format: "pcm_to_wav"
    };
  }

  if (baseMime.startsWith("audio/")) {
    return {
      data: args.data,
      mimeType: baseMime,
      ptt: false,
      format: "audio_generic"
    };
  }

  return {
    data: wrapPcm16LeAsWav(args.data, args.sampleRateHz),
    mimeType: "audio/wav",
    ptt: false,
    format: "pcm_to_wav"
  };
}

async function transcodeAudioToOggOpus(args: {
  data: Buffer;
  mimeType: string;
  sampleRateHz: number;
}): Promise<Buffer | null> {
  const normalizedMime = compactText(args.mimeType).toLowerCase();
  const baseMime = normalizedMime.split(";")[0]?.trim() || normalizedMime;

  const wavInput =
    baseMime === "audio/wav" || baseMime === "audio/x-wav" || baseMime === "audio/wave"
      ? args.data
      : wrapPcm16LeAsWav(args.data, args.sampleRateHz);

  ensureTtsTempDir();
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const inPath = path.join(TTS_TMP_DIR, `in-${token}.wav`);
  const outPath = path.join(TTS_TMP_DIR, `out-${token}.ogg`);

  try {
    writeFileSync(inPath, wavInput);
    const ok = await runFfmpegOpusTranscode(inPath, outPath);
    if (!ok || !existsSync(outPath)) return null;
    const ogg = readFileSync(outPath);
    if (!ogg || ogg.length === 0) return null;
    return ogg;
  } catch {
    return null;
  } finally {
    safeRemoveFile(inPath);
    safeRemoveFile(outPath);
  }
}

function ensureTtsTempDir(): void {
  if (!existsSync(TTS_TMP_DIR)) {
    mkdirSync(TTS_TMP_DIR, { recursive: true });
  }
}

function runFfmpegOpusTranscode(inputWavPath: string, outputOggPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputWavPath,
        "-c:a",
        "libopus",
        "-b:a",
        "32k",
        "-vbr",
        "on",
        "-compression_level",
        "10",
        "-application",
        "voip",
        outputOggPath
      ],
      { windowsHide: true }
    );

    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
  });
}

function safeRemoveFile(filePath: string): void {
  try {
    rmSync(filePath, { force: true });
  } catch {
    // ignore best-effort temp cleanup failures
  }
}

function stylePromptForImage(
  prompt: string,
  style: "image" | "meme" | "quote_card"
): string {
  const base = compactText(prompt);
  if (style === "meme") {
    return `${base}. Meme-style visual, expressive composition, internet-culture energy, bold readable layout.`;
  }
  if (style === "quote_card") {
    return `${base}. Premium quote-card design, elegant typography, soft gradient background, highly readable text layout.`;
  }
  return `${base}. Photorealistic or high-quality digital art, clean composition, rich detail.`;
}

function buildPollinationsImageUrl(args: {
  prompt: string;
  width: number;
  height: number;
  seed: number;
  style: "image" | "meme" | "quote_card";
}): string {
  const prompt = stylePromptForImage(args.prompt, args.style);
  const width = clampInt(args.width, 512, 1536);
  const height = clampInt(args.height, 512, 1536);
  const seed = clampInt(args.seed, 1, 2147483647);
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${width}&height=${height}&seed=${seed}&model=flux&nologo=true`;
}

function defaultImageCaption(
  style: "image" | "meme" | "quote_card",
  prompt: string
): string {
  const short = previewText(prompt, 72);
  if (style === "meme") return `meme drop: ${short}`;
  if (style === "quote_card") return "styled quote card";
  return `image: ${short}`;
}

function toKlipyCustomerId(value: string): string {
  const compact = compactText(value || "");
  const userPart = compact.split("@")[0]?.split(":")[0] ?? compact;
  const sanitized = userPart.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64);
  return sanitized || "talky_user";
}

function normalizeKlipyLocale(value: string | undefined): string | undefined {
  const compact = compactText(value ?? "").toLowerCase();
  if (/^[a-z]{2}$/.test(compact)) return compact;
  const localeMatch = compact.match(/^[a-z]{2}_[a-z]{2}$/);
  if (localeMatch) {
    const country = compact.split("_")[1];
    if (country && /^[a-z]{2}$/.test(country)) return country;
  }
  return undefined;
}

function isToolListIntent(input: string): boolean {
  const text = compactText(input).toLowerCase();
  if (!text) return false;

  const keywords = [
    "tool list",
    "list tools",
    "available tools",
    "what tools",
    "ki ki tool",
    "tool call korte",
    "tool call list",
    "registry"
  ];

  return keywords.some((keyword) => text.includes(keyword));
}

function inferMemoryFact(text: string): string | null {
  if (!text) return null;
  if (text.length > 220) return null;
  const low = text.toLowerCase();
  const personalCue = low.includes("i ") || low.includes("my ") || low.includes("i'm ");
  const imperativeCue =
    /\b(remember|dont forget|don't forget|note that|keep in mind|remind me|save this)\b/i.test(
      text
    );
  const scheduleCue =
    /\b(meeting|meet|call|appointment|appt|deadline|due|flight|interview|class|exam|party|dinner|lunch)\b/i.test(
      text
    ) && /\b(at|on|by|tomorrow|tonight|today|am|pm|\d{1,2}(:\d{2})?)\b/i.test(text);
  if (!personalCue && !imperativeCue && !scheduleCue) return null;
  return text;
}

export async function listJoinedGroups(): Promise<void> {
  const logger = pino({ level: "warn" });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    auth: state,
    version,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    fireInitQueries: false,
    syncFullHistory: false,
    shouldIgnoreJid: shouldIgnoreIncomingJid,
    shouldSyncHistoryMessage: () => false,
    logger
  });

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async (update: any) => {
    if (update?.qr) {
      console.log("\nScan this QR in WhatsApp > Linked devices:\n");
      qrcode.generate(update.qr, { small: true });
    }
    if (update?.connection === "open") {
      const rows = await fetchJoinedGroups(sock);
      console.log(JSON.stringify(rows, null, 2));
      process.exit(0);
    }
    if (update?.connection === "close") {
      const code = update?.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.error("Logged out. Remove wa_auth and run again.");
        process.exit(1);
      }
      if (code === DisconnectReason.connectionReplaced || code === 440) {
        console.error("Connection replaced. Ensure only one Talky process is running.");
        process.exit(1);
      }
    }
  });

  await new Promise(() => undefined);
}

export async function listActiveGroups(config: AppConfig): Promise<void> {
  const logger = pino({ level: "warn" });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    auth: state,
    version,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    fireInitQueries: false,
    syncFullHistory: false,
    shouldIgnoreJid: shouldIgnoreIncomingJid,
    shouldSyncHistoryMessage: () => false,
    logger
  });

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async (update: any) => {
    if (update?.qr) {
      console.log("\nScan this QR in WhatsApp > Linked devices:\n");
      qrcode.generate(update.qr, { small: true });
    }
    if (update?.connection === "open") {
      const rows = await fetchJoinedGroups(sock);
      const active = rows.filter((group) => {
        if (config.mutedGroupJids.includes(group.jid)) return false;
        if (config.allowedGroupJids.length === 0) return false;
        return config.allowedGroupJids.includes(group.jid);
      });
      console.log(JSON.stringify(active, null, 2));
      process.exit(0);
    }
    if (update?.connection === "close") {
      const code = update?.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.error("Logged out. Remove wa_auth and run again.");
        process.exit(1);
      }
      if (code === DisconnectReason.connectionReplaced || code === 440) {
        console.error("Connection replaced. Ensure only one Talky process is running.");
        process.exit(1);
      }
    }
  });

  await new Promise(() => undefined);
}

export async function sendDirectProactiveMessage(args: {
  target: string;
  config: AppConfig;
  env: AppEnv;
}): Promise<void> {
  const logger = pino({ level: "warn" });
  const targetJid = toDirectTargetJid(args.target);
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    auth: state,
    version,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    fireInitQueries: false,
    syncFullHistory: false,
    shouldIgnoreJid: shouldIgnoreIncomingJid,
    shouldSyncHistoryMessage: () => false,
    logger
  });

  const gemini = new GeminiClient(args.env.geminiApiKey);
  const memory = new MemoryService(args.env.mem0ApiKey);

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async (update: any) => {
    if (update?.qr) {
      console.log("\nScan this QR in WhatsApp > Linked devices:\n");
      qrcode.generate(update.qr, { small: true });
    }
    if (update?.connection === "open") {
      const memories = await memory.retrieve(targetJid, "conversation starter", 3);
      const memoryText =
        memories.length === 0
          ? "none"
          : memories.map((item, index) => `${index + 1}. ${item.fact}`).join("\n");
      let text = "Ki re boss, bhalo? Ajke ki update?";
      try {
        const output = await gemini.generate({
          model: args.config.model,
          systemInstruction: [
            `You are ${args.config.botName}.`,
            "Write one short funny Banglish/Benglish WhatsApp opener.",
            "Keep it warm, casual, and natural. Max 1-2 short lines.",
            "No NO_REPLY token."
          ].join("\n"),
          parts: [{ text: `Target JID: ${targetJid}\nRelevant memory:\n${memoryText}` }],
          temperature: 0.8,
          maxOutputTokens: 80
        });
        const cleaned = normalizeReplyOutput(output);
        if (cleaned) text = cleaned;
      } catch {
        // fallback text already set
      }

      await sock.sendPresenceUpdate("composing", targetJid);
      await sleep(randomBetween(900, 1800));
      await sock.sendPresenceUpdate("paused", targetJid);
      await sock.sendMessage(targetJid, { text });
      console.log(`Proactive message sent to ${targetJid}: ${text}`);
      process.exit(0);
    }
    if (update?.connection === "close") {
      const code = update?.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.error("Logged out. Remove wa_auth and run again.");
        process.exit(1);
      }
      if (code === DisconnectReason.connectionReplaced || code === 440) {
        console.error("Connection replaced. Ensure only one Talky process is running.");
        process.exit(1);
      }
    }
  });

  await new Promise(() => undefined);
}

async function fetchJoinedGroups(
  sock: any
): Promise<DirectoryGroup[]> {
  const groups = await sock.groupFetchAllParticipating();
  return Object.values(groups).map((group: any) => ({
    jid: group.id,
    name: group.subject, participants: group.size ?? group.participants?.length
  }));
}

function isGroupJidAllowed(chatJid: string, allowedGroupJids: string[]): boolean {
  const needle = chatJid.trim().toLowerCase();
  return allowedGroupJids.some((g) => g.trim().toLowerCase() === needle);
}

export function isDirectJidAllowed(chatJid: string, allowlist: string[]): boolean {
  const incoming = buildDirectIdentifiers(chatJid);
  for (const raw of allowlist) {
    const allowed = buildDirectIdentifiers(raw);
    for (const value of allowed) {
      if (incoming.has(value)) return true;
    }
  }
  return false;
}

function buildDirectIdentifiers(input: string): Set<string> {
  try {
    const target = normalizeJidInput(input.toLowerCase());
    if ((target.kind !== "phone" && target.kind !== "lid") || !/^\d+$/.test(target.digits)) return new Set();
    const values = new Set([target.jid]);
    const mapped = target.kind === "phone" ? lidDigitsForPhone(target.digits) : phoneDigitsForLid(target.digits);
    if (mapped) values.add(mapped + (target.kind === "phone" ? "@lid" : "@s.whatsapp.net"));
    return values;
  } catch {
    return new Set();
  }
}

function normalizeReplyOutput(raw: string): string {
  const trimmed = compactText(raw);
  if (!trimmed) return "";
  if (/^NO_REPLY$/i.test(trimmed)) return "";
  const withoutToken = compactText(trimmed.replace(/\bNO_REPLY\b/gi, ""));
  return withoutToken;
}

function splitReplyOutputToMessages(reply: string): string[] {
  const normalized = normalizeReplyOutput(reply);
  if (!normalized) return [];
  if (!normalized.includes("|||")) return [normalized];
  const cleaned = normalized
    .split("|||")
    .map((part) => compactText(part))
    .filter((part) => part.length > 0);
  if (cleaned.length === 0) return [normalized];
  return cleaned.slice(0, 2);
}

function toDirectTargetJid(input: string): string {
  const { jid } = normalizeJidInput(input);
  return jid;
}

// WAMessage.messageTimestamp is either a number (seconds) or a protobuf Long.
// Returns unix seconds or null when the value is missing/unparseable.
function diagnosticMessageId(id: unknown): string | undefined {
  return typeof id === "string" && id ? createHash("sha256").update(id).digest("hex").slice(0,10) : undefined;
}

function diagnosticJidKind(jid: unknown): string {
  if (typeof jid !== "string") return "missing";
  const server = jid.split("@").pop();
  return server === "s.whatsapp.net" ? "phone" : server === "lid" ? "lid" : server === "g.us" ? "group" : "other";
}

function parseWhatsAppTimestamp(value: unknown): {ms:number;unit:"s"|"ms"} | undefined {
  try {
    let n: number;
    if (typeof value === "number" || typeof value === "bigint" || (typeof value === "string" && /^\d+$/.test(value))) {
      n = Number(value);
    } else if (value && typeof value === "object") {
      const long = value as {toNumber?:()=>number;low?:number;high?:number};
      n = typeof long.toNumber === "function" ? long.toNumber() :
        typeof long.low === "number" && Number.isInteger(long.high ?? 0)
          ? (long.high ?? 0) * 0x100000000 + (long.low >>> 0) : NaN;
    } else return;
    if (!Number.isSafeInteger(n) || n <= 0) return;
    const unit = n >= 100_000_000_000 ? "ms" : "s";
    const ms = unit === "ms" ? n : n*1000;
    if (ms < 946684800000 || ms >= 4102444800000) return;
    return {ms,unit};
  } catch { return; }
}
function extractMessageTimestampSeconds(value: unknown): number | null {
  const parsed = parseWhatsAppTimestamp(value);
  return parsed ? Math.floor(parsed.ms/1000) : null;
}

export type ContactResolution = {
  input: string;
  phoneJid: string | null;
  lidJid: string | null;
  exists: boolean;
  warnings: string[];
};

export async function resolveContactJid(input: string): Promise<ContactResolution> {
  const warnings: string[] = [];
  const parsed = normalizeJidInput(input);

  if (parsed.kind === "group" || parsed.kind === "broadcast") {
    throw new Error(`contact:resolve expects a user JID/phone, got ${parsed.kind}: ${input}`);
  }

  const initialPhoneJid = parsed.kind === "phone" ? parsed.jid : null;
  const initialLidJid = parsed.kind === "lid" ? parsed.jid : null;

  const logger = pino({ level: "warn" });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    auth: state,
    version,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    fireInitQueries: false,
    syncFullHistory: false,
    shouldIgnoreJid: shouldIgnoreIncomingJid,
    shouldSyncHistoryMessage: () => false,
    logger
  });
  sock.ev.on("creds.update", saveCreds);

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("connection timeout — is wa_auth valid? try `bun run start` once first"));
      }, 30_000);
      sock.ev.on("connection.update", (update: any) => {
        if (update?.qr) {
          clearTimeout(timer);
          reject(new Error("no active session — run `bun run start` and scan the QR first"));
        }
        if (update?.connection === "open") {
          clearTimeout(timer);
          resolve();
        }
        if (update?.connection === "close") {
          const code = update?.lastDisconnect?.error?.output?.statusCode;
          if (code === DisconnectReason.loggedOut) {
            clearTimeout(timer);
            reject(new Error("logged out — run `bun run relink` for a fresh QR"));
          }
        }
      });
    });

    let phoneJid = initialPhoneJid;
    let exists = false;
    if (parsed.kind === "phone" || (parsed.kind === "lid" && /^\d+$/.test(parsed.digits))) {
      const lookupDigits = parsed.digits;
      try {
        const results = await sock.onWhatsApp(lookupDigits);
        const match = results?.find((entry: any) => entry?.exists);
        if (match) {
          phoneJid = match.jid ?? `${lookupDigits}@s.whatsapp.net`;
          exists = true;
        } else {
          warnings.push(`WhatsApp says this number is not registered: ${lookupDigits}`);
          phoneJid = phoneJid ?? `${lookupDigits}@s.whatsapp.net`;
        }
      } catch (error) {
        warnings.push(
          `onWhatsApp lookup failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    let lidJid = initialLidJid;
    if (!lidJid && phoneJid) {
      try {
        const lidStore = (sock as any).signalRepository?.lidMapping;
        if (lidStore?.getLIDForPN) {
          const lid = await lidStore.getLIDForPN(phoneJid);
          if (typeof lid === "string" && lid) {
            lidJid = lid.split(":")[0].endsWith("@lid") ? lid.split(":")[0] : lid;
          } else {
            warnings.push("no @lid mapping cached yet — exchange at least one message with this contact first");
          }
        }
      } catch (error) {
        warnings.push(
          `LID lookup failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    return {
      input,
      phoneJid,
      lidJid,
      exists,
      warnings
    };
  } finally {
    try {
      sock.ev.removeAllListeners("connection.update");
      sock.end(undefined as any);
    } catch {
      // ignore
    }
  }
}
