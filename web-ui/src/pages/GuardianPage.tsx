import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { requestJson } from '@/lib/request-json'

type Snapshot = {
  pid:number; supervised:boolean; uptimeSeconds:number; ramBytes:number; cpuPercentOfCore:number|null
  disk:{available:number; total:number}|null; paused:boolean
  whatsapp:{connected:boolean; connection:string|null; needsQr:boolean}
  intake:{lastUpsert?:number; received:number; routed:number}
  tasks:Record<string,{active:number; completed:number; failed:number; oldest?:number; lastMs?:number}>
  events:Array<{at:string; category:string; event:string; code?:number|string}>
  backups:Array<{id:string; at:string; files:number}>
  apis:Record<string,{attempts:number; failures:number; lastSuccess?:string; lastFailure?:string; lastError?:string; lastLatencyMs?:number}>
  servicePolicies:Array<{id:string; enabled:boolean; limits:string; until?:number}>
  imageQueue:{waiting:number; admitted:number; capacity:number}
  multimedia?:{active:number; waiting:number; failed:number; ocr:{available:boolean}}
  providers:{providers:Array<{id:string; enabled:boolean; limits:string; until?:number}>}
}
const endpoint = '/api/guardian'
const date = (value?: string|number) => value ? new Date(value).toLocaleString('pt-BR') : 'Sem registro'
const mib = (value:number) => (value/1024/1024).toLocaleString('pt-BR',{maximumFractionDigits:1})+' MiB'

