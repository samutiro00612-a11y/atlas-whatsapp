import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { requestJson } from '@/lib/request-json'

type Provider = {
  id: string; model: string; enabled: boolean; freeAccount: boolean; rpm: number; rpd: number
  configured: boolean; eligible: boolean; docs: string; limits: string
  until?: number; latency?: number; remaining?: number
  usage?: { attempts: number; failures: number; lastError?: string }
}
type State = {
  order: string[]; recoverySeconds: number; strategy: string; active?: string; providers: Provider[]
  events: { provider: string; at: string; status: string }[]
}
const strategies = { manual: 'Ordem manual', quality: 'Qualidade', speed: 'Velocidade', availability: 'Disponibilidade' }
const url = '/api/ai/providers'
const post = (body: object) => requestJson<State>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

function ProviderForm({ provider, save }: { provider: Provider; save: (body: object) => Promise<boolean> }) {
  const [draft, setDraft] = useState(provider)
  const [models, setModels] = useState<string[]>([])
  const [key, setKey] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const needsAttestation = ['Gemini', 'Groq', 'Cerebras', 'Cloudflare'].includes(provider.id)
  async function discover() {
    setBusy(true)
    try {
      const data = await requestJson<{models: string[]}>('/api/ai/models?provider=' + encodeURIComponent(provider.id))
      setModels(data.models)
      setNotice(data.models.length ? 'Catálogo consultado.' : 'Nenhum modelo elegível encontrado.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Falha ao consultar.')
    } finally {
      setBusy(false)
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const { id, model, enabled, freeAccount, rpm, rpd } = draft
      if (await save({ id, model, enabled, freeAccount, rpm, rpd, ...(key ? { key: key.trim() } : {}) })) setKey('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{provider.id}</CardTitle>
        <CardDescription>
          {provider.until && provider.until > Date.now() ? 'Em espera até ' + new Date(provider.until).toLocaleTimeString('pt-BR') :
            provider.eligible ? 'Elegível para seleção' : provider.enabled ? 'Configuração pendente' : 'Desativado'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-3 text-sm">
          <label className="flex items-center gap-2"><Switch checked={draft.enabled} onCheckedChange={(enabled) => setDraft({ ...draft, enabled })} /> Ativar provedor</label>
          {needsAttestation && <label className="flex items-center gap-2"><Switch checked={draft.freeAccount} onCheckedChange={(freeAccount) => setDraft({ ...draft, freeAccount })} /> Confirmo que esta conta usa o plano gratuito sem cobrança</label>}
          {provider.id === 'Cloudflare' && <p>Configure também CLOUDFLARE_ACCOUNT_ID no arquivo .env.</p>}
          {provider.id !== 'Ollama' && provider.id !== 'Gemini' &&
            <label className="block">Nova chave
              <Input type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={provider.configured ? 'Chave configurada' : 'Chave pendente'} />
            </label>}
          {provider.id === 'Gemini' && <p>Chave existente configurada no arquivo .env.</p>}
          <label className="block">Modelo
            <select className="mt-1 block w-full rounded border bg-background p-2" value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })}>
              <option value="">Automático</option>
              {draft.model && !models.includes(draft.model) && <option>{draft.model}</option>}
              {models.map((model) => <option key={model}>{model}</option>)}
            </select>
          </label>
          {provider.id !== 'Gemini' && <div className="grid grid-cols-2 gap-2">
            <label>Limite por minuto<Input type="number" min={1} max={120} required value={draft.rpm || ''} onChange={(e) => setDraft({ ...draft, rpm: Number(e.target.value) })} /></label>
            <label>Limite em 24 horas<Input type="number" min={1} max={10000} required value={draft.rpd || ''} onChange={(e) => setDraft({ ...draft, rpd: Number(e.target.value) })} /></label>
          </div>}
          <p className="text-muted-foreground">{provider.limits}</p>
          <dl className="space-y-1 text-muted-foreground">
            <div>Requisições no processo · {provider.usage?.attempts ?? 0} ({provider.usage?.failures ?? 0} falhas)</div>
            <div>Cota restante informada · {provider.remaining ?? 'Informação indisponível'}</div>
            <div>Última latência · {provider.latency === undefined ? '—' : provider.latency + ' ms'}</div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>Salvar</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={discover}>Consultar conexão e modelos</Button>
            <a href={provider.docs} target="_blank" rel="noreferrer" className="self-center underline">{provider.id === 'Ollama' ? 'Instalar Ollama' : 'Obter chave'}</a>
          </div>
          {notice && <p role="status">{notice}</p>}
        </form>
      </CardContent>
    </Card>
  )
}

