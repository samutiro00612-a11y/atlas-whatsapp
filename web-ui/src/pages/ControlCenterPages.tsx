import { SearchDiagnosticsPanel } from "./SearchDiagnosticsPanel"
import { StickerLibraryPanel } from "./StickerLibraryPanel"
import { StickersPanel } from "./StickersPanel"
import { MultimediaPanel } from "./MultimediaPanel"
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, RefreshCw, UsersRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTalkyConsole } from '@/context/TalkyConsoleContext'
import { requestJson } from '@/lib/request-json'
import { asStringArray } from '@/types/api'

const features = {
  ai: 'Atlas AI', images: 'Atlas Image Studio', search: 'Atlas Search',
  stickers: 'Figurinhas', summaries: 'Resumos', context: 'Contexto e memória da conversa',
  history: 'Salvar histórico', commands: 'Comandos com !',
  naturalIntents: 'Reconhecer intenções automaticamente', naturalTools: 'Acionar ferramentas em pedidos naturais',
  naturalContext: 'Manter contexto de pedidos recentes', naturalFormat: 'Adaptar conteúdo ao WhatsApp',
  naturalProgress: 'Mostrar progresso', naturalSources: 'Exibir lista de fontes em pesquisas gerais',
  naturalDiagnostics: 'Registrar diagnóstico de intenções', naturalSemantic: 'Classificar pedidos ambíguos com mídia por IA',
  vision: 'Atlas Vision e OCR', voice: 'Atlas Voice', documents: 'Atlas Documents', mediaCloud: 'Permitir envio de mídia a provedores gratuitos',
} as const
type Feature = keyof typeof features
type Policy = Partial<Record<Feature, boolean>> & {
  stickerLearning?: boolean; stickerFrequency?: "off" | "rare" | "natural" | "frequent"; brainWindow?: number; naturalLength?: 'short' | 'normal' | 'long'; replyMode?: 'commands' | 'mention' | 'automatic'; instructions?: string; dailyLimit?: number; mutedUntil?: number
}
type Entry = { jid: string; name: string; isGroup: boolean; participants?: number; authorized: boolean; muted: boolean; allowed: boolean; active: boolean; lastActivity?: number; photo?: string; features: Policy }
type Directory = { rows: Entry[]; syncedAt: number; warning?: string }
type Details = { permission: { allowed: boolean; reason: string }; effective: Policy; authorizationEntries: string[]; directEnabled: boolean; photo?: string; decisions: { at: number; reason: string }[] }
const panel = 'rounded-xl border bg-card p-4 sm:p-5'
const field = 'w-full rounded-md border bg-background px-3 py-2 text-sm disabled:opacity-50'
const date = (value?: number) => value ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(value) : 'Sem registro'
const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const message = (error: unknown) => error instanceof Error ? error.message : 'Falha ao comunicar com o Atlas.'

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="flex flex-wrap items-center justify-between gap-3">
    <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>{children}
  </header>
}

