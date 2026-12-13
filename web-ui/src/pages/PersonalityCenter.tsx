import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { requestJson } from '@/lib/request-json'

type Entry = { jid: string; name: string; isGroup: boolean; allowed: boolean; photo?: string }
type Profile = { id: string; createdAt: string; manual?: string; lines: { label: string; observation: string; guidance: string }[] }
type Brain = { provider?: string; model?: string; personalityVersion?: string; contextItems: number; estimatedTokens: number; truncated: boolean; quoteItems: number; memories: { grupo: number; proprietario: number }; intent: string; elapsedMs: number; fallback: boolean; repeated: boolean; failed: boolean }
type State = { brain?: Brain[]; diagnostics?: { at: number; reason: string }[]; manual?: string; legacyManual?: string; active?: Profile; draft?: Profile; versions: Profile[]; learning: boolean; receipts: { id: string; at: string; rating?: string }[] }
type Simulation = Partial<Brain> & { reply: string; receipt?: string; provider?: string; model?: string; personalityVersion?: string; instructionSources?: string; contextItems?: number }
type Inspection = { format: 'whatsapp'; participants: { name: string; count: number; bot: boolean; excluded: number }[]; count: number; skipped: number; limitReached: boolean; firstDate: string; lastDate: string } | { format: 'text' | 'json' }
const box = 'space-y-4 rounded-xl border bg-card p-4 sm:p-5'
const input = 'w-full rounded-md border bg-background px-3 py-2 text-sm'
const date = (iso: string) => new Date(iso).toLocaleString('pt-BR')
const ratings = [['like','Gostei'],['dislike','Não gostei'],['formal','Muito formal'],['robotic','Muito robótico'],['long','Muito longo'],['unfunny','Pouco engraçado'],['perfect','Resposta perfeita'],['forced','Humor forçado'],['context','Faltou contexto'],['repetitive','Repetitiva'],['emoji','Emojis demais'],['misread','Interpretou errado'],['natural','Resposta natural'],['contextualHumor','Humor contextual']] as const
function BrainMetrics({value}:{value:Partial<Brain>}) {
  return <p className="text-xs text-muted-foreground">{[
    value.provider && [value.provider,value.model].filter(Boolean).join(' / '),value.personalityVersion && 'Perfil '+value.personalityVersion,
    value.intent,value.contextItems !== undefined && value.contextItems+' mensagens',value.quoteItems !== undefined && value.quoteItems+' citações',
    value.estimatedTokens !== undefined && '~'+value.estimatedTokens+' tokens',
    value.memories && 'Memória '+value.memories.grupo+' do grupo / '+value.memories.proprietario+' do proprietário',
    value.elapsedMs !== undefined && value.elapsedMs+' ms', value.truncated && 'Contexto truncado', value.fallback && 'Fallback',
    value.repeated && 'Repetição detectada',value.failed && 'Provedor indisponível'
  ].filter(Boolean).join(' · ')}</p>
}
const explain = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir.'

export function PersonalityCenter() {
  const [params, setParams] = useSearchParams()
  const jid = params.get('jid') ?? ''
  const [rows, setRows] = useState<Entry[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    void requestJson<{ rows: Entry[] }>('/api/directory').then(data => setRows(data.rows)).catch(reason => setError(explain(reason)))
  }, [])
  const selected = rows.find(row => row.jid === jid)
  return <div className="mx-auto w-full max-w-5xl space-y-5">
    <header><h1 className="text-3xl font-semibold tracking-tight">Central de personalidade</h1>
      <p className="mt-2 text-sm text-muted-foreground">Edite o comportamento geral ou escolha uma conversa para ajustar apenas suas respostas.</p></header>
    <div className={box}>
      <label className="block space-y-2 text-sm"><span>Personalidade que você está editando</span>
        <select className={input} value={jid} onChange={event => setParams(event.target.value ? { jid: event.target.value } : {})}>
          <option value="">Personalidade geral do Atlas</option>
          {jid && !selected && <option value={jid}>Conversa selecionada</option>}
          {[true, false].map(group => <optgroup label={group ? 'Grupos' : 'Contatos'} key={String(group)}>
            {rows.filter(row => row.isGroup === group).sort((a,b) => a.name.localeCompare(b.name,'pt-BR')).map(row =>
              <option key={row.jid} value={row.jid} disabled={!row.allowed}>{row.name}{row.allowed ? '' : ' (inativo ou sem autorização)'}</option>)}
          </optgroup>)}
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <div className="flex flex-wrap gap-4">
        <Link className="text-sm underline" to="/directory">Gerenciar autorizações</Link>
        <Link className="text-sm underline" to="/memory">Ver memória do Atlas</Link>
      </div>
    </div>
    <Workspace key={jid} jid={jid} name={selected?.name} />
  </div>
}

