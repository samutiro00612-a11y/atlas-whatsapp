import { useCallback,useEffect,useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { requestJson } from '@/lib/request-json'

type Entry = {id:string;name:string;category:string;scope?:string;approved:boolean;learned:boolean}
type Library = {entries:Entry[];categories:string[];issues:{at:number;reason:string}[]}
const endpoint='/api/stickers/library'
const preview=(id:string)=>'/api/stickers/preview?id='+encodeURIComponent(id)

function StickerEntry({item,categories,busy,destination,change}:{item:Entry;categories:string[];busy:boolean;destination?:string;
  change:(item:Entry,action:string,name?:string,category?:string)=>void}) {
  const [name,setName]=useState(item.name)
  const [category,setCategory]=useState(item.category)
  const [testing,setTesting]=useState(false)
  return <article className="space-y-2 rounded-lg border p-3">
    <img src={preview(item.id)} className="h-24 w-24 object-contain" alt={item.name} loading="lazy" />
    <p className="text-xs text-muted-foreground">{item.learned ? (item.approved ? 'Aprendida e aprovada' : 'Aguardando revisão') : 'Importada'}{item.scope ? ' · '+(destination ?? 'Restrita à conversa de origem') : ''}</p>
    <Input value={name} maxLength={80} aria-label="Nome da figurinha" onChange={event=>setName(event.target.value)} />
    <select value={category} aria-label="Categoria" className="w-full rounded border bg-background p-2 text-sm capitalize" onChange={event=>setCategory(event.target.value)}>
      {categories.map(label=><option key={label}>{label}</option>)}
    </select>
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" disabled={busy || !name.trim()} onClick={()=>change(item,'edit',name,category)}>Salvar</Button>
      <Button size="sm" variant="outline" onClick={()=>setTesting(!testing)}>{testing?'Fechar teste':'Testar'}</Button>
      {!item.approved && <Button size="sm" disabled={busy} onClick={()=>change(item,'approve')}>Aprovar</Button>}
      <Button size="sm" variant="ghost" disabled={busy} onClick={()=>change(item,item.approved?'delete':'reject')}>{item.approved?'Excluir':'Rejeitar'}</Button>
    </div>
    {testing && <div className="space-y-2"><img src={preview(item.id)} alt={'Teste de '+item.name} className="h-40 object-contain" />
      {item.approved && <p className="break-all text-xs">Teste por WhatsApp em conversa autorizada com <code>!reagir {item.id}</code></p>}</div>}
  </article>
}

export function StickerLibraryPanel() {
  const [data,setData]=useState<Library>()
  const [names,setNames]=useState<Record<string,string>>({})
  const [name,setName]=useState('')
  const [category,setCategory]=useState('memes')
  const [file,setFile]=useState<File>()
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const refresh=useCallback(async()=>setData(await requestJson<Library>(endpoint)),[])
  const showError=(failure:unknown)=>setNotice(failure instanceof Error?failure.message:'Não consegui concluir.')
  useEffect(()=>{
    void refresh().catch(showError)
    void requestJson<{rows:{jid:string;name:string}[]}>('/api/directory').then(data=>setNames(Object.fromEntries(data.rows.map(row=>[row.jid,row.name])))).catch(()=>{})
  },[refresh])
  const run=async(work:()=>Promise<unknown>)=>{
    setBusy(true)
    try {await work();await refresh();setNotice('Alterações salvas.')}
    catch(failure){showError(failure)}
    finally{setBusy(false)}
  }
  return <section className="space-y-4 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Biblioteca de figurinhas</h2>
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>void refresh().catch(showError)}>Atualizar biblioteca</Button></div>
    <p className="text-sm text-muted-foreground">Configure o envio espontâneo nos padrões ou em Grupos e contatos. Figurinhas aprendidas precisam de aprovação e ficam na conversa de origem.</p>
    {data && <form className="grid gap-2 sm:grid-cols-2" onSubmit={event=>{
      event.preventDefault()
      if(!file)return
      const form=event.currentTarget
      void run(async()=>{
        const query=new URLSearchParams({name,category})
        await requestJson(endpoint+'/import?'+query,{method:'POST',headers:{'Content-Type':file.type},body:file})
        form.reset();setName('');setFile(undefined)
      })
    }}>
      <Input required value={name} maxLength={80} placeholder="Nome da figurinha" aria-label="Nome para importar" onChange={event=>setName(event.target.value)} />
      <select className="rounded border bg-background p-2 capitalize" aria-label="Categoria para importar" value={category} onChange={event=>setCategory(event.target.value)}>
        {data.categories.map(label=><option key={label}>{label}</option>)}</select>
      <Input required type="file" aria-label="Arquivo de figurinha" accept="image/webp,image/png,image/jpeg,image/gif,video/mp4,video/webm" onChange={event=>setFile(event.target.files?.[0])} />
      <Button disabled={busy || !file}>Importar figurinha</Button>
    </form>}
    {data && !data.entries.length && <p className="text-sm text-muted-foreground">A biblioteca está vazia.</p>}
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{data?.entries.map(item=><StickerEntry item={item} categories={data.categories} busy={busy}
      key={item.id} destination={item.scope?names[item.scope]:undefined} change={(row,action,name,category)=>void run(()=>requestJson(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:row.id,action,name,category})}))} />)}</div>
    {!!data?.issues.length && <details className="text-sm"><summary>Falhas recentes</summary><ul>{data.issues.map((issue,index)=><li key={index}>{new Date(issue.at).toLocaleString('pt-BR')} · {issue.reason}</li>)}</ul></details>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </section>
}

