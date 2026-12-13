import { QRCode } from "@/pages/ActionsPage"
import { PairingInstructions } from "@/components/PairingInstructions"
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { requestJson } from '@/lib/request-json'
import { useTalkyConsole } from '@/context/TalkyConsoleContext'

type ServiceState = {
  imajinariumConfigured: boolean
  groqChatEnabled: boolean
  usage: Record<string, { attempts: number; failures: number; lastError?: string; lastSuccess?: string }>
}
type Model = { id: string; displayName: string }
type ImageEntry = { id: string; prompt: string; status: string; created_at: string; images?: { url: string }[] }

function api<T>(path: string, body?: object): Promise<T> {
  return requestJson<T>('/api/' + path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined)
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Falha na solicitação.'
}

function dateLabel(value: string) {
  return new Date(value).toLocaleString('pt-BR')
}

function previewUrl(value?: string) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch {
    return undefined
  }
}

const imageStatuses: Record<string, string> = {
  succeeded: 'Concluída', queued: 'Na fila', pending: 'Pendente', running: 'Em andamento',
  processing: 'Em andamento', failed: 'Falhou', cancelled: 'Cancelada', canceled: 'Cancelada',
}

export function DashboardPage({ view = "overview" }: { view?: "overview" | "images" | "settings" } = {}) {
  const { status, config, refresh } = useTalkyConsole()
  const [services, setServices] = useState<ServiceState>()
  const [models, setModels] = useState<Model[]>([])
  const [model, setModel] = useState('')
  const [savedModel, setSavedModel] = useState('')
  const [images, setImages] = useState<ImageEntry[]>()
  const [key, setKey] = useState('')
  const [serviceError, setServiceError] = useState('')
  const [modelMessage, setModelMessage] = useState('')
  const [imageMessage, setImageMessage] = useState('')
  const [keyMessage, setKeyMessage] = useState('')
  const [savingModel, setSavingModel] = useState(false)
  const [emergencyFeedback, setEmergencyFeedback] = useState('')
  const [emergencyBusy, setEmergencyBusy] = useState(false)
  const [savingKey, setSavingKey] = useState(false)
  const [loadingModels, setLoadingModels] = useState(false)
  const [loadingImages, setLoadingImages] = useState(false)

  const refreshServices = useCallback(async () => {
    try {
      setServices(await api<ServiceState>('services'))
      setServiceError('')
    } catch (error) {
      setServiceError(errorText(error))
    }
  }, [])

  const refreshModels = useCallback(async () => {
    setLoadingModels(true)
    try {
      const result = await api<{ models: Model[]; currentModel: string }>('models')
      setModels(result.models)
      setSavedModel(result.currentModel)
      setModel(result.models.some(({ id }) => id === result.currentModel) ? result.currentModel : result.models[0]?.id ?? '')
      setModelMessage(result.models.length ? '' : 'A chave não tem modelos elegíveis disponíveis.')
    } catch (error) {
      setModelMessage(errorText(error))
    } finally {
      setLoadingModels(false)
    }
  }, [])

  const refreshImages = useCallback(async () => {
    setLoadingImages(true)
    try {
      const result = await api<{ data: ImageEntry[] }>('images')
      setImages(result.data)
      setImageMessage('')
    } catch (error) {
      setImages(undefined)
      setImageMessage(errorText(error))
    } finally {
      setLoadingImages(false)
      void refreshServices()
    }
  }, [refreshServices])

  useEffect(() => {
    void refreshServices()
    void refreshModels()
    const timer = window.setInterval(refreshServices, 10_000)
    return () => window.clearInterval(timer)
  }, [refreshModels, refreshServices])

  const hasImageKey = services?.imajinariumConfigured === true
  useEffect(() => {
    if (hasImageKey) void refreshImages()
  }, [hasImageKey, refreshImages])

  async function toggleEmergency() {
    setEmergencyBusy(true)
    try {
      const result = await api<{paused: boolean}>("emergency", { paused: !config?.emergencyPause })
      setEmergencyFeedback(result.paused ? "Respostas pausadas. O WhatsApp continua conectado." : "Respostas reativadas.")
      await refresh()
    } catch (error) {
      setEmergencyFeedback(errorText(error))
    } finally {
      setEmergencyBusy(false)
    }
  }

  async function saveModel(event: FormEvent) {
    event.preventDefault()
    setSavingModel(true)
    try {
      await api('config', { model })
      setSavedModel(model)
      void refresh()
      setModelMessage('Modelo salvo.')
    } catch (error) {
      setModelMessage(errorText(error))
    } finally {
      setSavingModel(false)
    }
  }

  async function saveKey(event: FormEvent) {
    event.preventDefault()
    setSavingKey(true)
    try {
      await api('imajinarium/key', { key })
      setKey('')
      setKeyMessage('Chave salva.')
      if (hasImageKey) await refreshImages()
      else await refreshServices()
    } catch (error) {
      setKeyMessage(errorText(error))
    } finally {
      setSavingKey(false)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {status?.whatsappQr && <section className="rounded-xl border border-primary/40 bg-card p-5" aria-label="Vincular o WhatsApp">
        <PairingInstructions account={status.whatsappPairingAccount}>
          <div className="w-fit rounded-md bg-white p-3"><QRCode value={status.whatsappQr} size={200}/></div>
        </PairingInstructions>
      </section>}
      <header className="flex flex-wrap items-end justify-between gap-3 border-b pb-5">
        <div>
          <p className="text-sm text-muted-foreground">Assistente pessoal</p>
          <h1 className="text-3xl font-semibold tracking-tight">{view === "images" ? "Geração de imagens" : view === "settings" ? "Configurações" : String(config?.botName || "Atlas")}</h1>
        </div>
        <nav className="flex flex-wrap gap-4 text-sm">
          <Link className="underline-offset-4 hover:underline" to="/allowlists">Grupos e contatos</Link>
          <Link className="underline-offset-4 hover:underline" to="/persona">Personalidade</Link>
          <Link className="underline-offset-4 hover:underline" to="/chats">Histórico de conversas</Link>
        </nav>
      </header>

      {view !== "images" && <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!config || emergencyBusy} variant={config?.emergencyPause ? "outline" : "destructive"} onClick={toggleEmergency}>
          {config?.emergencyPause ? "Reativar respostas" : "Pausar todas as respostas"}
        </Button>
        <span role="status" className="text-sm text-muted-foreground">{emergencyFeedback}</span>
      </div>}

      {view === "overview" && <section className="grid gap-4 md:grid-cols-3" aria-label="Status dos serviços">
        <Card><CardHeader>
          <CardDescription>WhatsApp</CardDescription>
          <CardTitle>{status ? (status.whatsappConnected ? 'Conectado' : 'Desconectado') : serviceError ? 'Indisponível' : 'Consultando…'}</CardTitle>
        </CardHeader></Card>
        <Card><CardHeader>
          <CardDescription>Imajinarium</CardDescription>
          <CardTitle>{serviceError || imageMessage ? 'Indisponível' : images ? 'Conectada' : services ? (services.imajinariumConfigured ? 'Chave configurada' : 'Chave pendente') : 'Consultando…'}</CardTitle>
        </CardHeader></Card>
        <Card><CardHeader>
          <CardDescription>Conversa de contingência</CardDescription>
          <CardTitle>{serviceError ? 'Indisponível' : services ? (services.groqChatEnabled ? 'Groq configurada' : 'Groq desativada') : 'Consultando…'}</CardTitle>
        </CardHeader></Card>
      </section>}

      <div className="grid gap-4 lg:grid-cols-2">
        {view !== "images" && <Card>
          <CardHeader>
            <CardTitle>Modelo Gemini</CardTitle>
            <CardDescription>Modelo configurado · {savedModel || String(config?.model || '—')}</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-3" onSubmit={saveModel}>
              <label htmlFor="atlas-model" className="text-sm">Modelos com opção gratuita</label>
              <select id="atlas-model" className="block w-full rounded-md border bg-background p-2 text-sm" value={model} onChange={(event) => setModel(event.target.value)} disabled={loadingModels || savingModel || !models.length}>
                {!models.length && <option value="">Nenhum modelo carregado</option>}
                {models.map(({ id, displayName }) => <option key={id} value={id}>{displayName} · {id}</option>)}
              </select>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={!model || model === savedModel || savingModel || loadingModels}>Salvar modelo</Button>
                <Button type="button" variant="outline" onClick={refreshModels} disabled={loadingModels || savingModel}>{loadingModels ? 'Consultando…' : 'Consultar Gemini'}</Button>
              </div>
              <p role="status" className="text-sm text-muted-foreground">{modelMessage}</p>
            </form>
          </CardContent>
        </Card>}

        {view === "images" && <Card>
          <CardHeader>
            <CardTitle>Credencial da Imajinarium</CardTitle>
            <CardDescription>A chave fica no arquivo .env do servidor local.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-3" onSubmit={saveKey}>
              <label htmlFor="atlas-image-key" className="text-sm">Nova chave</label>
              <Input id="atlas-image-key" type="password" autoComplete="new-password" spellCheck={false} maxLength={207} value={key} onChange={(event) => setKey(event.target.value)} />
              <Button type="submit" disabled={!key.trim() || savingKey}>{savingKey ? 'Salvando…' : 'Salvar chave'}</Button>
              <p role="status" className="text-sm text-muted-foreground">{keyMessage}</p>
            </form>
          </CardContent>
        </Card>}
      </div>

      {view === "overview" && <Card>
        <CardHeader>
          <CardTitle>Requisições e erros</CardTitle>
          <CardDescription>Contagem local desde a inicialização. O limite do provedor pode ser diferente.</CardDescription>
        </CardHeader>
        <CardContent>
          {serviceError && <p role="status" className="mb-2 text-sm text-destructive">{serviceError}</p>}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-muted-foreground"><tr><th>Serviço</th><th>Requisições</th><th>Falhas</th><th>Última falha</th><th>Último sucesso</th></tr></thead>
              <tbody>
                {['Gemini', 'Groq', 'Imajinarium'].map((provider) => {
                  const usage = services?.usage[provider]
                  return <tr key={provider} className="border-t"><th scope="row" className="py-2 font-medium">{provider}</th><td>{usage?.attempts ?? 0}</td><td>{usage?.failures ?? 0}</td><td>{usage?.lastError ?? '—'}</td><td>{usage?.lastSuccess ? dateLabel(usage.lastSuccess) : '—'}</td></tr>
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>}

      {view === "images" && <Card>
        <CardHeader>
          <CardTitle>Histórico de imagens</CardTitle>
          <CardDescription>Até 20 imagens recentes geradas pela API.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button variant="outline" disabled={loadingImages || !services?.imajinariumConfigured} onClick={refreshImages}>{loadingImages ? 'Consultando…' : 'Consultar Imajinarium'}</Button>
          {imageMessage && <p role="status" className="text-sm text-destructive">{imageMessage}</p>}
          {images?.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma imagem encontrada.</p>}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {images?.map((image) => {
              const preview = previewUrl(image.images?.[0]?.url)
              return <article key={image.id} className="overflow-hidden rounded-md border">
                {preview && <a href={preview} target="_blank" rel="noreferrer"><img className="aspect-video w-full object-cover" src={preview} alt={image.prompt} loading="lazy" referrerPolicy="no-referrer" /></a>}
                <div className="space-y-1 p-3">
                  <p className="break-words text-sm">{image.prompt}</p>
                  <p className="text-xs text-muted-foreground">{imageStatuses[image.status] ?? image.status} · {dateLabel(image.created_at)}</p>
                </div>
              </article>
            })}
          </div>
        </CardContent>
      </Card>}
    </div>
  )
}
