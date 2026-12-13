import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { requestJson } from '@/lib/request-json'

type Reminder = { id: string; text: string; dueAtISO: string; notified: boolean }
const when = (value: string) => new Date(value).toLocaleString('pt-BR', { timeZone: 'America/Bahia' })
const post = <T,>(path: string, body: object) => requestJson<T>(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
})

export function MemoryPage() {
  const [entries, setEntries] = useState<Record<string, string[]>>({})
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState('Carregando…')
  async function refresh() {
    try {
      setEntries(await requestJson('/api/memory/local'))
      setNotice('')
    } catch (error) {
      setNotice(String(error))
    }
  }
  useEffect(() => { void refresh() }, [])
  const groups = Object.entries(entries).map(([id, rows]) => [id, rows.filter((row) => row.toLowerCase().includes(query.toLowerCase()))] as const)
    .filter(([, rows]) => rows.length)
  return <div className="space-y-4">
    <h1 className="text-2xl font-semibold">Memória local</h1>
    <div className="flex gap-2"><Input aria-label="Buscar na memória" placeholder="Buscar na memória…" value={query} onChange={(e) => setQuery(e.target.value)} /><Button onClick={refresh} variant="outline">Atualizar</Button></div>
    {notice && <p role="status">{notice}</p>}
    {!notice && !groups.length && <p className="text-muted-foreground">Nenhum registro encontrado.</p>}
    {groups.map(([id, rows]) => <Card key={id}><CardHeader><CardTitle className="text-sm break-all">{id}</CardTitle></CardHeader>
      <CardContent><ul className="list-disc space-y-2 pl-4 text-sm">{rows.map((row, index) => <li key={index}>{row}</li>)}</ul></CardContent></Card>)}
  </div>
}

export function RemindersPage() {
  const [rows, setRows] = useState<Reminder[]>([])
  const [text, setText] = useState('')
  const [due, setDue] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  async function refresh() {
    try { setRows(await requestJson('/api/reminders')) } catch (error) { setNotice(String(error)) }
  }
  useEffect(() => { void refresh() }, [])
  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      await post('/api/reminders', { text, dueAt: due + ':00-03:00' })
      setText('')
      setDue('')
      setNotice('Lembrete agendado.')
      await refresh()
    } catch (error) { setNotice(String(error)) } finally { setBusy(false) }
  }
  async function cancel(id: string) {
    setBusy(true)
    try {
      const result = await post<{cancelled: boolean}>('/api/reminders', { cancel: id })
      setNotice(result.cancelled ? 'Lembrete cancelado.' : 'Lembrete não encontrado.')
      await refresh()
    } catch (error) { setNotice(String(error)) } finally { setBusy(false) }
  }
  return <div className="space-y-4">
    <h1 className="text-2xl font-semibold">Lembretes e tarefas</h1>
    <Card><CardHeader><CardTitle>Agendar lembrete</CardTitle></CardHeader><CardContent>
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-[1fr_auto_auto] md:items-end">
        <label>Descrição<Input value={text} required maxLength={500} onChange={(e) => setText(e.target.value)} /></label>
        <label>Data e hora na Bahia<Input value={due} required type="datetime-local" onChange={(e) => setDue(e.target.value)} /></label>
        <Button disabled={busy} type="submit">Agendar</Button>
      </form>
    </CardContent></Card>
    {notice && <p role="status">{notice}</p>}
    <Card><CardHeader><CardTitle>Lembretes salvos</CardTitle></CardHeader><CardContent>
      {!rows.length && <p className="text-muted-foreground">Nenhum lembrete salvo.</p>}
      <ul className="divide-y">{rows.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div><p>{row.text}</p><p className="text-sm text-muted-foreground">{when(row.dueAtISO)} · {row.notified ? 'Enviado' : 'Pendente'}</p></div>
        {!row.notified && <Button variant="outline" disabled={busy} onClick={() => cancel(row.id)}>Cancelar</Button>}
      </li>)}</ul>
    </CardContent></Card>
  </div>
}

export function ActivityPage() {
  const [rows, setRows] = useState<unknown[]>([])
  const [notice, setNotice] = useState('')
  async function refresh() {
    try { setRows(await requestJson('/api/logs/events?limit=75')); setNotice('') } catch (error) { setNotice(String(error)) }
  }
  useEffect(() => { void refresh() }, [])
  return <div className="space-y-4">
    <div className="flex justify-between gap-2"><h1 className="text-2xl font-semibold">Histórico de atividades</h1><Button variant="outline" onClick={refresh}>Atualizar</Button></div>
    {notice && <p role="status">{notice}</p>}
    {!rows.length && !notice && <p className="text-muted-foreground">Nenhum evento registrado.</p>}
    <ol className="space-y-2">{rows.map((row, i) => <li className="rounded border p-3" key={i}>
      <pre className="whitespace-pre-wrap break-all text-sm">{typeof row === 'string' ? row : JSON.stringify(row, null, 2)}</pre>
    </li>)}</ol>
  </div>
}