function useDirectory() {
  const [data, setData] = useState<Directory>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const load = useCallback(async (refresh = false) => {
    setLoading(true)
    setError('')
    try { setData(await requestJson<Directory>('/api/directory' + (refresh ? '?refresh=1' : ''))) }
    catch (failure) { setError(message(failure)) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])
  return { data, error, loading, load }
}

export function DirectoryPage() {
  const { data, error, loading, load } = useDirectory()
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState<'group' | 'contact'>('group')
  const rows = (data?.rows ?? []).filter(row => row.isGroup === (kind === 'group') && normalize(row.name).includes(normalize(search.trim())))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
  return <>
    <Heading title="Grupos e contatos"><Button variant="outline" disabled={loading} onClick={() => void load(true)}>
      <RefreshCw className={loading ? 'animate-spin' : ''} /> {loading ? 'Consultando WhatsApp…' : 'Sincronizar grupos'}
    </Button></Heading>
    {(error || data?.warning) && <p role="status" className="text-sm text-amber-300">{error || data?.warning}</p>}
    <div className="flex flex-wrap gap-2">
      <Button variant={kind === 'group' ? 'default' : 'outline'} onClick={() => setKind('group')}>Grupos</Button>
      <Button variant={kind === 'contact' ? 'default' : 'outline'} onClick={() => setKind('contact')}>Contatos</Button>
      <Input className="max-w-sm flex-1" aria-label="Pesquisar por nome" placeholder="Pesquisar por nome" value={search} onChange={event => setSearch(event.target.value)} />
    </div>
    <p className="text-sm text-muted-foreground">Última sincronização · {date(data?.syncedAt)}</p>
    <div className="grid gap-3 lg:grid-cols-2">
      {rows.map(row => <Link className={panel + ' block hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-primary'} key={row.jid} to={'/directory/' + encodeURIComponent(row.jid)}>
        <div className="flex items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2">{row.photo && <img src={row.photo} alt="" referrerPolicy="no-referrer" className="size-8 rounded-full object-cover" />}<h2 className="break-words font-semibold">{row.name}</h2></div><ArrowRight className="size-4 shrink-0 text-muted-foreground" /></div>
        <p className="mt-2 text-sm text-muted-foreground">{row.authorized ? 'Autorizado' : 'Sem autorização'}{row.muted ? ' · Silenciado' : ''} · {row.active ? 'Atlas disponível' : 'Atlas inativo'}{row.participants === undefined ? '' : ' · ' + row.participants + ' participantes'}</p>
        <p className="mt-1 text-xs text-muted-foreground">Última atividade · {date(row.lastActivity)}</p>
        <p className="mt-2 text-xs text-muted-foreground">{(['ai','images','search','stickers','summaries'] as const).filter(key => row.features[key] !== false).map(key => features[key]).join(' · ') || 'Ferramentas desativadas'}</p>
      </Link>)}
    </div>
    {!loading && data && rows.length === 0 && <p className="text-muted-foreground">Nenhum resultado para esta pesquisa.</p>}
    <Link className="w-fit text-sm underline" to="/allowlists">Gerenciar permissões gerais e adicionar um contato</Link>
  </>
}

function PolicyEditor({ policy, effective, onChange, global = false }: {
  policy: Policy; effective: Policy; onChange: (policy: Policy) => void; global?: boolean
}) {
  function change<K extends keyof Policy>(key: K, value: Policy[K]) {
    const next = { ...policy, [key]: value }
    if (value === undefined) delete next[key]
    onChange(next)
  }
  return <>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {(Object.entries(features) as [Feature, string][]).map(([key, label]) => <label className="space-y-1 text-sm" key={key}>
        <span>{label}</span>
        <select className={field} value={policy[key] === undefined ? '' : String(policy[key])}
          onChange={event => change(key, event.target.value === '' ? undefined : event.target.value === 'true')}>
          <option value="">{global ? 'Padrão do Atlas' : 'Herdado'} · {(effective[key] ?? !['vision', 'voice', 'documents', 'mediaCloud', 'naturalSemantic'].includes(key)) ? 'Ativado' : 'Desativado'}</option>
          <option value="true">Ativado</option><option value="false">Desativado</option>
        </select>
      </label>)}
      <label className="space-y-1 text-sm"><span>Tamanho das respostas de IA</span>
        <select className={field} value={policy.naturalLength ?? ''} onChange={event => change('naturalLength', (event.target.value || undefined) as Policy['naturalLength'])}>
          <option value="">{global ? 'Padrão do Atlas' : 'Herdado'} · {effective.naturalLength === 'short' ? 'Curto' : effective.naturalLength === 'long' ? 'Detalhado' : 'Normal'}</option>
          <option value="short">Curto</option><option value="normal">Normal</option><option value="long">Detalhado</option>
        </select>
      </label>
      <label className="space-y-1 text-sm"><span>Modo de resposta</span>
        <select className={field} value={policy.replyMode ?? ''} onChange={event => change('replyMode', (event.target.value || undefined) as Policy['replyMode'])}>
          <option value="">{global ? 'Padrão do Atlas' : 'Herdado'} · {effective.replyMode === 'mention' ? 'Menção' : effective.replyMode === 'commands' ? 'Comandos' : effective.replyMode === 'automatic' ? 'Automático' : 'Comportamento original'}</option>
          <option value="commands">Somente por comando</option><option value="mention">Somente por menção</option><option value="automatic">Respostas automáticas</option>
        </select>
      </label>
      <label className="space-y-1 text-sm"><span>Figurinhas espontâneas</span><select className={field} value={policy.stickerFrequency ?? ''}
        onChange={event=>change('stickerFrequency',(event.target.value || undefined) as Policy['stickerFrequency'])}>
        <option value="">Herdado · {effective.stickerFrequency ?? 'Desativado'}</option>
        <option value="off">Desativado</option><option value="natural">Natural</option><option value="rare">Raramente</option><option value="frequent">Frequente</option>
      </select></label>
      {!global && <label className="space-y-1 text-sm"><span>Guardar figurinhas recebidas para revisão</span>
        <select className={field} value={policy.stickerLearning === undefined ? '' : String(policy.stickerLearning)}
          onChange={event=>change('stickerLearning',event.target.value === '' ? undefined : event.target.value === 'true')}>
          <option value="">Herdado · {effective.stickerLearning ? 'Ativo' : 'Desativado'}</option>
          <option value="true">Ativar nesta conversa</option><option value="false">Desativar</option>
        </select></label>}
      <label className="space-y-1 text-sm"><span>Mensagens de contexto (0 a 30)</span>
        <input className={field} type="number" min={0} max={30} step={1}
          placeholder={String(effective.brainWindow ?? 30)} value={policy.brainWindow ?? ''}
          onChange={event => { const next=event.target.valueAsNumber; if (event.target.value === '') change('brainWindow',undefined); else if (Number.isInteger(next) && next >= 0 && next <= 30) change('brainWindow',next) }} />
      </label>
      <label className="space-y-1 text-sm"><span>Limite diário de solicitações</span>
        <input className={field} type="number" min={0} max={10000} placeholder={effective.dailyLimit === undefined ? 'Sem limite específico' : String(effective.dailyLimit)}
          value={policy.dailyLimit ?? ''} onChange={event => change('dailyLimit', event.target.value === '' ? undefined : Number(event.target.value))} />
      </label>
    </div>

  </>
}

export function ConversationPage() {
  const { jid = '' } = useParams()
  const { data } = useDirectory()
  const { configDraft, patchConfigDraft, saveConfigDraft, configDirty } = useTalkyConsole()
  const [details, setDetails] = useState<Details>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const refresh = useCallback(async () => {
    try { setDetails(await requestJson<Details>('/api/directory/details?jid=' + encodeURIComponent(jid))); setError('') }
    catch (failure) { setError(message(failure)) }
  }, [jid])
  useEffect(() => { setDetails(undefined); setNotice(''); void refresh() }, [refresh])
  const row = data?.rows.find(entry => entry.jid === jid)
  const group = jid.endsWith('@g.us')
  const allowField = group ? 'allowedGroupJids' : 'autoReplyDirectJids'
  const policies = (configDraft?.conversationPolicies ?? {}) as Record<string, Policy>
  const policy = policies[jid] ?? {}
  const aliases = [jid, ...(details?.authorizationEntries ?? [])]
  const allowed = asStringArray(configDraft?.[allowField]).some(value => aliases.includes(value))
  const muted = group ? asStringArray(configDraft?.mutedGroupJids).includes(jid) : (policy.mutedUntil ?? 0) > Date.now()
  function list(field: string, enabled: boolean) {
    patchConfigDraft(previous => ({ ...previous, [field]: [...asStringArray(previous[field]).filter(value => field === allowField ? !aliases.includes(value) : value !== jid), ...(enabled ? [jid] : [])] }))
    setNotice('')
  }
  function update(value: Policy) {
    patchConfigDraft(previous => ({ ...previous, conversationPolicies: { ...(previous.conversationPolicies as Record<string, Policy>), [jid]: value } }))
    setNotice('')
  }
  async function save() {
    setSaving(true)
    setNotice('')
    try {
      if (!await saveConfigDraft()) throw new Error('Não foi possível salvar as alterações.')
      setNotice('Alterações salvas.')
      await refresh()
    } catch (failure) { setError(message(failure)) }
    finally { setSaving(false) }
  }
  return <>
    <Link className="flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground" to="/directory"><ArrowLeft className="size-4" /> Grupos e contatos</Link>
    <Heading title={row?.name ?? (group ? 'Grupo do WhatsApp' : 'Contato do WhatsApp')} />
    <div className="flex items-center gap-3 text-sm text-muted-foreground">
      {details?.photo ? <img className="size-12 rounded-full object-cover" alt="Foto do grupo" referrerPolicy="no-referrer" src={details.photo} /> : <UsersRound className="size-6" />}
      <span>{group ? 'Grupo' : 'Contato'}{row?.participants === undefined ? '' : ' · ' + row.participants + ' participantes'} · {details?.permission.allowed ? 'Autorizado' : 'Consulte as permissões'}</span>
    </div>
    {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
    {configDraft && <form className={panel + ' space-y-5'} onSubmit={event => { event.preventDefault(); void save() }}>
      <div className="flex flex-wrap items-center gap-5">
        <label className="flex items-center gap-2"><input type="checkbox" checked={allowed} onChange={event => list(allowField, event.target.checked)} /> Autorizar Atlas</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={muted} onChange={event => group ? list('mutedGroupJids', event.target.checked) : update({ ...policy, mutedUntil: event.target.checked ? Date.now() + 3600000 : undefined })} /> {group ? 'Silenciar grupo' : 'Silenciar por uma hora'}</label>
      </div>
      {!group && details?.directEnabled === false && <p className="text-sm text-muted-foreground">As respostas a contatos estão desativadas nas permissões gerais.</p>}
      <Link className="inline-block text-sm underline" to={'/persona?jid=' + encodeURIComponent(jid)}>Editar personalidade nesta conversa</Link>
      <PolicyEditor policy={policy} effective={(configDraft.conversationDefaults ?? {}) as Policy} onChange={update} />
      <div className="flex items-center gap-3"><Button type="submit" disabled={!configDirty || saving}>{saving ? 'Salvando…' : 'Salvar alterações'}</Button><span role="status" className="text-sm">{notice}</span></div>
    </form>}
    <section className={panel + ' space-y-3'}>
      <div className="flex items-center justify-between gap-3"><h2 className="font-semibold">Atividade e diagnóstico</h2><Button variant="outline" size="sm" onClick={() => void refresh()}>Atualizar</Button></div>
      {details?.decisions.length ? <ul className="divide-y">{details.decisions.map((entry, index) => <li key={index} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{entry.reason}</span><time className="text-muted-foreground">{date(entry.at)}</time></li>)}</ul> : <p className="text-sm text-muted-foreground">Nenhuma decisão registrada para esta conversa.</p>}
      <details className="text-sm text-muted-foreground"><summary>Detalhes técnicos</summary><code className="break-all">{jid}</code><p>{details?.permission.reason}</p></details>
    </section>
  </>
}

export function SectionPage({ title, links, searchable = false }: { title: string; links: [string, string][]; searchable?: boolean }) {
  const [query, setQuery] = useState('')
  return <><Heading title={title} />{searchable && <Input className="max-w-md" aria-label="Pesquisar configurações" placeholder="Pesquisar configurações" value={query} onChange={event => setQuery(event.target.value)} />}<div className="grid gap-3 sm:grid-cols-2">{links.filter(([, label]) => normalize(label).includes(normalize(query))).map(([path, label]) =>
    <Link className={panel + ' flex items-center justify-between gap-4 hover:border-primary/60'} key={path} to={path}>{label}<ArrowRight className="size-4" /></Link>
  )}</div></>
}

export function FeaturesPage() {
  const { configDraft, configDirty, patchConfigDraft, saveConfigDraft } = useTalkyConsole()
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [query, setQuery] = useState('')
  const links: [string, string][] = [['/providers', 'Provedores do Atlas AI'], ['/images', 'Imajinarium e histórico de imagens'], ['/memory', 'Memória'], ['/reminders', 'Lembretes e tarefas'], ['/actions', 'Testes e ferramentas'], ['/guardian', 'Status dos serviços'], ['/allowlists', 'Permissões gerais']]
  const [services, setServices] = useState<Array<{ id: string; enabled: boolean; limits: string }>>([])
  const [healthError, setHealthError] = useState('')
  const [loadingHealth, setLoadingHealth] = useState(false)
  const readHealth = useCallback(async () => {
    setLoadingHealth(true)
    try {
      const result = await requestJson<{ servicePolicies: typeof services }>('/api/guardian')
      setServices(result.servicePolicies ?? [])
      setHealthError('')
    } catch (failure) { setHealthError(message(failure)) }
    finally { setLoadingHealth(false) }
  }, [])
  useEffect(() => { void readHealth() }, [readHealth])
  const defaults = (configDraft?.conversationDefaults ?? {}) as Policy
  return <>
    <SectionPage title="Funcionalidades" links={links.filter(([,label]) => normalize(label).includes(normalize(query)))} />
    <Input aria-label="Pesquisar ferramentas" placeholder="Pesquisar ferramentas" value={query} onChange={event => setQuery(event.target.value)} />
    <MultimediaPanel />
    <SearchDiagnosticsPanel />
    <StickersPanel />
    <StickerLibraryPanel />
    <section className={panel + ' space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Serviços de pesquisa e imagem</h2><Button variant="outline" size="sm" disabled={loadingHealth} onClick={() => void readHealth()}>{loadingHealth ? 'Consultando…' : 'Atualizar status'}</Button></div>
      {healthError && <p role="alert" className="text-sm text-red-400">{healthError}</p>}
      <ul className="divide-y">{services.map(service => <li className="py-2 text-sm" key={service.id}><strong>{service.id}</strong> · {service.enabled ? 'Configurado' : 'Desativado ou sem credencial'}<p className="text-xs text-muted-foreground">{service.limits}</p></li>)}</ul>
    </section>
    {configDraft && <form className={panel + ' space-y-4'} onSubmit={async event => {
      event.preventDefault()
      setSaving(true)
      try { setNotice(await saveConfigDraft() ? 'Padrões salvos.' : 'Não foi possível salvar.') }
      catch (failure) { setNotice(message(failure)) }
      finally { setSaving(false) }
    }}>
      <h2 className="font-semibold">Padrões para grupos e contatos</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {([['groupImageLimitPerParticipant','Imagens por participante (por dia)'], ['groupImageLimitPerGroup','Imagens por grupo (por dia)']] as const).map(([key, label]) =>
          <label className="space-y-1 text-sm" key={key}><span>{label}</span><input className={field} type="number" min={0} max={100}
            value={String(configDraft[key] ?? (key === 'groupImageLimitPerParticipant' ? 2 : 10))}
            onChange={event => { if (event.target.value !== '') patchConfigDraft({ [key]: Number(event.target.value) }) }} /></label>)}
      </div>
      <p className="text-sm text-muted-foreground">Cada conversa mantém sua própria autorização. Os ajustes individuais têm prioridade sobre estes padrões.</p>
      <PolicyEditor global policy={defaults} effective={{}} onChange={value => { setNotice(''); patchConfigDraft(previous => ({ ...previous, conversationDefaults: value })) }} />
      <div className="flex items-center gap-3"><Button type="submit" disabled={!configDirty || saving}>{saving ? 'Salvando…' : 'Salvar padrões'}</Button><span role="status" className="text-sm">{notice}</span></div>
    </form>}
  </>
}
