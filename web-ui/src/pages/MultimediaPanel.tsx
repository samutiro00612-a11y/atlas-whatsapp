import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { requestJson } from '@/lib/request-json'

type Status = {
  active: number; waiting: number; completed: number; failed: number; cached: number
  maxBytes: number; retentionMinutes: number; concurrency: number
  ocr: { languages: string[]; available: boolean }
  providers: { id: string; eligible: boolean; vision?: string; transcription: boolean; documents: boolean; tools: boolean }[]
  usage: Record<string,{ attempts: number; failures: number }>
  errors: { at: string; reason: string }[]
}

export function MultimediaPanel() {
  const [status,setStatus] = useState<Status>()
  const [message,setMessage] = useState('')
  const [error,setError] = useState(false)
  const [busy,setBusy] = useState(false)
  const refresh = useCallback(async () => {
    try { setStatus(await requestJson<Status>('/api/multimedia')) }
    catch (failure) { setError(true); setMessage(failure instanceof Error ? failure.message : 'Não foi possível consultar a multimídia.') }
  },[])
  useEffect(() => { void refresh() },[refresh])

  async function test() {
    setBusy(true)
    setError(false)
    setMessage('')
    try {
      const result = await requestJson<{ elapsedMs: number; result: string }>('/api/multimedia/test', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      })
      setMessage('OCR local reconheceu “' + result.result + '” em ' + Math.round(result.elapsedMs / 1000) + ' s.')
    } catch (failure) {
      setError(true)
      setMessage(failure instanceof Error ? failure.message : 'O teste de OCR falhou.')
    } finally { setBusy(false) }
  }

  return <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Multimídia</h2>
      <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => void refresh()}>Atualizar</Button>
        <Button size="sm" disabled={busy || !status?.ocr.available} onClick={() => void test()}>{busy ? 'Testando…' : 'Testar OCR local'}</Button></div>
    </header>
    <p className="text-sm text-muted-foreground">Em grupos e contatos, habilite os recursos da conversa nos padrões abaixo ou em Grupos e contatos. O envio a provedores externos depende da opção de privacidade. A memória temporária fica em RAM e pode ser apagada com !cancelar-midia.</p>
    {message && <p role={error ? 'alert' : 'status'} className={error ? 'text-sm text-red-400' : 'text-sm text-emerald-400'}>{message}</p>}
    {status && <>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <p><strong>OCR local</strong> · {status.ocr.available ? 'Instalado (português e inglês)' : 'Dependências indisponíveis'}</p>
        <p><strong>Fila</strong> · {status.active} em análise, {status.waiting} aguardando</p>
        <p><strong>Limite</strong> · até {status.maxBytes / 1024 / 1024} MB por mídia e {status.concurrency} análises simultâneas</p>
        <p><strong>Contexto temporário</strong> · {status.retentionMinutes} minutos, {status.cached} em memória</p>
        <p><strong>Resultado</strong> · {status.completed} análises concluídas, {status.failed} falhas</p>
      </div>
      <details className="rounded-md border p-3 text-sm" open>
        <summary className="cursor-pointer font-medium">Provedores, capacidades e requisições</summary>
        <ul className="mt-2 divide-y">{status.providers.map(provider => <li className="space-y-1 py-2" key={provider.id}>
          <p>{provider.id} · {provider.eligible ? 'Autorizado' : 'Indisponível ou desativado'} · {status.usage[provider.id]?.attempts ?? 0} requisições nesta execução</p>
          <p className="text-xs text-muted-foreground">{[provider.vision, provider.transcription && 'Transcrição', provider.documents && 'Documentos', provider.tools && 'Ferramentas'].filter(Boolean).join(' · ') || 'Conversação de texto'}</p>
        </li>)}</ul>
      </details>
      {status.errors.length > 0 && <details className="rounded-md border p-3 text-sm">
        <summary className="cursor-pointer font-medium">Últimos erros de multimídia</summary>
        <ul className="divide-y">{status.errors.map((item,index) => <li key={index} className="py-2">{new Date(item.at).toLocaleString('pt-BR')} · {item.reason}</li>)}</ul>
      </details>}
    </>}
  </section>
}
