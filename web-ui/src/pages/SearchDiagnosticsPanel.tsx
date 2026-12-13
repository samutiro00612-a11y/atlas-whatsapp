import { useCallback,useEffect,useState } from 'react'
import { Button } from '@/components/ui/button'
import { requestJson } from '@/lib/request-json'

type Report={at:number;mode:string;retrieved:number;used:number;fallback:boolean;cached:boolean;elapsedMs:number;temporal?:string;excluded:Record<string,number>;providers:string[]}
type Status={tavily:{configured:boolean;enabled:boolean;lastRequestCredits?:number;cooldownUntil?:number};footballData:boolean;reports:Report[];
  failures:{at:number;provider:string;reason:string}[];lastSuccess?:number}
const stamp=(value:number)=>new Date(value).toLocaleString('pt-BR',{timeZone:'America/Bahia'})
const labels:Record<string,string>={sports:'Esportes',news:'Notícias',price:'Preços',academic:'Acadêmica',fresh:'Informação atual',web:'Web',comparison:'Comparação'}

export function SearchDiagnosticsPanel() {
  const [state,setState]=useState<Status>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const refresh=useCallback(async()=>{
    setBusy(true)
    try{setState(await requestJson<Status>('/api/search/diagnostics'));setError('')}
    catch(failure){setError(failure instanceof Error?failure.message:'Falha ao consultar pesquisa.')}
    finally{setBusy(false)}
  },[])
  useEffect(()=>{void refresh()},[refresh])
  return <section className="space-y-4 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Atlas Search</h2>
      <Button variant="outline" size="sm" disabled={busy} onClick={()=>void refresh()}>{busy?'Consultando…':'Atualizar diagnóstico'}</Button></div>
    {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
    {state && <>
      <div className="space-y-1 text-sm">
        <p><strong>Tavily</strong> · {state.tavily.enabled?'Ativo no modo gratuito':state.tavily.configured?'Aguardando confirmação do plano gratuito':'Sem chave configurada'}</p>
        <p className="text-muted-foreground">Limite local de 25 consultas por dia. {state.tavily.lastRequestCredits!==undefined?'Última consulta debitou '+state.tavily.lastRequestCredits+' crédito(s). ':''}
          {state.tavily.cooldownUntil && state.tavily.cooldownUntil>Date.now()?'Em pausa até '+stamp(state.tavily.cooldownUntil)+'.':''}</p>
        <p>Dados de futebol · ge; football-data.org {state.footballData?'configurado':'opcional, sem chave gratuita configurada'}</p>
        <p>{state.lastSuccess?'Última pesquisa com fontes · '+stamp(state.lastSuccess):'Ainda não há pesquisas com fontes registradas neste processo.'}</p>
      </div>
      {state.reports.length>0 && <ul className="divide-y">{state.reports.map((row,index)=><li key={index} className="space-y-1 py-2 text-sm">
        <p><strong>{labels[row.mode]??row.mode}</strong> · {stamp(row.at)} · {row.elapsedMs} ms · {row.used}/{row.retrieved} fontes usadas{row.fallback?' · Fallback':''}{row.cached?' · Resultado reutilizado':''}</p>
        <p className="text-muted-foreground">{[row.providers.join(', '),row.temporal && 'Período '+row.temporal,...Object.entries(row.excluded).map(([reason,count])=>count+' '+reason)].filter(Boolean).join(' · ')}</p>
      </li>)}</ul>}
      {state.failures.length>0 && <details className="text-sm"><summary>Falhas recentes</summary><ul className="mt-2 space-y-1">{state.failures.map((row,index)=><li key={index}>{stamp(row.at)} · {row.provider} · {row.reason}</li>)}</ul></details>}
    </>}
  </section>
}
