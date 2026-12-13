import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { requestJson } from '@/lib/request-json'

type Settings = { packName: string; publisher: string; quality: number; maxInputMB: number; animatedSeconds: number; soundSeconds: number }
type Status = {
  version?: string; problems: string[]; animatedRead: boolean; created: number; processing: boolean; queued: number
  failures: Array<{ time: number; reason: string }>; settings: Settings
}

export function StickersPanel() {
  const [status,setStatus] = useState<Status>()
  const [settings,setSettings] = useState<Settings>()
  const [busy,setBusy] = useState(false)
  const [notice,setNotice] = useState('')
  const refresh = useCallback(async () => {
    const value = await requestJson<Status>('/api/stickers')
    setStatus(value)
    setSettings(previous => previous ?? value.settings)
  },[])
  useEffect(() => { void refresh().catch(failure=>setNotice(String(failure.message ?? failure))) },[refresh])
  const action = async (test:boolean) => {
    setBusy(true)
    setNotice('')
    try {
      if (test) {
        const result = await requestJson<{static:boolean;animated:boolean;audio:boolean}>('/api/stickers/test',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
        setNotice(result.static && result.animated && result.audio ? 'Teste local passou para foto, animação e áudio.' : 'O teste local retornou um resultado incompleto.')
      } else {
        const result = await requestJson<{settings:Settings}>('/api/stickers',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(settings)})
        setSettings(result.settings)
        setNotice('Configurações salvas.')
      }
      await refresh()
    } catch (failure) { setNotice(failure instanceof Error ? failure.message : 'Não foi possível concluir a operação.') }
    finally { setBusy(false) }
  }
  const set = <K extends keyof Settings>(key:K,value:Settings[K]) => setSettings(previous => previous ? {...previous,[key]:value} : previous)
  return <section className="space-y-4 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Atlas Stickers</h2>
      <Button size="sm" variant="outline" onClick={()=>void refresh().catch(failure=>setNotice(String(failure.message ?? failure)))}>Atualizar status</Button>
    </div>
    {status && <>
      <p className="text-sm">{status.version ? 'FFmpeg '+status.version : 'FFmpeg indisponível'} · {status.created} criadas · {status.processing ? '1 em processamento' : 'Nenhuma em processamento'} · {status.queued} na fila</p>
      {status.problems.length > 0 && <ul className="space-y-1 text-sm text-red-400">{status.problems.map(problem=><li key={problem}>{problem}</li>)}</ul>}
      <p className="text-sm text-muted-foreground">Criação estática e animada, som associado e extração local. {status.animatedRead ? 'Exportação de figurinhas animadas disponível.' : 'A exportação de figurinhas animadas requer uma versão do FFmpeg com leitura de WebP animado.'}</p>
      {status.failures.length > 0 && <details className="text-sm"><summary>Falhas recentes</summary><ul className="mt-2 space-y-1 text-muted-foreground">{status.failures.map((failure,index)=><li key={index}>{new Date(failure.time).toLocaleString('pt-BR')} · {failure.reason}</li>)}</ul></details>}
    </>}
    {settings && <form className="space-y-4" onSubmit={event=>{event.preventDefault();void action(false)}}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">Nome do pacote<Input required maxLength={80} value={settings.packName} onChange={event=>set('packName',event.target.value)} /></label>
        <label className="space-y-1 text-sm">Autor<Input maxLength={80} value={settings.publisher} onChange={event=>set('publisher',event.target.value)} /></label>
        {([['quality','Qualidade máxima',20,95],['maxInputMB','Anexo máximo (MiB)',1,16],['animatedSeconds','Duração sem som (s)',1,10],['soundSeconds','Duração com som (s)',1,30]] as const).map(([key,label,min,max])=><label key={key} className="space-y-1 text-sm">{label}
          <Input required type="number" min={min} max={max} value={Number.isNaN(settings[key]) ? '' : settings[key]} onChange={event=>set(key,event.target.valueAsNumber)} /></label>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>Salvar figurinhas</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={()=>void action(true)}>Testar FFmpeg localmente</Button>
      </div>
    </form>}
    {notice && <p className="text-sm" role="status">{notice}</p>}
  </section>
}

