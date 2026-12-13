import { PairingInstructions } from "@/components/PairingInstructions"
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { requestJson } from '@/lib/request-json'
import { QRCode } from '@/pages/ActionsPage'

type State = {
  configured?: { mode: 'legacy' | 'business'; owner?: string; bot: string; administrators: string[] }
  activeMode: 'legacy' | 'business'; connectedJid?: string; botName: string; photo?: string
  status: { whatsappConnected: boolean; whatsappQr?: string; whatsappUiNote?: string; whatsappPairingAccount?: { app: string; phone?: string } }
}
const post = (path: string, body: object) => requestJson(path, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) })
const explain = (reason: unknown) => reason instanceof Error ? reason.message : 'Não foi possível concluir.'
const card = 'space-y-4 rounded-xl border bg-card p-5'

export function IdentityGate({ children }: { children: ReactNode }) {
  const [access,setAccess] = useState<boolean>()
  const [code,setCode] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  useEffect(() => {
    void requestJson<{authenticated:boolean}>('/api/control/access').then(state=>setAccess(state.authenticated))
      .catch(reason=>{setAccess(false);setError(explain(reason))})
  },[])
  if (access) return children
  return <main className="mx-auto grid min-h-dvh max-w-md content-center px-4">
    <form className={card} onSubmit={async event => {
      event.preventDefault();setBusy(true);setError('')
      try { await post('/api/control/access',{code});setCode('');setAccess(true) }
      catch(reason) {setError(explain(reason))}
      finally {setBusy(false)}
    }}>
      <h1 className="text-2xl font-semibold">Painel local do Atlas</h1>
      <p className="text-sm text-muted-foreground">Informe o código exibido no terminal que iniciou o Atlas.</p>
      <Input aria-label="Código local" type="password" autoComplete="off" value={code} onChange={event=>setCode(event.target.value)} />
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <Button type="submit" disabled={busy || !code.trim() || access === undefined}>Entrar</Button>
    </form>
  </main>
}

export function IdentityPage() {
  const [data,setData] = useState<State>()
  const [admins,setAdmins] = useState('')
  const [mode,setMode] = useState<'legacy'|'business'>('business')
  const [message,setMessage] = useState('')
  const [busy,setBusy] = useState(false)
  useEffect(()=>{
    let active=true
    const load = async (initial=false) => {
      try {
        const value=await requestJson<State>('/api/identity')
        if (!active) return
        setData(value)
        if(initial && value.configured){setAdmins(value.configured.administrators.join('\n'));setMode(value.configured.mode)}
      } catch(reason){if(active && initial) setMessage(explain(reason))}
    }
    void load(true)
    const timer=window.setInterval(()=>void load(),5000)
    return()=>{active=false;window.clearInterval(timer)}
  },[])
  async function action(path: string,body: object,done: string) {
    setBusy(true);setMessage('')
    try { await post(path,body);setMessage(done) }
    catch(reason){setMessage(explain(reason))}
    finally{setBusy(false)}
  }
  return <div className="mx-auto w-full max-w-3xl space-y-5">
    <h1 className="text-3xl font-semibold">Identidade do Atlas</h1>
    <section className={card}>
      <div className="flex items-center gap-3">
        {data?.photo && <img className="size-12 rounded-full object-cover" src={data.photo} alt="" referrerPolicy="no-referrer" />}
        <div><h2 className="font-medium">{data?.botName ?? 'Atlas'}</h2>
          <p className="text-sm text-muted-foreground">{data?.status.whatsappConnected ? 'WhatsApp conectado' : 'WhatsApp desconectado'}</p></div>
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">Número esperado do Atlas</dt><dd>{data?.configured ? '+'+data.configured.bot : 'Sem configuração'}</dd></div>
        <div><dt className="text-muted-foreground">Número conectado</dt><dd>{data?.connectedJid?.endsWith('@s.whatsapp.net') ? '+'+data.connectedJid.split('@')[0] : data?.status.whatsappConnected ? 'Aguardando confirmação do número' : 'Aguardando vinculação'}</dd></div>
        <div><dt className="text-muted-foreground">Proprietário</dt><dd>{data?.configured?.owner ? '+'+data.configured.owner : 'Não cadastrado (opcional)'}</dd></div>
        <div><dt className="text-muted-foreground">Sessão em uso</dt><dd>{data?.activeMode === 'business' ? 'Business' : 'Anterior'}</dd></div>
      </dl>
      {data?.status.whatsappUiNote && <p className="text-sm">{data.status.whatsappUiNote}</p>}
    </section>
    {data?.configured && <>
      <form className={card} onSubmit={event=>{event.preventDefault();void action('/api/identity',{mode,administrators:admins.split(/\r?\n/u).map(item=>item.trim()).filter(Boolean)},mode===data.activeMode?'Administradores salvos.':'Troca preparada. Reinicie o Atlas para usar a outra sessão.')}}>
        <h2 className="font-medium">Acesso e troca de sessão</h2>
        <label className="block space-y-2 text-sm"><span>Administradores do WhatsApp, um número por linha</span>
          <textarea className="min-h-28 w-full rounded-md border bg-background p-2" value={admins} onChange={event=>setAdmins(event.target.value)} /></label>
        <p className="text-sm text-muted-foreground">O cadastro é opcional para vincular o WhatsApp. Os administradores podem pausar e retomar o Guardian pelo chat privado. A agenda e a memória pessoal ficam reservadas ao proprietário.</p>
        <label className="block space-y-2 text-sm"><span>Sessão a usar na próxima inicialização</span>
          <select className="w-full rounded-md border bg-background p-2" value={mode} onChange={event=>setMode(event.target.value as typeof mode)}>
            <option value="business">WhatsApp Business do Atlas</option><option value="legacy">Sessão anterior para recuperação</option>
          </select></label>
        <Button type="submit" disabled={busy}>Salvar</Button>
      </form>
      {(data.activeMode === 'business' || data.status.whatsappQr) && <section className={card}>
        <h2 className="font-medium">Vincular o WhatsApp</h2>

        {data.status.whatsappQr && <PairingInstructions account={data.status.whatsappPairingAccount}><div className="w-fit rounded-md bg-white p-3" aria-label="QR de vinculação do Atlas"><QRCode value={data.status.whatsappQr} size={200}/></div></PairingInstructions>}
        {!data.status.whatsappQr && <Button variant="outline" disabled={busy || data.status.whatsappConnected} onClick={()=>void action('/api/identity/qr',{},'QR solicitado. Use o WhatsApp Business do Atlas.')}>Gerar outro QR</Button>}
      </section>}
    </>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </div>
}