function Workspace({ jid, name }: { jid: string; name?: string }) {
  const [state, setState] = useState<State>()
  const [photo, setPhoto] = useState('')
  const [manual, setManual] = useState('')
  const [format, setFormat] = useState<'auto' | 'json' | 'text'>('auto')
  const [file, setFile] = useState<File>()
  const [pasted, setPasted] = useState('')
  const [allowed, setAllowed] = useState(false)
  const [inspection, setInspection] = useState<Inspection>()
  const [authors, setAuthors] = useState<number[]>([])
  const [prompt, setPrompt] = useState('')
  const [result, setResult] = useState<Simulation>()
  const [contextTest, setContextTest] = useState(false)
  useEffect(() => setContextTest(false), [jid])
  const [draftTest, setDraftTest] = useState(false)
  const [version, setVersion] = useState<Profile>()
  const [ratingId, setRatingId] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState({ text: '', error: false })
  const base = '/api/persona/learning'
  const scope = jid ? '?jid=' + encodeURIComponent(jid) : ''
  useEffect(() => {
    let active = true
    void requestJson<State>(base + scope).then(data => {
      if (active) { setState(data); setManual(data.manual ?? data.legacyManual ?? '') }
    }).catch(reason => { if (active) setFeedback({ text: explain(reason), error: true }) })
    if (jid) void requestJson<{ photo?: string }>('/api/directory/details' + scope).then(data => {
      if (active && data.photo) setPhoto(data.photo)
    }).catch(() => {})
    return () => { active = false }
  }, [jid, scope])

  async function perform(run: () => Promise<void>, done: string) {
    setBusy(true)
    setFeedback({ text: '', error: false })
    try { await run(); setFeedback({ text: done, error: false }) }
    catch (reason) { setFeedback({ text: explain(reason), error: true }) }
    finally { setBusy(false) }
  }
  const post = <T,>(path: string, body: object) => requestJson<T>(base + path + scope, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  function action(body: object, done: string, refreshManual = false) {
    void perform(async () => {
      const next = await post<State>('', body)
      setState({ ...next, legacyManual: state?.legacyManual })
      if (refreshManual) setManual(next.manual ?? state?.legacyManual ?? '')
    }, done)
  }
  function importFile(inspect: boolean) {
    void perform(async () => {
      if (file && file.size > 20 * 1024 * 1024) throw new Error('O arquivo excede 20 MB.')
      const query = new URLSearchParams({ format: file ? 'auto' : format, authorized: allowed ? '1' : '0' })
      if (jid) query.set('jid', jid)
      if (inspect) query.set('inspect', '1')
      
      const path = base + '/import?' + query
      const options = { method: 'POST', body: file ?? pasted, headers: { 'Content-Type': 'text/plain', ...(authors.length ? { 'X-Atlas-Style-Participants': authors.join(',') } : {}) } }
      if (inspect) {
        const preview = await requestJson<Inspection>(path, options)
        setInspection(preview)
        setAuthors([])
      } else {
        const next = await requestJson<State>(path, options)
        setState({ ...next, legacyManual: state?.legacyManual })
        setFile(undefined)
        setPasted('')
        setInspection(undefined)
        setAuthors([])
        setAllowed(false)
      }
    }, inspect ? 'Formato identificado. Confira a prévia.' : 'Proposta criada. Revise antes de aplicar.')
  }
  const preview = state?.draft
  return <>
    {jid && <div className="flex items-center gap-3">
      {photo && <img className="size-11 rounded-full object-cover" alt="" referrerPolicy="no-referrer" src={photo} />}
      <h2 className="font-semibold">{name ?? 'Conversa selecionada'}</h2>
    </div>}
    {feedback.text && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'text-sm text-red-400' : 'text-sm text-emerald-400'}>{feedback.text}</p>}
    {!state ? <p className="text-sm text-muted-foreground">{feedback.error ? 'Escolha outra personalidade ou confira as permissões.' : 'Carregando personalidade…'}</p> : <>
      <nav className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground" aria-label="Seções da personalidade">
        {[['manual','Instruções'],['aprendizado','Aprendizado'],['previa','Prévia'],['simulador','Simulador'],['versoes','Versões']].map(([id,label]) => <a className="underline underline-offset-4 hover:text-foreground" key={id} href={'#'+id}>{label}</a>)}
      </nav>
      <section className={box} id="manual">
        <h2 className="text-lg font-semibold">Instruções completas</h2>
        <p className="text-sm text-muted-foreground">{jid ? 'O manual da conversa complementa o estilo geral. Descreva tom, vocabulário, formato e limites.' : 'Este manual orienta todas as conversas. Inclua apenas orientações que podem ser usadas em grupos e contatos.'}</p>
        <label className="block space-y-2 text-sm"><span>Manual em português</span>
          <textarea className={input + ' min-h-52 resize-y'} maxLength={24000} value={manual} disabled={busy} onChange={e => setManual(e.target.value)} />
        </label>
        <Button variant="outline" disabled={busy} onClick={() => action({ action:'manual', text:manual }, 'Manual preparado para revisão.')}>Preparar prévia do manual</Button>
      </section>

      <section className={box} id="aprendizado">
        <h2 className="text-lg font-semibold">Aprender com exemplos</h2>
        <p className="text-sm text-muted-foreground">O Atlas analisa traços como humor, formalidade e tamanho das respostas no próprio computador. Ele guarda estatísticas e orientações de estilo.</p>
        <label className="block space-y-1 text-sm"><span>Formato dos exemplos</span>
          <select className={input} value={format} disabled={busy} onChange={e => {
            setFormat(e.target.value as typeof format); setFile(undefined); setInspection(undefined); setAuthors([])
          }}>
            <option value="auto">Detectar automaticamente (WhatsApp, TXT, Markdown ou JSON)</option><option value="json">Exportação do ChatGPT em JSON</option><option value="text">TXT, Markdown ou exemplos manuais</option>
          </select>
        </label>
        <label className="block space-y-1 text-sm"><span>Arquivo (até 20 MB)</span>
          <input key={format + String(Boolean(file))} className={input} type="file" accept={'.txt,.md,.json'} disabled={busy}
            onChange={e => { setFile(e.target.files?.[0]); setInspection(undefined); setAuthors([]) }} />
          {file && <span className="block break-all text-muted-foreground">{file.name}</span>}
        </label>
        {format === 'text' && !file && <textarea aria-label="Exemplos de conversa" className={input + ' min-h-24'} value={pasted} placeholder={'Usuário: Olá!\nAssistente: Opa, tudo certo?'} onChange={e => { setPasted(e.target.value); setInspection(undefined); setAuthors([]) }} />}
        <label className="flex items-start gap-2 text-sm"><input className="mt-0.5" type="checkbox" checked={allowed} disabled={busy} onChange={e => setAllowed(e.target.checked)} /> Tenho autorização para analisar estas conversas.</label>
        {!inspection && <Button variant="outline" disabled={busy || !allowed || (!file && !pasted.trim())} onClick={() => importFile(true)}>Identificar formato e participantes</Button>}
        {inspection?.format === 'whatsapp' && <fieldset className="space-y-2 rounded-md border p-3" disabled={busy}>
          <legend className="px-1 text-sm font-medium">De quem o Atlas deve aprender</legend>
          <p className="text-sm text-muted-foreground">{inspection.count} mensagens disponíveis · {inspection.firstDate} a {inspection.lastDate} · {inspection.skipped} entradas ignoradas</p>
          {inspection.limitReached && <p className="text-sm text-muted-foreground">A análise usa as primeiras 16.000 mensagens humanas elegíveis. Você pode exportar um trecho menor.</p>}
          <div className="grid max-h-64 gap-2 overflow-auto sm:grid-cols-2">
            {inspection.participants.map((person, index) => <label className="flex items-start gap-2 text-sm" key={person.name}>
              <input className="mt-1" type="checkbox" checked={authors.includes(index)} disabled={person.bot || !person.count}
                onChange={event => setAuthors(current => event.target.checked ? [...current, index] : current.filter(item => item !== index))} />
              <span className="min-w-0 break-words">{person.name} · {person.bot ? 'Atlas excluído' : person.count + ' mensagens humanas'}
                {!person.bot && person.excluded > 0 && <small className="block text-muted-foreground">{person.excluded} respostas do Atlas excluídas</small>}
              </span>
            </label>)}
          </div>
          <p className="text-xs text-muted-foreground">O Atlas exclui respostas identificadas pelo nome, pela assinatura ou pelo histórico de envios deste chat. Se o bot usou um nome desconhecido, deixe esse participante desmarcado.</p>
          {!jid && <p className="text-sm text-amber-300">Escolha um grupo ou contato autorizado no seletor acima para criar a proposta.</p>}
        </fieldset>}
        {inspection && <Button variant="outline" disabled={busy || !allowed || (inspection.format === 'whatsapp' && (!jid || !authors.length))} onClick={() => importFile(false)}>Gerar proposta de estilo</Button>}
        <p className="text-xs text-muted-foreground">A proposta mantém o manual ativo. Para combinar com um manual novo, prepare a prévia do manual antes ou depois de importar e revise os dois juntos.</p>        {!!state.brain?.length && <div className="space-y-2 border-t pt-4"><h3 className="font-medium">Últimas respostas no WhatsApp</h3>
          {state.brain.map((entry,index)=><BrainMetrics key={index} value={entry} />)}
          <Button size="sm" variant="outline" disabled={busy} onClick={()=>void perform(async()=>setState(await requestJson<State>(base+scope)),'Diagnóstico atualizado.')}>Atualizar diagnóstico</Button>
        </div>}
        <div className="space-y-2 border-t pt-4">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={state.learning} disabled={busy} onChange={e => action({ action:'learning', enabled:e.target.checked }, 'Preferência de aprendizado salva.')} />
            {jid ? 'Aprender continuamente nesta conversa autorizada' : 'Aprender continuamente no meu chat pessoal'}</label>
          <p className="text-xs text-muted-foreground">As amostras futuras alimentam sugestões. A personalidade só muda depois que você aplica uma proposta.</p>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => action({ action:'suggest' }, 'Sugestões atualizadas.')}>Preparar proposta com o aprendizado</Button>
        </div>
      </section>

      <section className={box} id="previa">
        <h2 className="text-lg font-semibold">Prévia das alterações</h2>
        {preview ? <>
          {preview.manual !== undefined && <div className="space-y-2 text-sm"><p className="font-medium">Manual proposto</p>
            <pre className="whitespace-pre-wrap break-words rounded-md bg-background p-3 font-sans">{preview.manual || 'Manual específico vazio.'}</pre></div>}
          <ul className="divide-y">{preview.lines.map((line,index) => <li className="space-y-1 py-2 text-sm" key={index}>
            <strong>{line.label}</strong> <span className="text-muted-foreground">{line.observation}</span><p>{line.guidance}</p>
          </li>)}</ul>
          <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => action({ action:'apply', id:preview.id }, 'Personalidade aplicada.', true)}>Aplicar proposta</Button>
            <Button variant="outline" disabled={busy} onClick={() => action({ action:'discard' }, 'Proposta descartada.', true)}>Descartar proposta</Button></div>
        </> : <p className="text-sm text-muted-foreground">Nenhuma proposta pendente. Edite o manual ou gere uma proposta com exemplos.</p>}
      </section>

      <section className={box} id="simulador">
        <h2 className="text-lg font-semibold">Simulador de conversa</h2>
        <p className="text-sm text-muted-foreground">O teste envia sua mensagem e as instruções de estilo aos provedores de IA autorizados. Use um exemplo sem dados privados. O WhatsApp fica fora da simulação.</p>
        <textarea aria-label="Mensagem de teste" className={input + ' min-h-24'} maxLength={4000} value={prompt} disabled={busy} onChange={e => setPrompt(e.target.value)} placeholder="Escreva uma mensagem para o Atlas…" />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(preview && draftTest)} disabled={busy || !preview} onChange={e => setDraftTest(e.target.checked)} /> Testar a proposta pendente</label>
        <label key={jid} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(jid && contextTest)} disabled={busy || !jid}
          onChange={e => setContextTest(e.target.checked)} /> Incluir histórico e memórias relevantes da conversa selecionada no pedido ao provedor</label>
        <Button disabled={busy || !prompt.trim()} onClick={() => void perform(async () => {
          const reply = await post<Simulation>('/simulate', { prompt, draft: Boolean(preview && draftTest), context: Boolean(jid && contextTest) })
          setResult(reply); setRatingId(reply.receipt ?? '')
          const next = await requestJson<State>(base + scope)
          setState(next)
        }, 'Simulação concluída.')}>{busy ? 'Aguarde…' : 'Simular resposta'}</Button>
        {result && <div className="space-y-2 rounded-md bg-background p-4 text-sm"><p className="whitespace-pre-wrap break-words">{result.reply}</p><BrainMetrics value={result} /></div>}
        {!!state.brain?.length && <div className="space-y-2 border-t pt-4"><h3 className="font-medium">Últimas respostas no WhatsApp</h3>
          {state.brain.map((entry,index)=><BrainMetrics key={index} value={entry} />)}
          <Button size="sm" variant="outline" disabled={busy} onClick={()=>void perform(async()=>setState(await requestJson<State>(base+scope)),'Diagnóstico atualizado.')}>Atualizar diagnóstico</Button>
        </div>}
        <div className="space-y-2 border-t pt-4">
          <h3 className="font-medium">Avaliar respostas</h3>
          <p className="text-xs text-muted-foreground">Escolha a resposta pelo horário. Sua avaliação prepara uma proposta que você pode revisar.</p>
          <select aria-label="Resposta a avaliar" className={input} value={ratingId} disabled={busy} onChange={e => setRatingId(e.target.value)}>
            <option value="">Escolha uma resposta recente</option>
            {state.receipts.map(receipt => <option key={receipt.id} value={receipt.id}>{date(receipt.at)}{receipt.rating ? ' · avaliada' : ''}</option>)}
          </select>
          <div className="flex flex-wrap gap-2">{ratings.map(([value,label]) => <Button key={value} size="sm" variant="outline" disabled={busy || !ratingId} onClick={() => action({ action:'rate', id:ratingId, rating:value }, 'Avaliação salva. Confira a prévia.')}>{label}</Button>)}</div>
        </div>
      </section>

      {state.diagnostics && state.diagnostics.length > 0 && <section className={box}>
        <h2 className="text-lg font-semibold">Diagnóstico da conversa</h2>
        <ul className="divide-y">{state.diagnostics.map((row,index) => <li className="py-2 text-sm" key={index}>{date(new Date(row.at).toISOString())} · {row.reason}</li>)}</ul>
      </section>}
      <section className={box} id="versoes">
        <h2 className="text-lg font-semibold">Histórico de versões</h2>
        <p className="text-sm text-muted-foreground">Versão ativa · {state.active ? date(state.active.createdAt) : 'Personalidade original'}</p>
        {state.versions.length === 0 && <p className="text-sm text-muted-foreground">As versões anteriores aparecem depois que você aplica alterações.</p>}
        <ul className="divide-y">{state.versions.map(entry => <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm" key={entry.id}>
          <time>{date(entry.createdAt)}</time><Button variant="outline" size="sm" onClick={() => setVersion(entry)}>Ver versão</Button>
        </li>)}</ul>
        {version && <div className="space-y-3 rounded-md border p-3 text-sm">
          <p className="font-medium">Versão de {date(version.createdAt)}</p>
          {version.manual && <div className="whitespace-pre-wrap break-words">{version.manual}</div>}
          {version.lines.map((line,index) => <p key={index}>{line.guidance}</p>)}
          <div className="flex gap-2"><Button disabled={busy} onClick={() => { action({ action:'restore', id:version.id }, 'Versão restaurada.', true); setVersion(undefined) }}>Restaurar esta versão</Button>
            <Button variant="outline" onClick={() => setVersion(undefined)}>Fechar</Button></div>
        </div>}
      </section>
    </>}
  </>
}
