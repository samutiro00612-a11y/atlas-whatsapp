import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { requestJson } from '@/lib/request-json'

type Profile = {
  id: string
  createdAt: string
  counts: { users: number; assistants: number; pairs: number }
  lines: Array<{ label: string; observation: string; guidance: string }>
}
const feedback = {
  like: 'Gostei', dislike: 'Não gostei', formal: 'Muito formal', robotic: 'Muito robótico',
  long: 'Muito longo', unfunny: 'Pouco engraçado', perfect: 'Resposta perfeita',
} as const
type Rating = keyof typeof feedback
type Learning = {
  active?: Profile
  draft?: Profile
  versions: Profile[]
  learning: boolean
  future: { pairs: number }
  receipts: Array<{ id: string; at: string; rating?: Rating }>
}
const api = '/api/persona/learning'
const date = (value: string) => new Date(value).toLocaleString('pt-BR')

function ProfileDetails({ profile }: { profile: Profile }) {
  return <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{profile.counts.users} mensagens do usuário · {profile.counts.assistants} respostas do assistente · {profile.counts.pairs} pares</p>
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {profile.lines.map(({ label, observation, guidance }, index) => (
        <div className="rounded-md border p-3 text-sm" key={label + index}>
          <dt className="font-medium">{label}</dt>
          <dd className="text-xs text-muted-foreground">{observation}</dd>
          <dd className="mt-1">{guidance}</dd>
        </div>
      ))}
    </dl>
  </div>
}