export function GuardianPage() {
  const [snapshot,setSnapshot]=useState<Snapshot>()
  const [notice,setNotice]=useState('')
  const [confirm,setConfirm]=useState('')
  const [backup,setBackup]=useState('')
  const [provider,setProvider]=useState('')
  const [busy,setBusy]=useState(false)
  const refresh=useCallback(async()=>{
    try {setSnapshot(await requestJson<Snapshot>(endpoint))}
    catch(error){setNotice(error instanceof Error?error.message:'Guardian indisponível.')}
  },[])
  useEffect(()=>{
    void refresh()
    const timer=window.setInterval(()=>void refresh(),10_000)
    return ()=>window.clearInterval(timer)
  },[refresh])

  async function action(payload:object, message:string) {
    setBusy(true)
    try {
      await requestJson(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
      setNotice(message)
      if (!('confirm' in payload)) await refresh()
      setConfirm('')
    }catch(error){setNotice(error instanceof Error?error.message:'Não foi possível concluir.')}
    finally{setBusy(false)}
  }
  async function probe() {
    setBusy(true)
    try {
      const health=await requestJson<{whatsappConnected:boolean}>('/api/status')
      if (provider) {
        const result=await requestJson<{models:string[]}>('/api/ai/models?provider='+encodeURIComponent(provider))
        setNotice('Painel respondeu. WhatsApp '+(health.whatsappConnected?'conectado':'desconectado')+'. '+provider+' retornou '+result.models.length+' modelos no catálogo.')
      }else setNotice('Painel respondeu. WhatsApp '+(health.whatsappConnected?'conectado.':'desconectado.'))
    }catch(error){setNotice(error instanceof Error?error.message:'Teste de conexão falhou.')}
    finally{setBusy(false)}
  }
  function report() {
    if(!snapshot)return
    const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:'application/json'}))
    const link=document.createElement('a')
    link.href=url
    link.download='atlas-guardian-diagnostico.json'
    link.click()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  return <div className="space-y-5">
    <header><h1 className="text-2xl font-semibold">ATLAS GUARDIAN</h1><p className="text-sm text-muted-foreground">Estado do processo, do WhatsApp, das tarefas e das APIs.</p></header>
    <p role="status" className="text-sm">{notice}</p>
    {snapshot && <>
      <div className="grid gap-3 md:grid-cols-3">
        <Card><CardHeader><CardTitle>WhatsApp</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">
          <p>{snapshot.whatsapp.connected?'Conectado':snapshot.whatsapp.needsQr?'Aguardando vinculação':'Desconectado'}</p>
          <p>Último lote recebido: {date(snapshot.intake.lastUpsert)}</p>
          <p>{snapshot.intake.received} recebidas · {snapshot.intake.routed} encaminhadas</p>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Processo</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">
          <p>{snapshot.uptimeSeconds} s online · PID {snapshot.pid}</p>
          <p>{snapshot.supervised?'Supervisionado':'Execução direta'}</p>
          <p>RAM: {mib(snapshot.ramBytes)} · CPU: {snapshot.cpuPercentOfCore===null?'Sem amostra':Math.round(snapshot.cpuPercentOfCore)+'% de um núcleo'}</p>
          <p>Disco livre: {snapshot.disk?mib(snapshot.disk.available):'Indisponível'}</p>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Controles</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={()=>void action({action:'pause',paused:!snapshot.paused},snapshot.paused?'Novas tarefas liberadas.':'Novas tarefas pausadas.')}>{snapshot.paused?'Retomar novas tarefas':'Pausar novas tarefas'}</Button>
          <Button variant="outline" onClick={report}>Exportar diagnóstico</Button>
          <Input placeholder="Digite REINICIAR ou RESTAURAR" aria-label="Confirmação administrativa" value={confirm} onChange={e=>setConfirm(e.target.value)}/>
          <Button variant="outline" disabled={busy||!snapshot.supervised||confirm!=='REINICIAR'} onClick={()=>void action({action:'restart',confirm},'Reinicialização solicitada.')}>Reiniciar</Button>
        </CardContent></Card>
      </div>
      {snapshot.multimedia && <Card><CardHeader><CardTitle>Multimídia</CardTitle></CardHeader><CardContent className="text-sm">
        {snapshot.multimedia.active} em análise · {snapshot.multimedia.waiting} aguardando · {snapshot.multimedia.failed} falhas · OCR {snapshot.multimedia.ocr.available ? 'instalado' : 'indisponível'}
      </CardContent></Card>}
      <Card><CardHeader><CardTitle>Backups locais</CardTitle></CardHeader><CardContent className="space-y-3">
        <p className="text-sm">Último backup: {date(snapshot.backups[0]?.at)}</p>
        <select className="rounded-md border bg-background p-2" aria-label="Backup selecionado" value={backup} onChange={e=>setBackup(e.target.value)}>
          <option value="">Selecione um backup</option>
          {snapshot.backups.map(row=><option value={row.id} key={row.id}>{date(row.at)} · {row.files} arquivos</option>)}
        </select>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={()=>void action({action:'backup'},'Backup local criado.')}>Criar backup</Button>
          <Button variant="outline" disabled={busy||!backup} onClick={()=>void action({action:'verify',id:backup},'Integridade do backup verificada.')}>Verificar</Button>
          <Button variant="outline" disabled={busy||!backup||confirm!=='RESTAURAR'||!snapshot.supervised} onClick={()=>void action({action:'restore',id:backup,confirm},'Restauração confirmada para a próxima inicialização.')}>Restaurar backup</Button>
        </div>
        <p className="text-sm text-muted-foreground">A restauração exige execução supervisionada e confirmação explícita. O Atlas cria um backup preventivo antes de restaurar.</p>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>APIs e conexões</CardTitle></CardHeader><CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <select className="rounded-md border bg-background p-2" aria-label="Provedor para consultar" value={provider} onChange={e=>setProvider(e.target.value)}>
            <option value="">Somente conexão local</option>
            {snapshot.providers.providers.map(row=><option key={row.id}>{row.id}</option>)}
          </select>
          <Button variant="outline" disabled={busy} onClick={()=>void probe()}>Testar conexão</Button>
        </div>
        <ul className="divide-y text-sm">
          {Array.from(new Set([...snapshot.providers.providers.map(row=>row.id),...snapshot.servicePolicies.map(row=>row.id),...Object.keys(snapshot.apis)])).map(name=>{
            const usage=snapshot.apis[name]
            const policy=[...snapshot.providers.providers,...snapshot.servicePolicies].find(row=>row.id===name)
            const availability=usage?.lastFailure&&(!usage.lastSuccess||usage.lastFailure>usage.lastSuccess)?'Falha na última chamada':usage?.lastSuccess?'Sucesso na última chamada':'Sem dados de uso'
            return <li className="py-2" key={name}><strong>{name}</strong> · {policy?.enabled===false?'Desativado':availability}
              <div className="text-muted-foreground">Sucesso: {date(usage?.lastSuccess)} · Falha: {date(usage?.lastFailure)} · Latência: {usage?.lastLatencyMs===undefined?'Sem amostra':usage.lastLatencyMs+' ms'}</div>
              <div>{usage?.lastError??''}{policy?.until&&policy.until>Date.now()?' · Retentativa após '+date(policy.until):''}</div>
              <div className="text-muted-foreground">{policy?.limits??'Cota do provedor não disponível.'}</div>
            </li>
          })}
        </ul>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Tarefas e eventos</CardTitle></CardHeader><CardContent className="space-y-3 text-sm">
        {Object.entries(snapshot.tasks).map(([name,row])=><p key={name}>{name}: {row.active} admitidas e não concluídas · {row.completed} concluídas · {row.failed} falhas{row.oldest?' · Em atividade desde '+date(row.oldest):''}</p>)}
        <p>Fila de imagens: {snapshot.imageQueue.waiting} aguardando · {snapshot.imageQueue.admitted} admitidas de {snapshot.imageQueue.capacity} vagas</p>
        {!Object.keys(snapshot.tasks).length&&<p>Nenhuma tarefa registrada nesta execução.</p>}
        <Button variant="outline" onClick={()=>void refresh()}>Atualizar registros</Button>
        <ul className="max-h-96 divide-y overflow-auto">{snapshot.events.map((row,i)=><li key={row.at+i} className="py-2">{date(row.at)} · {row.category} · {row.event}{row.code===undefined?'':' · '+row.code}</li>)}</ul>
      </CardContent></Card>
    </>}
  </div>
}
