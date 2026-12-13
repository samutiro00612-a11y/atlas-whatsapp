import { requestJson as fetchJson } from '@/lib/request-json'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { toast } from 'sonner'
import {
  applyPermissionsSliceToConfig,
  readPermissionsSlice,
  type ChatEntry,
  type DebugLogEvent,
  type GroupRow,
  type PersonaPayload,
  type StatusPayload,
  type TalkyConfig,
  type UnauthorizedCandidate,
} from '@/types/api'

type TalkyConsoleState = {
  status: StatusPayload | null
  config: TalkyConfig | null
  /** Working copy for Allowlists / permissions; synced from server when not dirty. */
  configDraft: TalkyConfig | null
  configDirty: boolean
  unauthorized: UnauthorizedCandidate[]
  groups: GroupRow[]
  chats: Record<string, ChatEntry[]>
  editingPersona: PersonaPayload
  personaDirty: boolean
  debugEvents: DebugLogEvent[]
  refresh: () => Promise<void>
  setEditingPersona: (next: PersonaPayload) => void
  savePersona: () => Promise<void>
  patchConfigDraft: (
    patch: Partial<TalkyConfig> | ((prev: TalkyConfig) => TalkyConfig),
  ) => void
  saveConfigDraft: () => Promise<boolean>
  resetConfigDraft: () => void
  resolveUnauthorized: (
    jid: string,
    action: 'allow' | 'discard',
    listType: 'direct' | 'group',
  ) => Promise<void>
  sessionAction: (action: 'relink' | 'repair' | 'full-relink') => Promise<void>
  deleteChat: (jid: string) => Promise<boolean>
}

const TalkyConsoleContext = createContext<TalkyConsoleState | null>(null)

const POLL_MS = 3000
/** After relink, poll status faster while Baileys emits a new QR. */
const RELINK_FAST_POLL_MS = 1000
const RELINK_FAST_POLL_DURATION_MS = 60_000

/** GET JSON without throwing — avoids one failing `/api/*` breaking the whole console. */
async function fetchJsonSafe<T>(path: string): Promise<T | null> {
  try {
    return await fetchJson<T>(path)
  } catch (e) {
    console.warn(`[Talky UI] ${path}`, e)
    return null
  }
}