export function ProvidersPage() {
  const [state, setState] = useState<State>()
  const [strategy, setStrategy] = useState('manual')
  const [seconds, setSeconds] = useState(60)
  const [order, setOrder] = useState<string[]>([])
  const [message, setMessage] = useState('')
  useEffect(() => {
    let alive = true
    const refresh = () => requestJson<State>(url).then((result) => { if (alive) setState(result) })
      .catch((error: unknown) => { if (alive) setMessage(String(error)) })
    void requestJson<State>(url).then((result) => {
      if (!alive) return
      setState(result)
      setOrder(result.order)
      setSeconds(result.recoverySeconds)
      setStrategy(result.strategy)
    }).catch((error: unknown) => { if (alive) setMessage(String(error)) })
    const timer = window.setInterval(() => void refresh(), 10_000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [])
  async function save(body: object) {
    try {
      setState(await post(body))
      setMessage('Configuração salva.')
      return true
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Falha ao salvar.')
      return false
    }
  }
  function move(index: number, offset: number) {
    const next = [...order]
    const target = index + offset
    if (target < 0 || target >= next.length) return
    ;[next[index], next[target]] = [next[target], next[index]]
    setOrder(next)
  }
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5">
      <h1 className="text-2xl font-semibold">Inteligências artificiais</h1>
      <p className="text-sm text-muted-foreground">Somente gratuito · Último provedor utilizado: {state?.active ?? 'Ainda sem requisições'}</p>
      <p role="status" className="text-sm">{message}</p>
      {state && <>
        <Card>
          <CardHeader><CardTitle>Seleção e recuperação</CardTitle></CardHeader>
          <CardContent>
            <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); void save({ strategy, order, recoverySeconds: seconds }) }}>
              <label className="block">Estratégia
                <select className="ml-2 rounded border bg-background p-2" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
                  {Object.entries(strategies).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                </select>
              </label>
              <label className="block max-w-xs">Tempo de recuperação em segundos<Input type="number" min={5} max={3600} required value={seconds || ''} onChange={(e) => setSeconds(Number(e.target.value))} /></label>
              <ol className="space-y-1">{order.map((id, index) => <li key={id} className="flex items-center gap-2">
                <span className="min-w-28">{index + 1}. {id}</span>
                <Button type="button" variant="outline" size="sm" disabled={index === 0} aria-label={'Subir ' + id} onClick={() => move(index, -1)}>↑</Button>
                <Button type="button" variant="outline" size="sm" disabled={index === order.length - 1} aria-label={'Descer ' + id} onClick={() => move(index, 1)}>↓</Button>
              </li>)}</ol>
              <Button type="submit">Salvar seleção</Button>
            </form>
          </CardContent>
        </Card>
        <div className="grid gap-4 md:grid-cols-2">{state.providers.map((provider) => <ProviderForm key={provider.id} provider={provider} save={save} />)}</div>
        <Card><CardHeader><CardTitle>Falhas e trocas</CardTitle></CardHeader><CardContent>
          {state.events.length ? <ul className="space-y-2 text-sm">{state.events.map((event, i) => <li key={event.at + i}>{new Date(event.at).toLocaleString('pt-BR')} · {event.provider} · {event.status}</li>)}</ul> : <p className="text-sm text-muted-foreground">Nenhum evento nesta execução.</p>}
        </CardContent></Card>
      </>}
    </div>
  )
}