export function PersonalityLearningPanel() {
  const [state, setState] = useState<Learning>()
  const [text, setText] = useState('')
  const [selected, setSelected] = useState('')
  const [rating, setRating] = useState<Rating | ''>('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [file, setFile] = useState<File>()
  const [source, setSource] = useState<'file' | 'manual'>('file')
  const [append, setAppend] = useState(false)

  const refresh = useCallback(async () => {
    try { setState(await requestJson<Learning>(api)) }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Falha ao carregar.') }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  async function run(action: object, success: string) {
    setBusy(true)
    try {
      setState(await requestJson<Learning>(api, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
      }))
      setNotice(success)
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Não foi possível salvar.') }
    finally { setBusy(false) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const isFile = source === 'file'
      if (isFile && (!file || !/\.(?:json|txt|md|markdown)$/i.test(file.name))) throw new Error('Selecione um arquivo JSON, TXT ou Markdown.')
      const body = isFile ? file : text
      const size = typeof body === 'string' ? new Blob([body]).size : body?.size ?? 0
      if (size < 1 || size > 20 * 1024 * 1024) throw new Error('O conteúdo deve ter entre 1 byte e 20 MB.')
      const format = isFile && file?.name.toLowerCase().endsWith('.json') ? 'json' : 'text'
      setState(await requestJson<Learning>(api + '/import?format=' + format + (append ? '&append=1' : ''), {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body,
      }))
      setText('')
      setNotice('Análise concluída no Atlas local. Revise a proposta antes de aplicar.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Não foi possível analisar.') }
    finally { setBusy(false) }
  }

  return <div className="space-y-5">
    <Card>
      <CardHeader>
        <CardTitle>Importar exemplos</CardTitle>
        <CardDescription>O Atlas analisa os papéis localmente e salva somente contagens e orientações de estilo. A análise usa até 16.000 mensagens por importação.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant={source === 'file' ? 'default' : 'outline'} onClick={() => setSource('file')}>Arquivo</Button>
            <Button type="button" variant={source === 'manual' ? 'default' : 'outline'} onClick={() => setSource('manual')}>Exemplo manual</Button>
          </div>
          {source === 'file' ? <div className="space-y-1">
            <Label htmlFor="atlas-style-file">Arquivo conversations.json, TXT ou Markdown de até 20 MB</Label>
            <Input id="atlas-style-file" type="file" accept=".json,.txt,.md,.markdown" onChange={(e) => setFile(e.target.files?.[0])} />
          </div> : <div className="space-y-1">
            <Label htmlFor="atlas-style-example">Separe os papéis com Usuário: e Assistente:</Label>
            <Textarea id="atlas-style-example" rows={7} placeholder={'Usuário: Explica isso rapidinho?\nAssistente: Bora. Primeiro, o essencial…'} value={text} onChange={(e) => setText(e.target.value)} />
          </div>}
          <label className="flex gap-2 text-sm">
            <input type="checkbox" checked={append} onChange={(event) => setAppend(event.target.checked)} />
            Somar aos exemplos já importados
          </label>
          <Button type="submit" disabled={busy || (source === 'file' ? !file : !text.trim())}>Analisar localmente</Button>
        </form>
      </CardContent>
    </Card>
    <p role="status" className="text-sm text-muted-foreground">{notice}</p>
    {state && <>
      <Card>
        <CardHeader>
          <CardTitle>Aprendizado contínuo e avaliações</CardTitle>
          <CardDescription>Com seu consentimento, o Atlas conta sinais de estilo nas próximas respostas do chat pessoal. As avaliações geram propostas para revisão.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Switch id="atlas-style-learning" checked={state.learning} disabled={busy}
              onCheckedChange={(enabled) => void run({ action: 'learning', enabled }, enabled ? 'Aprendizado contínuo ativado.' : 'Aprendizado contínuo pausado.')} />
            <Label htmlFor="atlas-style-learning">Aprender com respostas do chat pessoal</Label>
          </div>
          <p className="text-sm text-muted-foreground">{state.future.pairs} pares analisados desde a ativação.</p>
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
            e.preventDefault()
            if (selected && rating) void run({ action: 'rate', id: selected, rating }, 'Avaliação salva. Confira a proposta atualizada.')
          }}>
            <label className="text-sm">Resposta recente
              <select className="mt-1 block rounded-md border bg-background p-2" value={selected} onChange={(e) => {
                setSelected(e.target.value)
                setRating(state.receipts.find(({ id }) => id === e.target.value)?.rating ?? '')
              }}>
                <option value="">{state.receipts.length ? 'Selecione pelo horário' : 'Aguardando respostas do chat pessoal'}</option>
                {state.receipts.map((row) => <option key={row.id} value={row.id}>{date(row.at)}{row.rating ? ' · ' + feedback[row.rating] : ''}</option>)}
              </select>
            </label>
            <label className="text-sm">Avaliação
              <select className="mt-1 block rounded-md border bg-background p-2" value={rating} onChange={(e) => setRating(e.target.value as Rating | '')}>
                <option value="">Selecione</option>
                {Object.entries(feedback).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <Button type="submit" disabled={busy || !selected || !rating}>Salvar avaliação</Button>
            <Button type="button" disabled={busy} variant="outline" onClick={refresh}>Atualizar respostas</Button>
          </form>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void run({ action: 'suggest' }, 'Proposta atualizada.')}>Gerar proposta com os dados atuais</Button>
        </CardContent>
      </Card>
      {state.draft && <Card>
        <CardHeader>
          <CardTitle>Proposta para revisão</CardTitle>
          <CardDescription>Os sinais são estimativas. Sarcasmo, intenção e compreensão de erros de digitação dependem do contexto.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <ProfileDetails profile={state.draft} />
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void run({ action: 'apply', id: state.draft?.id }, 'Estilo aplicado às próximas respostas.')}>Aplicar estilo</Button>
            <Button variant="outline" disabled={busy} onClick={() => void run({ action: 'discard' }, 'Proposta descartada.')}>Descartar proposta</Button>
          </div>
        </CardContent>
      </Card>}
      <Card>
        <CardHeader><CardTitle>Perfil em uso e versões anteriores</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {state.active ? <>
            <ProfileDetails profile={state.active} />
            <Button variant="outline" disabled={busy} onClick={() => void run({ action: 'baseline' }, 'Estilo padrão restaurado.')}>Voltar ao estilo padrão</Button>
          </> : <p className="text-sm text-muted-foreground">Estilo padrão em uso.</p>}
          {state.versions.map((profile) => <details key={profile.id} className="rounded-md border p-3">
            <summary className="cursor-pointer font-medium">Versão de {date(profile.createdAt)}</summary>
            <div className="mt-3 space-y-3">
              <ProfileDetails profile={profile} />
              <Button variant="outline" disabled={busy} onClick={() => void run({ action: 'restore', id: profile.id }, 'Versão restaurada.')}>Restaurar esta versão</Button>
            </div>
          </details>)}
        </CardContent>
      </Card>
    </>}
  </div>
}