export function TalkyConsoleProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<StatusPayload | null>(null)
  const [config, setConfig] = useState<TalkyConfig | null>(null)
  const [unauthorized, setUnauthorized] = useState<UnauthorizedCandidate[]>([])
  const [groups, setGroups] = useState<GroupRow[]>([])
  const [chats, setChats] = useState<Record<string, ChatEntry[]>>({})
  const [editingPersona, setEditingPersonaState] = useState<PersonaPayload>({
    soul: '',
    communicationRules: '',
    recentMemory: '',
  })
  const [personaDirty, setPersonaDirty] = useState(false)
  const [debugEvents, setDebugEvents] = useState<DebugLogEvent[]>([])
  const personaInitialized = useRef(false)
  const configDirtyRef = useRef(false)
  const [configDraft, setConfigDraft] = useState<TalkyConfig | null>(null)
  const [configDirty, setConfigDirty] = useState(false)
  const fetchOkRef = useRef(true)

  const fetchData = useCallback(async () => {
    const st = await fetchJsonSafe<StatusPayload>('/api/status')
    if (st) setStatus(st)

    /** Avoid hammering `/api/groups` while WhatsApp is down/relinking — cuts Vite proxy "socket hang up" spam. */
    const fetchGroups =
      st ? fetchJsonSafe<GroupRow[]>('/api/groups') : Promise.resolve(null)

    const [cfg, unauth, grp, per, ch, dbg] = await Promise.all([
      fetchJsonSafe<TalkyConfig>('/api/config'),
      fetchJsonSafe<UnauthorizedCandidate[]>('/api/unauthorized'),
      fetchGroups,
      fetchJsonSafe<PersonaPayload>('/api/persona'),
      fetchJsonSafe<Record<string, ChatEntry[]>>('/api/chats'),
      fetchJsonSafe<DebugLogEvent[]>('/api/logs/events?limit=300'),
    ])

    const heartbeatOk = st !== null

    if (cfg) {
      setConfig(cfg)
      setConfigDraft((prev) => {
        if (configDirtyRef.current && prev) return prev
        return structuredClone(cfg)
      })
    }
    if (unauth) setUnauthorized(unauth)
    if (grp && Array.isArray(grp)) setGroups(grp)
    if (ch) setChats(ch)
    if (dbg && Array.isArray(dbg)) setDebugEvents(dbg)

    if (per) {
      if (!personaInitialized.current) {
        setEditingPersonaState(per)
        personaInitialized.current = true
      } else if (!personaDirty) {
        setEditingPersonaState(per)
      }
    }

    if (heartbeatOk && !fetchOkRef.current) {
      fetchOkRef.current = true
      toast.success('A API do Atlas voltou a responder')
    }
    if (!heartbeatOk && fetchOkRef.current) {
      fetchOkRef.current = false
      toast.error(
        'A API do Atlas está indisponível. Confira o processo do Atlas e a porta WEB_UI_PORT.',
        { duration: 8000 },
      )
    }
  }, [personaDirty])

  useEffect(() => {
    let alive = true
    const boot = window.setTimeout(() => {
      if (alive) void fetchData()
    }, 0)
    const id = window.setInterval(() => {
      if (alive) void fetchData()
    }, POLL_MS)
    return () => {
      alive = false
      window.clearTimeout(boot)
      window.clearInterval(id)
    }
  }, [fetchData])

  const setEditingPersona = useCallback((next: PersonaPayload) => {
    setEditingPersonaState(next)
    setPersonaDirty(true)
  }, [])

  const savePersona = useCallback(async () => {
    await fetchJson('/api/persona', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(editingPersona),
    })
    toast.success('Personalidade salva')
    setPersonaDirty(false)
    void fetchData()
  }, [editingPersona, fetchData])

  const resolveUnauthorized = useCallback(
    async (
      jid: string,
      action: 'allow' | 'discard',
      listType: 'direct' | 'group',
    ) => {
      await fetchJson('/api/unauthorized/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jid, action, listType }),
      })
      toast.success(action === 'allow' ? 'Autorizado' : 'Dispensado')
      void fetchData()
    },
    [fetchData],
  )

  const deleteChat = useCallback(async (jid: string): Promise<boolean> => {
    const unreachable =
      'O Atlas está indisponível. Execute bun run start na pasta do projeto e confira a porta do painel.'
    try {
      const res = await fetch(`/api/chats?jid=${encodeURIComponent(jid)}`, {
        method: 'DELETE',
      })
      let payload: { success?: boolean; removed?: boolean; error?: string } = {}
      try {
        payload = (await res.json()) as typeof payload
      } catch {
        /* non-JSON body (e.g. Vite proxy error page HTML) */
      }
      if (!res.ok) {
        if (payload.error) {
          toast.error(`Falha ao apagar o histórico: ${payload.error}`)
          return false
        }
        if ([502, 503, 504].includes(res.status)) {
          toast.error(`Falha ao apagar o histórico: ${unreachable}`)
          return false
        }
        if (res.status === 500) {
          toast.error(`Falha ao apagar o histórico: ${unreachable}`)
          return false
        }
        if (res.status === 404) {
          toast.error(
            'A rota para apagar o histórico retornou HTTP 404. Reinicie o Atlas atualizado para disponibilizar `DELETE /api/chats`.',
          )
          return false
        }
        toast.error(`Falha ao apagar o histórico: HTTP ${res.status}`)
        return false
      }
      if (!payload.success) {
        toast.error(`Falha ao apagar o histórico: ${payload.error ?? 'Erro desconhecido'}`)
        return false
      }
      toast.success(
        payload.removed === false ? 'O arquivo local da conversa já estava ausente.' : 'Histórico apagado',
      )
      void fetchData()
      return true
    } catch (e) {
      console.error('[Talky UI] delete chat', e)
      const msg = e instanceof Error ? e.message : String(e)
      const looksNetwork =
        msg.includes('Failed to fetch') ||
        msg.includes('Load failed') ||
        msg.includes('NetworkError') ||
        msg.includes('ECONNREFUSED')
      toast.error(
        looksNetwork
          ? `Falha ao apagar o histórico: ${unreachable}`
          : `Falha ao apagar o histórico: ${msg}`,
      )
      return false
    }
  }, [fetchData])

  const sessionAction = useCallback(
    async (action: 'relink' | 'repair' | 'full-relink') => {
      const unreachable =
        'O Atlas está indisponível. Execute bun run start na pasta do projeto e confira a porta do painel.'
      const label =
        action === 'repair' ? 'Reparar' : action === 'full-relink' ? 'Restauração de fábrica' : 'Vincular de novo'
      try {
        if (action === 'full-relink') {
          // Clear stale UI state immediately while backend restarts from a clean slate.
          setChats({})
          setUnauthorized([])
          setDebugEvents([])
          setGroups([])
          setConfig(null)
          setConfigDraft(null)
          configDirtyRef.current = false
          setConfigDirty(false)
          setEditingPersonaState({
            soul: '',
            communicationRules: '',
            recentMemory: '',
          })
          setPersonaDirty(false)
        }
        const path =
          action === 'repair'
            ? '/api/session/repair'
            : action === 'full-relink'
              ? '/api/session/full-reset'
              : '/api/session/relink'
        const bodyJson =
          action === 'full-relink'
            ? JSON.stringify({ fullReset: true })
            : '{}'
        const res = await fetch(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyJson,
        })
        let payload: { success?: boolean; error?: string } = {}
        try {
          payload = (await res.json()) as typeof payload
        } catch {
          /* non-JSON response */
        }
        if (!res.ok) {
          if (payload.error) {
            toast.error(`${label} failed: ${payload.error}`)
          } else if ([502, 503, 504].includes(res.status)) {
            toast.error(unreachable)
          } else if (res.status === 404) {
            toast.error(
              `${label} rota não encontrada (404). Reinicie o Atlas com o código atualizado.`,
            )
          } else {
            toast.error(`${label} falhou: HTTP ${res.status}`)
          }
          return
        }
        toast.message(
          action === 'full-relink'
            ? 'Restauração concluída. Escaneie o novo código QR em Ações ou no terminal.'
            : `Sessão ${action} initiated`,
        )
        void fetchData()
        if (action === 'relink' || action === 'full-relink') {
          const started = Date.now()
          const fast = window.setInterval(() => {
            void fetchData()
            if (Date.now() - started >= RELINK_FAST_POLL_DURATION_MS) {
              window.clearInterval(fast)
            }
          }, RELINK_FAST_POLL_MS)
        }
      } catch (e) {
        console.error('[Talky UI] session action', e)
        const msg = e instanceof Error ? e.message : String(e)
        const looksNetwork =
          msg.includes('Failed to fetch') ||
          msg.includes('Load failed') ||
          msg.includes('NetworkError') ||
          msg.includes('ECONNREFUSED')
        toast.error(looksNetwork ? unreachable : msg)
      }
    },
    [fetchData],
  )

  const patchConfigDraft = useCallback(
    (patch: Partial<TalkyConfig> | ((prev: TalkyConfig) => TalkyConfig)) => {
      setConfigDraft((d) => {
        const base =
          d ?? (config ? structuredClone(config) : ({} as TalkyConfig))
        const next =
          typeof patch === 'function' ? patch(base) : { ...base, ...patch }
        return next
      })
      configDirtyRef.current = true
      setConfigDirty(true)
    },
    [config],
  )

  const resetConfigDraft = useCallback(() => {
    if (!config) return
    setConfigDraft(structuredClone(config))
    configDirtyRef.current = false
    setConfigDirty(false)
  }, [config])

  const saveConfigDraft = useCallback(async () => {
    if (!configDraft) {
      toast.error('Configuração ainda não carregada')
      return false
    }
    try {
      const body = applyPermissionsSliceToConfig(
        configDraft,
        readPermissionsSlice(configDraft),
      )
      await fetchJson<{ success: boolean }>('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      toast.success('Configuração salva')
      configDirtyRef.current = false
      setConfigDirty(false)
      void fetchData()
      return true
    } catch (e) {
      console.error('[Talky UI] save config', e)
      toast.error('Falha ao salvar a configuração')
      return false
    }
  }, [configDraft, fetchData])

  const value = useMemo(
    (): TalkyConsoleState => ({
      status,
      config,
      configDraft,
      configDirty,
      unauthorized,
      groups,
      chats,
      editingPersona,
      personaDirty,
      debugEvents,
      refresh: fetchData,
      setEditingPersona,
      savePersona,
      patchConfigDraft,
      saveConfigDraft,
      resetConfigDraft,
      resolveUnauthorized,
      sessionAction,
      deleteChat,
    }),
    [
      status,
      config,
      configDraft,
      configDirty,
      unauthorized,
      groups,
      chats,
      editingPersona,
      personaDirty,
      debugEvents,
      fetchData,
      setEditingPersona,
      savePersona,
      patchConfigDraft,
      saveConfigDraft,
      resetConfigDraft,
      resolveUnauthorized,
      sessionAction,
      deleteChat,
    ],
  )

  return (
    <TalkyConsoleContext.Provider value={value}>
      {children}
    </TalkyConsoleContext.Provider>
  )
}

export function useTalkyConsole(): TalkyConsoleState {
  const ctx = useContext(TalkyConsoleContext)
  if (!ctx) {
    throw new Error('useTalkyConsole must be used within TalkyConsoleProvider')
  }
  return ctx
}
