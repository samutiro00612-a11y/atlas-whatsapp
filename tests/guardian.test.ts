import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { guardianBackoff } from "../src/guardian";

const root=resolve(import.meta.dir,"..");
const mod=(file:string)=>JSON.stringify(pathToFileURL(join(root,"src",file)).href);
async function fixture(run:(cwd:string)=>Promise<void>) {
  const parent=realpathSync(process.env.ATLAS_TEST_TEMP || tmpdir());
  const cwd=realpathSync(mkdtempSync(join(parent,"atlas-guardian-")));
  try { await run(cwd); } finally {
    if (dirname(cwd) === parent && cwd.startsWith(join(parent,"atlas-guardian-"))) rmSync(cwd,{recursive:true,force:true});
  }
}
async function child(cwd:string, code:string) {
  const p=Bun.spawn([process.execPath,"-e",code],{cwd,stdout:"pipe",stderr:"pipe"});
  const [status,stdout,stderr]=await Promise.all([p.exited,new Response(p.stdout).text(),new Response(p.stderr).text()]);
  if(status) throw new Error(stdout+"\n"+stderr);
  return stdout;
}

test("progressive delays are bounded",()=>{
  expect(guardianBackoff(0)).toBe(1500);
  expect(guardianBackoff(1)).toBe(3000);
  expect(guardianBackoff(20)).toBe(60000);
});

test("backs up and restores isolated files, verifies integrity and excludes secrets",async()=>{
  await fixture(async cwd=>{
    await child(cwd,[
      'import assert from "node:assert/strict"; import {mkdirSync,readFileSync,writeFileSync} from "node:fs";',
      'const b=await import('+mod("guardian-backup.ts")+');',
      'mkdirSync("data",{recursive:true}); mkdirSync("persona",{recursive:true});',
      'writeFileSync("config.yaml","botName: Antes\\n");writeFileSync("persona/soul.md","Tom original");',
      'writeFileSync(".env","TAVILY_API_KEY=secret-sentinel");writeFileSync("data/atlas-ai-keys.json",JSON.stringify({value:"secret-sentinel"}));',
      'const copy=b.createBackup(); const snap=b.verifyBackup(copy.id);',
      'assert(!JSON.stringify(snap).includes("secret-sentinel"));assert.equal(snap.files["persona/soul.md"].text,"Tom original");',
      'writeFileSync("config.yaml","botName: Depois\\n");writeFileSync("persona/soul.md","Novo tom");',
      'process.env.ATLAS_SUPERVISOR_ID="fixture";writeFileSync("data/guardian-restore.json",JSON.stringify({id:copy.id}));',
      'b.restorePendingBackup();assert.match(readFileSync("config.yaml","utf8"),/Antes/);assert.equal(readFileSync("persona/soul.md","utf8"),"Tom original");',
      'assert.match(readFileSync(".env","utf8"),/secret-sentinel/);assert(b.listBackups().length>=2);',
      'snap.files["persona/soul.md"].text="invalid";writeFileSync("data/guardian-backups/"+copy.id+".json",JSON.stringify(snap));assert.throws(()=>b.verifyBackup(copy.id));'
    ].join("\n"));
  });
},10000);

test("controlled 429, 503 and timeout do not leave tasks running",async()=>{
  await fixture(async cwd=>{
    await child(cwd,[
      'import assert from "node:assert/strict";',
      'const g=await import('+mod("guardian.ts")+');const a=await import('+mod("ai-policy.ts")+');',
      'for(const status of [429,503]) await assert.rejects(g.guardianTask("teste",()=>a.trackedRequest("fixture",async()=>{throw Object.assign(new Error("erro"),{status});})));',
      'await assert.rejects(g.guardianTask("teste",async()=>{await Bun.sleep(5);throw new DOMException("timeout","TimeoutError");}));',
      'await g.guardianTask("teste",async()=>42);const row=g.guardianMetrics().tasks.teste;',
      'assert.equal(row.active,0);assert.equal(row.failed,3);assert.equal(row.completed,1);assert(a.apiUsage().fixture.lastFailure);'
    ].join("\n"));
  });
},10000);

test("WhatsApp router regression: fresh append, notify, aliases and duplicate filtering",async()=>{
  await fixture(async cwd=>{
    await child(cwd,[
      'import assert from "node:assert/strict";',
      'const c=await import('+mod("config.ts")+');const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+');c.ensureRuntimeDirs();',
      'const phone="550000000001@s.whatsapp.net",lid="710000000001@lid",out=[];',
      'const cfg=c.loadConfig();Object.assign(cfg,{selfChatEnabled:true,minReplyDelayMs:0,maxReplyDelayMs:0});',
      'const a=new WhatsAppAgent(cfg,{geminiApiKey:""});Object.assign(a,{ownJid:lid,authenticatedOwnerJid:phone,ownLidHintJid:lid,connectedAtMs:Date.now()-40000,waConnectionState:"open",sock:{user:{id:lid},sendPresenceUpdate:async()=>{},sendMessage:async(_j,v)=>{out.push(v.text);return {key:{id:"reply"}}}}});',
      'const now=Math.floor(Date.now()/1000);const m=(id,jid=lid,t=now,fromMe=true)=>({key:{id,remoteJid:jid,fromMe},message:{conversation:"/help"},messageTimestamp:t});',
      'const route=(type,...messages)=>a.routeMessageUpsert({type,messages});',
      'route("append",m("old",lid,now-60),m("other","550000000002@s.whatsapp.net"),m("forged",lid,now,false));a.sentMessageIds.add("echo");route("append",m("echo"));',
      'route("append",m("new"),m("ms",lid,Date.now()),m("during-grace",lid,now-30));route("notify",m("new",phone),m("notify",phone));await Bun.sleep(250);assert.equal(out.length,4);assert(out.every(row=>row.includes("comandos")));'
    ].join("\n"));
  });
},10000);

test("supervisor refuses malformed configuration and restarts only its own failed child",async()=>{
  await fixture(async cwd=>{
    writeFileSync(join(cwd,"config.yaml"),"bad: [");
    mkdirSync(join(cwd,"src"));
    writeFileSync(join(cwd,"src","cli.ts"),
      'import {existsSync,writeFileSync} from "node:fs"; if(!existsSync("fake-child-ran")){writeFileSync("fake-child-ran","once");process.exit(17)} process.exit(0)');
    const run=async()=>{
      const p=Bun.spawn([process.execPath,join(root,"src","guardian-supervisor.ts")],{
        cwd,env:{...process.env,WEB_UI_PORT:"49387"},stdout:"pipe",stderr:"pipe"
      });
      await p.exited;
    };
    await run();
    expect(readFileSync(join(cwd,"data","guardian-events.jsonl"),"utf8")).toContain("configuração inválida");
    writeFileSync(join(cwd,"config.yaml"),"botName: Teste");
    await run();
    expect(readFileSync(join(cwd,"data","guardian-events.jsonl"),"utf8")).toContain("reinicialização após saída inesperada");
  });
},12000);

test("occupied port is left untouched by the supervisor",async()=>{
  const server=Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>new Response("fixture")});
  try {
    await fixture(async cwd=>{
      writeFileSync(join(cwd,"config.yaml"),"botName: Teste");
      const p=Bun.spawn([process.execPath,join(root,"src","guardian-supervisor.ts")],{
        cwd,env:{...process.env,WEB_UI_PORT:String(server.port)},stdout:"pipe",stderr:"pipe"
      });
      await p.exited;
      expect(readFileSync(join(cwd,"data","guardian-events.jsonl"),"utf8")).toContain("porta ocupada");
      expect(await (await fetch(server.url)).text()).toBe("fixture");
    });
  } finally { server.stop(true); }
},10000);

test("image queue recovers after a stalled request and progress failure does not block delivery",async()=>{
  await fixture(async cwd=>{
    await child(cwd,[
      'import assert from "node:assert/strict";',
      'const a=await import('+mod("imajinarium.ts")+');const s=await import('+mod("image-studio.ts")+');',
      'process.env.IMAJINARIUM_API_KEY="fixture"; let sends=0,calls=0;',
      'const original=AbortSignal.timeout.bind(AbortSignal);AbortSignal.timeout=(ms)=>original(ms===15000?40:ms);const keep=setInterval(()=>{},100);',
      'globalThis.fetch=async(url,options)=>{if(options?.method==="POST"){if(++calls===1)return new Promise(()=>{});return Response.json({id:"fixture",status:"succeeded",images:[{url:"https://example.com/studio.png"}]});}return new Response(Uint8Array.of(137,80,78,71),{headers:{"content-type":"image/png"}});};',
      'const first=a.generateImage("teste","stall");const next=s.runImageStudio("teste","next",{allowed:()=>true,open:async()=>{throw new Error("edit");},edit:async()=>{},sendImage:async()=>{sends++},sendError:async()=>{}});',
      'await assert.rejects(first);await next;clearInterval(keep);assert.equal(sends,1);assert.equal(a.imageQueueSnapshot().admitted,0);'
    ].join("\n"));
  });
},10000);

test("bounded search and AI fallbacks, local style, memory, reminders and sticker bytes",async()=>{
  await fixture(async cwd=>{
    await child(cwd,[
      'import assert from "node:assert/strict";import {mkdirSync,writeFileSync} from "node:fs";',
      'const c=await import('+mod("config.ts")+'); const ai=await import('+mod("ai-providers.ts")+');const web=await import('+mod("atlas-search.ts")+');const personality=await import('+mod("personality-learning.ts")+');const storage=await import('+mod("storage.ts")+');const r=await import('+mod("reminders.ts")+');const groups=await import('+mod("group-commands.ts")+');c.ensureRuntimeDirs();',
      'process.env.GEMINI_API_KEY="fixture-key";process.env.OPENROUTER_API_KEY="fixture-key";process.env.ATLAS_SEARXNG_URL="http://127.0.0.1:9998";delete process.env.ATLAS_TAVILY_FREE;',
      'ai.saveProviderSettings({id:"Gemini",enabled:true,freeAccount:true});ai.saveProviderSettings({id:"OpenRouter",enabled:true,model:"openrouter/free"});',
      'globalThis.fetch=async(input)=>{const url=new URL(String(input)); if(url.hostname==="127.0.0.1")return new Response(null,{status:429});if(url.hostname==="pt.wikipedia.org")return Response.json({query:{search:[{title:"Bun",pageid:10,snippet:"Runtime"}]}});if(url.pathname.endsWith("/models"))return Response.json({data:[{id:"openrouter/free"}]});return Response.json({choices:[{message:{content:"Fallback"}}]});};',
      'assert.match(await web.runSearch({mode:"web",query:"Bun"},()=>{}),/Wikipédia/);assert.equal(await ai.routeText({text:"teste"},async()=>{throw Error("HTTP 503")}),"Fallback");',
      'const p=personality.importStyle("Usuário: Olá\\nAssistente: Opa 😄","text");personality.updateStyle({action:"apply",id:p.draft.id});assert.match(personality.communicationStyle(),/emoji/i);',
      'storage.appendMemoryLocal("fixture",{fact:"Fruta jabuticaba",source:"teste",confidence:1});assert(storage.searchMemoryLocal("fixture","jabuticaba",3).length);',
      'const rem=r.addReminder({ownerJid:"fixture",text:"teste",dueAtISO:new Date(Date.now()+10000).toISOString()});assert(r.listReminders("fixture").some(x=>x.id===rem.id));',
      'const sticker=await groups.imageToSticker(Buffer.concat([Buffer.from("P6\\n2 2\\n255\\n"),Buffer.alloc(12,160)]));assert.equal(sticker.subarray(8,12).toString(),"WEBP");'
    ].join("\n"));
  });
},15000);

test("Guardian routes and reconnect coalescing with isolated runtime",async()=>{
  await fixture(async cwd=>{
    await child(cwd,[
      'import assert from "node:assert/strict";',
      'const c=await import('+mod("config.ts")+'); const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+');c.ensureRuntimeDirs();',
      'const config=c.loadConfig(); const a=new WhatsAppAgent(config,{geminiApiKey:""}); let connections=0;a.start=async()=>{connections++;a.waConnectionState="open"};',
      'a.waConnectionState="close";a.queueReconnect(a.waSocketGeneration,408);a.queueReconnect(a.waSocketGeneration,408);await Bun.sleep(1600);assert.equal(connections,1);',
      'process.env.WEB_UI_PORT="0"; const {startControlServer}=await import('+mod("web/control-server.ts")+');const server=startControlServer(a);',
      'const request=(action,origin)=>server.fetch(new Request("http://localhost/api/guardian",{method:action?"POST":"GET",headers:{"content-type":"application/json",...(origin?{Origin:origin}:{})},body:action?JSON.stringify(action):undefined}));',
      'try{assert.equal((await request()).status,200);assert.equal((await request({action:"restore",id:"fake"})).status,400);assert.equal((await request({action:"pause",paused:true},"https://example.org")).status,403);',
      'assert.equal((await request({action:"pause",paused:true})).status,200);assert((await (await request()).json()).paused);assert.equal((await request({action:"backup"})).status,201);}finally{server.stop(true)}'
    ].join("\n"));
  });
},10000);

test("Control Center persists policies and directory, isolates conversations and records routing", async () => {
  await fixture(async cwd => {
    await child(cwd, [
      'import assert from "node:assert/strict";',
      'const c=await import('+mod("config.ts")+'); const d=await import('+mod("control-center.ts")+'); const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+'); c.ensureRuntimeDirs();',
      'const group="550000000001-123@g.us", other="550000000002-345@g.us", contact="550000000010@s.whatsapp.net", sent=[];',
      'const config=c.loadConfig(); Object.assign(config,{startupGraceSeconds:0,allowedGroupJids:[group],conversationDefaults:{images:false},conversationPolicies:{[group]:{images:true,replyMode:"commands",dailyLimit:2,instructions:"Manual próprio"}}}); c.saveConfig(config);',
      'assert.equal(c.loadConfig().conversationPolicies[group].instructions,"Manual próprio"); assert.equal(c.loadConfig().conversationDefaults.images,false);',
      'const a=new WhatsAppAgent(c.loadConfig(),{geminiApiKey:""}); Object.assign(a,{waConnectionState:"open",sock:{user:{id:contact},groupFetchAllParticipating:async()=>({group:{id:group,subject:"Equipe",size:12},other:{id:other,subject:"Outro",size:3}}),groupMetadata:async()=>({participants:[]}),profilePictureUrl:async()=>undefined,sendMessage:async(jid,body)=>{sent.push({jid,body});return {key:{id:"reply"+sent.length}}}}});',
      'const dir=await a.getDirectory(true); assert.equal(dir.rows.find(r=>r.jid===group).name,"Equipe"); assert.equal(dir.rows.find(r=>r.jid===group).participants,12); assert.equal(dir.rows.find(r=>r.jid===other).allowed,false); assert.equal(d.readDirectory().rows.length,2);',
      'const inbound=(jid,text,id,fromMe=false)=>a.handleMessage({key:{id,remoteJid:jid,participant:contact,fromMe},message:{conversation:text},messageTimestamp:Math.floor(Date.now()/1000)});',
      'await inbound(other,"!ping","deny"); await inbound(group,"Atlas, oi","mode"); await inbound(group,"!ping","one",true); await inbound(group,"!ping","two"); await inbound(group,"!ping","three");',
      'assert.equal(sent.length,2); assert(sent.every(x=>x.jid===group&&x.body.text.includes("Pong"))); assert(d.readDecisions(other).some(x=>x.reason.includes("fora"))); const decisions=d.readDecisions(group); assert(decisions.some(x=>x.reason.includes("Limite"))); assert(decisions.some(x=>x.reason.includes("exige comando")));',
      'process.env.WEB_UI_PORT="0"; const {startControlServer}=await import('+mod("web/control-server.ts")+'); const server=startControlServer(a);',
      'try { const get=path=>server.fetch(new Request("http://localhost/api/"+path)); assert.equal((await get("directory")).status,200); assert.equal((await get("directory/details?jid=invalid")).status,400); const details=await (await get("directory/details?jid="+encodeURIComponent(group))).json(); assert.equal(details.effective.images,true); assert.equal(details.effective.instructions,"Manual próprio"); assert.equal((await a.getDirectoryDetails(other)).effective.images,false); } finally { server.stop(true); }'
    ].join("\n"));
  });
}, 10000);

test("Personality Center imports WhatsApp locally, versions instructions and keeps the prompt during fallback", async () => {
  await fixture(async cwd => {
    await child(cwd, [
      'import assert from "node:assert/strict"; import {readdirSync,readFileSync} from "node:fs";',
      'const c=await import('+mod("config.ts")+'); const p=await import('+mod("personality-learning.ts")+'); const ai=await import('+mod("ai-providers.ts")+'); const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+'); c.ensureRuntimeDirs();',
      'const group="550000000018-321@g.us", other="550000000019-321@g.us";',
      'const txt="01/12/2026 12:01 - Ana: segredo EXPOR-42\\ncontinuação\\n[01/12/2026, 12:02:03] Bia: Oxente, bora, exemplo 😄\\n02/12/26, 12:00 - Ana: oi\\n02/12/26, 12:01 - Bia: <Mídia oculta>";',
      'const preview=p.inspectWhatsAppStyle(txt); assert.deepEqual(preview.participants.map(({name,count})=>({name,count})),[{name:"Ana",count:2},{name:"Bia",count:1}]); assert.equal(preview.lastDate,"2026-12-02");',
      'let state=p.importStyle(txt,"text",false,group,"Bia"); assert.equal(state.draft.counts.assistants,1); assert(!p.communicationStyle(group).includes("Use expressões regionais"));',
      'state=p.updateStyle({action:"manual",text:"MANUAL-321"},group,"Manual anterior"); assert(p.communicationStyle(group,"",state.draft).includes("MANUAL-321")); assert(!p.communicationStyle(group).includes("MANUAL-321"));',
      'state=p.updateStyle({action:"apply",id:state.draft.id},group,"Manual anterior"); assert.match(p.communicationStyle(group),/MANUAL-321/); assert.doesNotMatch(p.communicationStyle(other),/MANUAL-321|Use expressões regionais/);',
      'const old=state.versions[0].id; state=p.updateStyle({action:"restore",id:old},group); assert.match(p.communicationStyle(group),/Manual anterior/); assert.doesNotMatch(p.communicationStyle(group),/MANUAL-321/);',
      'const restored=state.versions.find(v=>v.manual==="MANUAL-321"); p.updateStyle({action:"restore",id:restored.id},group); p.updateStyle({action:"learning",enabled:true},group);',
      'process.env.GEMINI_API_KEY="fixture";process.env.OPENROUTER_API_KEY="fixture";ai.saveProviderSettings({id:"Gemini",enabled:false});ai.saveProviderSettings({id:"OpenRouter",enabled:true,model:"openrouter/free"});',
      'let system=""; globalThis.fetch=async(input,opt)=>{const url=new URL(String(input)); if(url.pathname.endsWith("/models"))return Response.json({data:[{id:"openrouter/free"}]}); const body=JSON.parse(opt.body); system=body.messages.find(m=>m.role==="system").content; return Response.json({choices:[{message:{content:system.includes("MANUAL-321")?"Estilo aplicado":"Sem estilo"}}]});};',
      'const config=c.loadConfig();config.allowedGroupJids=[group]; const a=new WhatsAppAgent(config,{geminiApiKey:"fixture"}); const result=await a.simulatePersonality("Olá",group); assert.equal(result.reply,"Estilo aplicado"); assert.match(system,/MANUAL-321/); assert.doesNotMatch(system,/EXPOR-42/); assert.equal(p.getStyleState(group).future.assistants,0);',
      'p.updateStyle({action:"rate",id:result.receipt,rating:"like"},group); assert.equal(p.getStyleState(group).ratings.like,1); assert.equal(p.getStyleState(other).receipts.length,0);',
      'const sent=[]; Object.assign(a,{waConnectionState:"open",sock:{groupMetadata:async()=>({participants:[]}),sendMessage:async(jid,body)=>{sent.push({jid,text:body.text});return {key:{id:"ack"}}}}}); await a.handleMessage({key:{id:"inbound",remoteJid:group,participant:"550000000001@s.whatsapp.net",fromMe:false},message:{conversation:"!atlas Olá"},messageTimestamp:Math.floor(Date.now()/1000)}); assert.deepEqual(sent,[{jid:group,text:"Estilo aplicado"}]); assert.equal(p.getStyleState(group).future.assistants,1); ai.saveProviderSettings({id:"Gemini",enabled:true,freeAccount:true}); let attempted=0; const fallback=await ai.routeText({text:"Olá",systemInstruction:p.communicationStyle(group)},async()=>{attempted++;throw Error("HTTP 503")}); assert.equal(attempted,1); assert.equal(fallback,"Estilo aplicado"); const saved=readdirSync("data").filter(x=>x.startsWith("atlas-communication-style")).map(x=>readFileSync("data/"+x,"utf8")).join(""); assert.doesNotMatch(saved,/EXPOR-42|continuação|"Ana"|"Bia"/);',
      'process.env.WEB_UI_PORT="0"; const {startControlServer}=await import('+mod("web/control-server.ts")+'); const server=startControlServer(a); try { assert.equal((await server.fetch(new Request("http://localhost/api/persona/learning?jid="+encodeURIComponent(other)))).status,403); } finally { server.stop(true); }'
    ].join("\n"));
  });
}, 10000);

test("WhatsApp style import detects TXT and selects multiple human contributors over HTTP", async () => {
  await fixture(async cwd => {
    await child(cwd, [
      'import assert from "node:assert/strict";',
      'const c=await import('+mod("config.ts")+'); const p=await import('+mod("personality-learning.ts")+'); const s=await import('+mod("storage.ts")+'); const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+'); c.ensureRuntimeDirs();',
      'const jid="550000000033-111@g.us";const cfg=c.loadConfig();cfg.allowedGroupJids=[jid]; const agent=new WhatsAppAgent(cfg,{geminiApiKey:""});',
      'const human="550000000021@s.whatsapp.net";s.appendChatHistory({chatJid:jid,senderJid:human,timestampISO:"2026-12-01T15:02:02.000Z",role:"outgoing",text:"Resposta enviada pelo bot em nome do dono"});s.appendChatHistory({chatJid:jid,senderJid:human,timestampISO:"2026-12-01T15:03:02.000Z",role:"outgoing",manualOutbound:true,text:"Bora, oxente!"});',
      'p.updateStyle({action:"manual",text:"MANUAL CONTINUA"},jid);let st=p.getStyleState(jid);p.updateStyle({action:"apply",id:st.draft.id},jid);p.updateStyle({action:"manual",text:"MANUAL PENDENTE"},jid);',
      'const txt=["\\uFEFF01/12/2026 12:00 - As mensagens e chamadas são protegidas com a criptografia de ponta a ponta.","01/12/2026 12:01 - Bia: haha conta aí","01/12/2026 12:02 - Sam: Resposta enviada pelo bot em nome do dono","01/12/2026 12:03 - Sam: Bora, oxente!","01/12/2026 12:04 - Atlas: só que não","01/12/2026 12:05 - Bia: Mensagem apagada","01/12/2026 12:06 - Fê: <Mídia oculta>","[01/12/2026, 12:07:05] Bia: vc tá de boa?"].join("\\n");',
      'process.env.WEB_UI_PORT="0";const {startControlServer}=await import('+mod("web/control-server.ts")+'); const srv=startControlServer(agent);',
      'const api=(params,headers={})=>srv.fetch(new Request("http://localhost/api/persona/learning/import?format=text&authorized=1&jid="+encodeURIComponent(jid)+params,{method:"POST",body:txt,headers}));',
      'try{const res=await api("&inspect=1"); assert.equal(res.status,200); const info=await res.json(); assert.equal(info.format,"whatsapp");assert.equal(info.count,3); assert.equal(info.skipped,5); assert.equal(info.participants.find(x=>x.name==="Atlas").bot,true);assert.equal(info.participants.find(x=>x.name==="Sam").excluded,1);assert.equal(info.participants.find(x=>x.name==="Fê").count,0);',
      'assert.equal((await api("",{"x-atlas-style-participants":"2"})).status,400); const response=await api("",{"x-atlas-style-participants":"0,1"});assert.equal(response.status,200);const result=await response.json();assert.equal(result.manual,"MANUAL CONTINUA");assert.equal(result.draft.manual,"MANUAL PENDENTE");assert.equal(result.draft.counts.assistants,3);assert.equal(result.draft.counts.hits.sarcasm,undefined);assert.equal(result.draft.counts.hits.regional,1); }finally{srv.stop(true)}'
    ].join("\n"));
  });
}, 10000);

test("Atlas Vision reuses authorized media, isolates group participants and excludes paid or text-only models", async () => {
  await fixture(async cwd => {
    const canvas = JSON.stringify(pathToFileURL(join(root,"scripts","vision-local","node_modules","@napi-rs","canvas","index.js")).href);
    await child(cwd, [
      'import assert from "node:assert/strict";',
      'const c=await import('+mod("config.ts")+'); const v=await import('+mod("atlas-vision.ts")+'); const ai=await import('+mod("ai-providers.ts")+'); const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+'); c.ensureRuntimeDirs();',
      'const {createCanvas}=await import('+canvas+'); const canvas=createCanvas(620,140); const draw=canvas.getContext("2d"); draw.fillStyle="#fff"; draw.fillRect(0,0,620,140);draw.fillStyle="#111";draw.font="bold 42px Arial";draw.fillText("ATLAS VISION 2026",20,94);const media={kind:"image",mimeType:"image/png",bytes:canvas.toBuffer("image/png")};',
      'const group="550000000110-1@g.us", outsider="550000000111-1@g.us", first="550000000112@s.whatsapp.net", second="550000000113@s.whatsapp.net";const cfg=c.loadConfig(); Object.assign(cfg,{allowedGroupJids:[group],conversationPolicies:{[group]:{vision:true}},minReplyDelayMs:0,maxReplyDelayMs:0,startupGraceSeconds:0});',
      'const a=new WhatsAppAgent(cfg,{geminiApiKey:""});const sent=[],downloads=[];Object.assign(a,{waConnectionState:"open",sock:{groupMetadata:async()=>({participants:[]}),sendPresenceUpdate:async()=>{},sendMessage:async(jid,data)=>{sent.push({jid,text:data.text});return {key:{id:String(sent.length)}}}},extractMedia:async raw=>{if(!raw.message?.imageMessage)return;downloads.push(raw.key.id);return media;}});',
      'const input=(jid,participant,id,message)=>a.handleMessage({key:{remoteJid:jid,participant,id,fromMe:false},message,messageTimestamp:Math.floor(Date.now()/1000)});',
      'await input(outsider,first,"denied",{imageMessage:{caption:"!ler"}});assert.deepEqual(downloads,[]);assert.deepEqual(sent,[]);',
      'await input(group,first,"photo",{imageMessage:{caption:"!ler"}});assert.match(sent.at(-1).text,/ATLAS VISION 2026/);',
      'await input(group,second,"isolated",{conversation:"!ler"});assert.match(sent.at(-1).text,/Envie uma mídia/);',
      'await input(group,second,"quote",{extendedTextMessage:{text:"!ler",contextInfo:{stanzaId:"q1",participant:first,quotedMessage:{imageMessage:{}}}}});assert.match(sent.at(-1).text,/ATLAS VISION 2026/);assert.deepEqual(downloads,["photo","q1"]); await input(group,first,"follow",{conversation:"!ler"}); assert.match(sent.at(-1).text,/ATLAS VISION 2026/); const clock=Date.now; v.rememberMedia("expires",media); try{Date.now=()=>clock()+9*60000;assert.equal(v.hasRememberedMedia("expires"),false);}finally{Date.now=clock;}',
      'await input(group,first,"cancel",{conversation:"!cancelar-midia"}); await input(group,first,"cleared",{conversation:"!ler"});assert.match(sent.at(-1).text,/Envie uma mídia/);assert.equal(v.mediaStatus().active,0);',
      'process.env.GEMINI_API_KEY="fixture";process.env.OPENROUTER_API_KEY="fixture";ai.saveProviderSettings({id:"Gemini",enabled:true,freeAccount:true});ai.saveProviderSettings({id:"OpenRouter",enabled:true});',
      'const attempts=[];const candidate=(id,modalities,prompt)=>({id,pricing:{prompt,completion:"0"},architecture:{input_modalities:modalities,output_modalities:["text"]}});',
      'globalThis.fetch=async (url,options)=>String(url).endsWith("/models")?Response.json({data:[candidate("text:free",["text"],"0"),candidate("paid:free",["text","image"],"1"),candidate("image:free",["text","image"],"0")]}):(()=>{const payload=JSON.parse(options.body); attempts.push(payload.model);assert.equal(payload.messages[0].content,"MANUAL");assert.match(payload.messages[1].content[1].image_url.url,/^data:image\\/png;base64,/);return Response.json({choices:[{message:{content:"Meme interpretado"}}]});})();',
      'const request={text:"Explique o meme",systemInstruction:"MANUAL",mimeType:"image/png",data:media.bytes.toString("base64")}; const result=await ai.routeVision(request,async()=>{throw Error("HTTP 503")}); assert.equal(result.text,"Meme interpretado");assert.deepEqual(attempts,["image:free"]); await assert.rejects(ai.routeVision(request,undefined,false));assert.equal(attempts.length,1);',
      'process.env.WEB_UI_PORT="0";const {startControlServer}=await import('+mod("web/control-server.ts")+');const server=startControlServer(a);try{const status=await server.fetch(new Request("http://localhost/api/multimedia"));assert.equal(status.status,200);assert((await status.json()).ocr.available);}finally{server.stop(true)}'
    ].join("\n"));
  });
}, 40000);

test("Atlas Natural recognizes examples, keeps commands and formats WhatsApp text", async () => {
  const n = await import("../src/atlas-natural");
  const studio = await import("../src/message-studio");
  const examples = [
    ["Atlas faz uma imagem de um cachorro andando de moto.","img",{}],
    ["Atlas pesquisa quanto custa um PS5.","preco",{}],
    ["Atlas resolve isso aqui.","resolver",{media:"image"}],
    ["Oq esse cara falou?","transcrever",{media:"audio"}],
    ["Faz uma figurinha disso.","figurinha",{media:"image"}],
    ["Resume oq aconteceu hj no grupo.","resumo",{group:true}],
    ["Me lembra de estudar amanhã às 8h.","lembrete",{}],
    ["Cancela isso aí.","cancelar",{active:true}],
    ["Atlas tu é burro.","atlas",{}],
    ["Agora deixa ele vermelho.","edicao",{imageRecent:true}],
    ["Oxente, que coisa, viu!","atlas",{}],
    ["Será que ele vai fazer uma figurinha?","atlas",{}],
    ["Lê este site para mim: https://example.org","site",{}]
  ] as const;
  for (const [input,name,context] of examples) {
    expect(n.naturalIntent(n.directAddress(input,"Atlas") ?? input,{ group:false,self:true,...context }).name).toBe(name);
  }
  expect(n.naturalIntent("Pesquisa quanto custa um PS5.",{group:false,self:true}).input).toBe("PS5");
  expect(n.semanticChoice('{"intent":"lembrete"}',"image")).toBeUndefined();
  expect(n.semanticChoice('{"intent":"resolver"}',"image")).toBe("resolver");
  const menu=n.naturalHelp({vision:false,search:false,images:false},false,true,false,false);
  expect(menu.match(/^![a-z]+/gmu)).toEqual(["!atlas","!help","!ping","!cancelar"]);
  expect(menu).not.toContain("quanto custa");
  expect(studio.formatWhatsApp("# Explicação\n**Resultado**\n| Nome | Valor |\n|---|---|\n| Item | 10 |\n[fonte](https://example.org)"))
    .toBe("*Explicação*\n*Resultado*\n• Nome — Valor\n\n• Item — 10\nfonte — https://example.org");
});

test("Natural routes called group requests and keeps cancellation and tools scoped", async () => {
  await fixture(async cwd => {
    await child(cwd, [
      'import assert from "node:assert/strict";',
      'const c=await import('+mod("config.ts")+'); const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+');c.ensureRuntimeDirs();',
      'const group="550000000019-55@g.us", denied="550000000018-77@g.us", sender="550000000025@s.whatsapp.net", other="550000000026@s.whatsapp.net"; const cfg=c.loadConfig();Object.assign(cfg,{allowedGroupJids:[group],conversationPolicies:{[group]:{vision:true,voice:true}},startupGraceSeconds:0});',
      'const a=new WhatsAppAgent(cfg,{geminiApiKey:""});const results=[];Object.assign(a,{sock:{groupMetadata:async()=>({participants:[]})},handleGroupCommand:async(command)=>results.push(command.name+":"+command.input),handleVision:async(_context,_raw,text)=>{if(text.startsWith("!")){results.push(text);return true;}return false;},sendReplies:async(_jid,texts)=>results.push(...texts)});',
      'const input=(jid,person,id,text,quotedMessage)=>a.handleMessage({key:{id,remoteJid:jid,participant:person,fromMe:false},message:quotedMessage?{extendedTextMessage:{text,contextInfo:{stanzaId:"old",participant:person,quotedMessage}}}:{conversation:text},messageTimestamp:Math.floor(Date.now()/1000)});',
      'await input(denied,sender,"blocked","Atlas faz uma imagem de um cachorro andando de moto."); await input(group,sender,"neighbor","faz uma imagem de um cachorro andando de moto."); assert.deepEqual(results,[]);',
      'await input(group,sender,"price","Atlas pesquisa quanto custa um PS5.");await input(group,sender,"banter","Atlas tu é burro.");await input(group,sender,"audio","Atlas oq esse cara falou?",{audioMessage:{}});assert.deepEqual(results.splice(0),["preco:PS5","atlas:tu é burro.","!transcrever oq esse cara falou?"]);',
      'const work={cancelled:false};a.naturalJobs.set(a.naturalScope({key:{remoteJid:group,participant:sender}}),work);await input(group,other,"no","!cancelar");assert.equal(work.cancelled,false);await input(group,sender,"yes","!cancelar");assert.equal(work.cancelled,true);',
      'await input(group,sender,"owner","Atlas me lembra de estudar amanhã às 8h.");assert(results.some(text=>text.includes("proprietário")));',
      'await input(group,sender,"help","!help");assert(results.some(text=>text.includes("comandos principais")));'
    ].join("\n"));
  });
}, 10000);

test("Business identity isolates the old session, controls roles and keeps personality parity", async () => {
  await fixture(async cwd => {
    await child(cwd, [
      'import assert from "node:assert/strict";import {mkdirSync,writeFileSync,existsSync} from "node:fs";',
      'const owner="5500000000111",bot="5500000000222",admin="5500900010000",user="5500900010001",stranger="5500900010002",pn=n=>n+"@s.whatsapp.net",group="550000000001-22@g.us",otherGroup="550000000002-22@g.us";mkdirSync("data",{recursive:true});writeFileSync("data/atlas-identity.json",JSON.stringify({mode:"business",owner,bot,administrators:[admin]}));',
      'const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+');const c=await import('+mod("config.ts")+');const p=await import('+mod("personality-learning.ts")+');const store=await import('+mod("storage.ts")+');const {guardianPaused}=await import('+mod("guardian.ts")+');',
      'c.ensureRuntimeDirs();assert.match(c.AUTH_DIR,/wa_auth_business$/);assert.match(c.CHAT_DIR,/chats-business$/);assert(!existsSync("wa_auth"));',
      'const cfg=c.loadConfig();Object.assign(cfg,{allowedGroupJids:[group,otherGroup],autoReplyDirectJids:[pn(user)],directChatMode:"allowlist",minReplyDelayMs:0,maxReplyDelayMs:0,startupGraceSeconds:0,selfChatEnabled:false});',
      'const agent=new WhatsAppAgent(cfg,{geminiApiKey:""}),sent=[],jobs=[];Object.assign(agent,{ownJid:pn(bot),authenticatedOwnerJid:pn(bot),verifiedBusiness:true,waConnectionState:"open",gemini:{generate:async options=>{jobs.push(options);return "Uma resposta natural."}},sock:{user:{id:pn(bot)},sendPresenceUpdate:async()=>{},sendMessage:async(jid,data)=>{sent.push({jid,text:data.text});return {key:{id:"ack"}}},groupMetadata:async()=>({participants:[]})}});',
      'assert.equal(agent.getOwnerJid(),pn(owner));assert.equal(agent.identityRole(pn(owner)),"owner");assert.equal(agent.identityRole(pn(admin)),"administrator");assert.equal(agent.identityRole(pn(bot)),"user");assert.equal(agent.identityRole(group),"user");assert.equal(agent.identityRole(owner+"@lid"),"user");',
      'const input=(jid,text,id,opts={})=>agent.handleMessage({key:{id,remoteJid:jid,fromMe:opts.fromMe??false,participant:opts.participant},pushName:opts.pushName,message:opts.mention?{extendedTextMessage:{text,contextInfo:{mentionedJid:[opts.mention]}}}:{conversation:text},messageTimestamp:Math.floor(Date.now()/1000)});',
      'await input(pn(stranger),"!pausar","stranger",{pushName:"Proprietário"});await input(otherGroup,"!pausar","groupadmin",{participant:pn(admin)});assert.equal(guardianPaused(),false);await input(pn(admin),"!pausar","admin");assert.equal(guardianPaused(),true);await input(pn(owner),"!retomar","owner");assert.equal(guardianPaused(),false);const before=sent.length;await input(pn(owner),"!ping","echo",{fromMe:true});assert.equal(sent.length,before);',
      'await input(pn(user),"Olá","private");assert(sent.some(x=>x.jid===pn(user)&&x.text.includes("natural")));',
      'const draft=p.updateStyle({action:"manual",text:"MANUAL ALFA"},group).draft;p.updateStyle({action:"apply",id:draft.id},group);store.appendChatHistory({chatJid:group,senderJid:pn(bot),timestampISO:new Date().toISOString(),role:"outgoing",text:"PIADA VELHA"});',
      'const first=await agent.simulatePersonality("Como vai?",group);await input(group,"!atlas Como vai?","parity",{participant:pn(user)});assert.deepEqual(jobs.at(-1),jobs.at(-2));assert.match(jobs.at(-1).systemInstruction,/MANUAL ALFA/);assert.doesNotMatch(JSON.stringify(jobs.at(-1)),/PIADA VELHA/);',
      'const second=p.updateStyle({action:"manual",text:"MANUAL BETA"},group).draft;p.updateStyle({action:"apply",id:second.id},group);const fresh=await agent.simulatePersonality("Como vai?",group);assert.notEqual(fresh.personalityVersion,first.personalityVersion);assert.match(jobs.at(-1).systemInstruction,/MANUAL BETA/);',
      'const parsed=await agent.parseIncoming({key:{remoteJid:group,participant:pn(user)},message:{extendedTextMessage:{text:"Olá",contextInfo:{mentionedJid:[pn(bot)]}}}});assert.equal(parsed.mentionedMe,true);const refs=agent.messageReferences({key:{remoteJid:group,participant:pn(user)},pushName:"Duda",message:{extendedTextMessage:{contextInfo:{mentionedJid:[pn(bot),pn(stranger)],participant:pn(bot),quotedMessage:{conversation:"Oi @123456789, falávamos da prova"}}}}},group).join(" ");assert.match(refs,/Menções: Atlas, participante não identificado/);assert.match(refs,/Quem enviou a mensagem: Duda/);assert.match(refs,/Mensagem citada de Atlas/);assert.doesNotMatch(refs,/@123456789|@s\.whatsapp\.net/);const remoteRefs=agent.messageReferences({key:{remoteJid:group},message:{extendedTextMessage:{contextInfo:{remoteJid:otherGroup,quotedMessage:{conversation:"FORA DO GRUPO"}}}}},group).join(" ");assert.doesNotMatch(remoteRefs,/FORA DO GRUPO/);',
      'process.env.WEB_UI_PORT="0";process.env.ATLAS_CONTROL_CODE="fixture-code-atlas-identity-32";const {startControlServer}=await import('+mod("web/control-server.ts")+');const srv=startControlServer(agent);try{const req=(route,init)=>srv.fetch(new Request("http://localhost/api/"+route,init));assert.equal((await req("identity")).status,403);assert.equal((await req("memory")).status,403);const login=await req("control/access",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:process.env.ATLAS_CONTROL_CODE})});assert.equal(login.status,200);const cookie=login.headers.get("set-cookie").split(";")[0];assert.equal((await req("status",{headers:{cookie}})).status,200);assert.equal((await req("identity",{method:"POST",headers:{cookie,"content-type":"application/json"},body:JSON.stringify({mode:"business",administrators:[stranger]})})).status,200);assert.equal(agent.identityRole(pn(admin)),"user");assert.equal(agent.identityRole(pn(stranger)),"administrator");}finally{srv.stop(true)}'
    ].join("\n"));
  });
}, 15000);

test("Conversation language keeps casual intent and hides WhatsApp identifiers", async () => {
  const language = await import("../src/conversation-language");
  expect(language.normalizeCasual("pi tudo vem")).toBe("Oi, tudo bem?");
  expect(language.normalizeCasual("Me explica o número pi")).toBe("Me explica o número pi");
  expect(language.hideWhatsAppIds("Oi, @123456789 e 12345678:4@s.whatsapp.net do grupo 123456789-12@g.us")).toBe("Oi, participante e participante do grupo participante");
  expect(language.readableParticipant("+55 77 99999-9999")).toBeUndefined();
  expect(language.readableParticipant("Duda")).toBe("Duda");
});

test("Atlas Stickers converts real media and uses the existing WhatsApp route and panel", async () => {
  await fixture(async cwd => {
    await child(cwd, [
      'import assert from "node:assert/strict"; import {readdirSync,readFileSync} from "node:fs"; import {tmpdir} from "node:os";',
      'const c=await import('+mod("config.ts")+');c.ensureRuntimeDirs();',
      'const s=await import('+mod("atlas-stickers.ts")+'); const f=await import('+mod("stickers/ffmpeg.ts")+');const webp=await import('+mod("stickers/webp.ts")+');const sound=await import('+mod("stickers/sound-sticker.ts")+');',
      'const before=readdirSync(tmpdir()).filter(x=>x.startsWith("figurinha-som-"));',
      'const {video,photo,gif}=await f.withTempDir(async dir=>{const mp4=dir+"/teste.mp4",png=dir+"/teste.png",gif=dir+"/teste.gif";await f.ffmpeg(["-loglevel","error","-f","lavfi","-i","testsrc2=s=128x128:r=12","-f","lavfi","-i","sine=frequency=700","-t","1","-c:v","libx264","-c:a","aac",mp4]);await f.ffmpeg(["-loglevel","error","-i",mp4,"-frames:v","1","-threads","1",png]);await f.ffmpeg(["-loglevel","error","-i",mp4,"-an",gif]);return {video:readFileSync(mp4),photo:readFileSync(png),gif:readFileSync(gif)};});',
      'assert.equal(s.naturalSticker("faz uma figurinha com som."),"som");assert.equal(s.naturalSticker("converte essa figurinha em imagem"),"foto");assert.equal(s.naturalSticker("transforma isso em GIF"),"gif");assert.equal(s.stickerOperation("fig"),"figurinha");',
      'const visual=await s.convertSticker("figurinha","",{kind:"image",bytes:photo}); assert.equal(webp.inspectWebp(visual.sticker).animated,false);',
      'const animated=await s.convertSticker("figurinha","",{kind:"document",mimeType:"image/gif",bytes:gif});assert(webp.inspectWebp(animated.sticker).animated);',
      'const audioVisual=await s.convertSticker("som","",{kind:"video",bytes:video});assert(webp.inspectWebp(audioVisual.sticker).animated);assert.equal(audioVisual.audio.subarray(0,4).toString(),"OggS"); const withSeparateAudio=await s.convertSticker("som","",{kind:"image",bytes:photo},audioVisual.audio);assert(webp.inspectWebp(withSeparateAudio.sticker).animated);assert.deepEqual(withSeparateAudio.audio,audioVisual.audio);',
      'const renamed=await s.convertSticker("roubar","Bahia | Atlas",{kind:"sticker",bytes:audioVisual.sticker},audioVisual.audio);assert.equal(webp.readStickerMetadata(renamed.sticker)["sticker-pack-name"],"Bahia");assert.deepEqual(renamed.audio,audioVisual.audio);',
      'const frame=await s.convertSticker("foto","",{kind:"sticker",bytes:animated.sticker});assert.equal(frame.image[0],255);const out=await s.convertSticker("video","",{kind:"sticker",bytes:audioVisual.sticker},audioVisual.audio);assert.equal(out.video.subarray(4,8).toString(),"ftyp");assert.equal(out.gifPlayback,false);',
      'const noAudio=await s.convertSticker("gif","",{kind:"video",bytes:video});assert.equal(noAudio.gifPlayback,true);',
      'const task=s.queueSticker("job","scope",signal=>f.withTempDir(async ()=>{await new Promise(resolve=>setTimeout(resolve,100));signal.throwIfAborted();}));assert.equal(s.cancelSticker("other"),false);assert.equal(s.cancelSticker("scope"),true);await task;assert.deepEqual(readdirSync(tmpdir()).filter(x=>x.startsWith("figurinha-som-")),before);',
      'const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+');const cfg=c.loadConfig();const group="550000000019-55@g.us", muted="550000000019-56@g.us";Object.assign(cfg,{allowedGroupJids:[group,muted],conversationPolicies:{[muted]:{stickers:false}},startupGraceSeconds:0});const a=new WhatsAppAgent(cfg,{geminiApiKey:""});const sent=[];let relayed;const {proto}=await import('+JSON.stringify(pathToFileURL(join(root,"node_modules/baileys/lib/index.js")).href)+'); sound.installSoundStickerDecoder();',
      'Object.assign(a,{sock:{user:{id:"550000000001@s.whatsapp.net"},groupMetadata:async()=>({participants:[]}),waUploadToServer:async()=>({mediaUrl:"https://example.com/fixture",directPath:"/fixture"}),sendMessage:async(jid,body)=>{sent.push({jid,body});return {key:{id:"ack-"+sent.length}}},relayMessage:async(_jid,body)=>{relayed=proto.Message.encode(body).finish()}},extractMedia:async raw=>raw.message?.videoMessage ? {kind:"video",mimeType:"video/mp4",bytes:video} : raw.message?.imageMessage ? {kind:"image",mimeType:"image/png",bytes:photo} : undefined});',
      'const quoted=(jid,id,text,payload,remoteJid)=>a.handleMessage({key:{id,remoteJid:jid,participant:"550000000025@s.whatsapp.net",fromMe:false},message:{extendedTextMessage:{text,contextInfo:{stanzaId:"old",remoteJid,participant:"550000000026@s.whatsapp.net",quotedMessage:payload}}},messageTimestamp:Math.floor(Date.now()/1000)});',
      'await quoted(muted,"disabled","!fig",{imageMessage:{}});assert.equal(sent.length,0);await quoted(group,"foreign","!fig",{imageMessage:{}},"other@g.us");assert.equal(sent.some(x=>x.body.sticker),false);',
      'await quoted(group,"fig","!fig",{imageMessage:{}});assert(sent.some(x=>x.body.sticker));await quoted(group,"gif","Atlas transforma esse vídeo em GIF.",{videoMessage:{}});assert(sent.some(x=>x.body.gifPlayback===true));',
      'await quoted(group,"som","!som",{videoMessage:{}});assert(relayed);const wire=sound.readSoundSticker(relayed);assert(wire?.sticker.isAnimated);assert(wire.audio.streamingSidecar.length>0);assert(sound.stickerAudio(proto.Message.decode(relayed).stickerMessage));assert.equal(proto.Message.decode(proto.Message.encode({conversation:"intacta"}).finish()).conversation,"intacta");',
      'process.env.WEB_UI_PORT="0";const {startControlServer}=await import('+mod("web/control-server.ts")+');const server=startControlServer(a);try{const api=(path,init)=>server.fetch(new Request("http://localhost/api/stickers"+path,init));assert.equal((await (await api("")).json()).created,2);const saved=await api("",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({packName:"Teste",quality:65})});assert.equal(saved.status,200);assert.equal(JSON.parse(readFileSync("data/atlas-stickers.json","utf8")).packName,"Teste");const checked=await api("/test",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});assert.equal(checked.status,200);assert.deepEqual(await checked.json(),{static:true,animated:true,audio:true});}finally{server.stop(true)}'
    ].join("\n"));
  });
}, 40000);

test("Brain preserves speakers, Atlas replies and unverified claims in scoped context", async () => {
  await fixture(async cwd => {
    await child(cwd, [
      'import assert from "node:assert/strict";',
      'const c=await import('+mod("config.ts")+'); const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+'); const storage=await import('+mod("storage.ts")+');const brain=await import('+mod("atlas-brain.ts")+');c.ensureRuntimeDirs();',
      'const group="550000000019-55@g.us", other="550000000018-77@g.us", alex="550000000025@s.whatsapp.net", dani="550000000026@lid"; const cfg=c.loadConfig();Object.assign(cfg,{allowedGroupJids:[group,other],conversationPolicies:{[group]:{replyMode:"automatic",brainWindow:30},[other]:{replyMode:"commands",brainWindow:0}},startupGraceSeconds:0});',
      'const a=new WhatsAppAgent(cfg,{geminiApiKey:""});const jobs=[],sent=[];a.sendReplies=async(jid,texts)=>{for(const text of texts)sent.push({jid,body:{text}})};a.gemini.generate=async job=>{jobs.push(job);return "Sobre o Felipe Neto, precisamos de evidências para afirmar isso."};a.sock={store:{contacts:{"550000000026@s.whatsapp.net":{name:"Pessoa diferente"}}},groupMetadata:async()=>({participants:[]}),sendMessage:async(jid,body)=>{sent.push({jid,body});return {key:{id:"ack"+sent.length}}}};',
      'const say=(jid,participant,id,text,pushName,quote)=>a.handleMessage({key:{remoteJid:jid,participant,id,fromMe:false},pushName,message:quote?{extendedTextMessage:{text,contextInfo:quote}}:{conversation:text},messageTimestamp:Math.floor(Date.now()/1000)});',
      'assert.equal(a.participantLabel(dani),undefined);await say(group,alex,"one","Atlas, o que você acha do Felipe Neto?","Alex");await say(group,dani,"two","Ele é PT.","Dani");assert.equal(jobs.length,2);assert.match(jobs[1].parts[0].text,/Alex: .*Felipe Neto/);assert.match(jobs[1].parts[0].text,/Atlas: Sobre o Felipe Neto/);assert.match(jobs[1].parts[0].text,/Quem enviou a mensagem: Dani/);assert.match(jobs[1].parts[0].text,/Pessoa em pauta na pergunta anterior: Felipe Neto/);assert.doesNotMatch(jobs[1].parts[0].text,/Pessoa diferente|@lid/);assert.match(sent.at(-1).body.text,/ficou repetida/);assert.equal(a.brainConversationDiagnostics(group)[0].repeated,true);',
      'await say(other,alex,"three","Ele é PT.","Alex");assert.equal(jobs.length,2);await say(other,alex,"four","!atlas Nova conversa","Alex",{remoteJid:group,stanzaId:"one",participant:alex,quotedMessage:{conversation:"SEGREDO DE OUTRO GRUPO"}});assert.doesNotMatch(jobs.at(-1).parts[0].text,/SEGREDO|Felipe/);',
      'await say(group,alex,"five","Atlas, faz um pé de manga","Alex");assert.match(sent.at(-1).body.text,/imagem.*cultivar/);assert.equal(jobs.length,3);',
      'const budget=brain.buildBrainInput("pi tudo vem","instruções",{timeline:Array.from({length:30},(_,i)=>i+": "+"x".repeat(650)),references:["Mensagem citada de Alex: teste"],memories:[]});assert(budget.truncated);assert(budget.estimatedTokens<=6000);assert.match(budget.text,/Oi, tudo bem/);assert.equal(budget.quoteItems,1);assert(budget.contextItems<30);assert.equal(storage.readChatHistoryRaw(group)[0].senderName,"Alex");'
    ].join("\n"));
  });
}, 12000);

test("Sticker Intelligence executes only available actions, isolates learning and previews assets",async()=>{
  await fixture(async cwd=>{
    await child(cwd,[
      'import assert from "node:assert/strict";const c=await import('+mod("config.ts")+');c.ensureRuntimeDirs();const lib=await import('+mod("sticker-library.ts")+');const f=await import('+mod("stickers/ffmpeg.ts")+');const conv=await import('+mod("stickers/convert.ts")+');const fs=await import("node:fs");',
      'const photo=Buffer.concat([Buffer.from("P6\\n2 2\\n255\\n"),Buffer.alloc(12,160)]);const visual=(await conv.createStaticSticker(photo)).sticker;',
      'const id=await lib.importLibrarySticker(visual,"Boa vitória","comemoração","image/webp");const json=JSON.stringify({action:"send_sticker",params:{sticker_id:id}});assert.deepEqual(lib.parseStickerAction("Boa! "+json,new Set([id])),{text:"Boa!",stickerId:id,rejected:false});assert.equal(lib.parseStickerAction(json).text,"");assert(lib.parseStickerAction(json).rejected);',
      'const group="550000000019-55@g.us",other="550000000018-77@g.us",off="550000000018-78@g.us",person="550000000025@s.whatsapp.net"; const learned=lib.learnSticker(visual,group,"Passei na faculdade");assert.equal(lib.learnSticker(visual,group,"Outra mensagem"),learned);assert.equal(lib.availableStickers(group).length,1);lib.changeLibrarySticker(learned,"approve");assert.equal(lib.availableStickers(group).length,2);assert.equal(lib.availableStickers(other).length,1);assert.equal(lib.chooseStickers(group,[],"Teve um acidente no hospital").length,0);',
      'const {WhatsAppAgent}=await import('+mod("whatsapp.ts")+');const cfg=c.loadConfig();Object.assign(cfg,{allowedGroupJids:[group,other,off],conversationPolicies:{[group]:{stickerFrequency:"natural",stickerLearning:true},[other]:{stickerFrequency:"frequent"},[off]:{stickers:false,stickerLearning:true}},startupGraceSeconds:0});const a=new WhatsAppAgent(cfg,{geminiApiKey:""});const out=[];let result="Oi, tudo bem?";let calls=0;a.gemini.generate=async()=>{calls++;return result};a.sock={groupMetadata:async()=>({participants:[]}),sendMessage:async(jid,body)=>{out.push({jid,body});return {key:{id:"m"+out.length}}}};',
      'const input=(jid,id,text,message)=>a.handleMessage({key:{remoteJid:jid,id,participant:person,fromMe:false},message:message??{conversation:text},messageTimestamp:Math.floor(Date.now()/1000)});',
      'await input(group,"text","!atlas Tudo bom?");assert.equal(out.at(-1).body.text,"Oi, tudo bem?");result="Boa! "+json;await input(group,"combo","!atlas Passei na faculdade!");assert.equal(out.at(-2).body.text,"Boa!");assert(out.at(-1).body.sticker);const first=out.filter(item=>item.body.sticker).length;',
      'result=json;await input(group,"cooldown","!atlas Outra reação");assert.equal(out.filter(item=>item.body.sticker).length,first);await input(other,"only","!atlas Que notícia boa!");assert(out.at(-1).body.sticker);assert.equal(out.at(-1).body.text,undefined);',
      'const previous=calls;await input(group,"local","!reagir "+id);assert(out.at(-1).body.sticker);assert.equal(calls,previous);await input(off,"off","!reagir "+id);assert.equal(out.filter(item=>item.body.sticker).length,first+2);',
      'const fresh=(await conv.createStaticSticker(Buffer.concat([Buffer.from("P6\\n2 2\\n255\\n"),Buffer.alloc(12,111)]))).sticker;a.extractMedia=async()=>({kind:"sticker",bytes:fresh,mimeType:"image/webp"});await input(other,"learn-off","",{stickerMessage:{}});await input(group,"learn-on","",{stickerMessage:{}});assert.equal(lib.stickerLibraryStatus().entries.filter(row=>!row.approved).length,1);',
      'const ai=await import('+mod("ai-providers.ts")+');ai.saveProviderSettings({id:"OpenRouter",enabled:true});ai.saveProviderSettings({id:"Groq",enabled:true,freeAccount:true});process.env.OPENROUTER_API_KEY="fixture";process.env.GROQ_API_KEY="fixture";const fakes=[];globalThis.fetch=async(req)=>{const url=new URL(String(req));if(url.pathname.endsWith("/models"))return Response.json({data:[{id:"openrouter/free",pricing:{prompt:"0",completion:"0"}},{id:"openai/gpt-oss-20b",active:true}]});fakes.push(url.hostname);return url.hostname==="openrouter.ai"?new Response(null,{status:503}):Response.json({model:"openai/gpt-oss-20b",choices:[{message:{content:"Que boa notícia!",tool_calls:[{function:{name:"send_sticker",arguments:JSON.stringify({sticker_id:id})}}]}}]});};const Gemini=(await import('+mod("gemini.ts")+')).GeminiClient;a.gemini=new Gemini("");a.reactionHistory.delete(other);await input(other,"fallback","!atlas Outra boa notícia!");assert.deepEqual(fakes,["openrouter.ai","api.groq.com"]);assert.equal(out.at(-2).body.text,"Que boa notícia!");assert(out.at(-1).body.sticker);',
      'process.env.WEB_UI_PORT="0";const server=(await import('+mod("web/control-server.ts")+')).startControlServer(a);try{const response=await server.fetch(new Request("http://localhost/api/stickers/preview?id="+id));assert.equal(response.headers.get("content-type"),"image/webp");assert.equal((await server.fetch(new Request("http://localhost/api/stickers/library"))).status,200);}finally{server.stop(true)}'
    ].join("\n"));
  });
},15000);

test("Search 3.0 keeps dates, evidence and sports status separate and survives provider limits",async()=>{
  await fixture(async cwd=>{
    await child(cwd,[
      'import assert from "node:assert/strict";const c=await import('+mod("config.ts")+');c.ensureRuntimeDirs();const s=await import('+mod("atlas-search.ts")+');const dates=await import('+mod("search-evidence.ts")+');const sport=await import('+mod("search-sports.ts")+');const natural=await import('+mod("atlas-natural.ts")+');',
      'const examples=[["Pesquisa sobre o Brasileirão depois dos jogos de hoje","sports"],["Quanto está o jogo do Vasco agora?","sports"],["Como ficou a tabela do Brasileirão?","sports"],["Quais são as notícias de hoje?","news"],["Quanto custa um PS5?","price"],["Pesquisa artigos científicos sobre inteligência artificial","academic"],["Quando é o próximo jogo do Vitória?","sports"],["Me atualiza sobre aquela notícia","followup"]];for(const [text,mode] of examples) assert.equal(s.searchIntent(text).mode,mode);assert.equal(natural.naturalIntent(examples[1][0],{group:true,self:false}).search.mode,"sports");',
      'assert.deepEqual(dates.searchPeriod("ontem",new Date("2026-06-02T01:00:00Z")),{kind:"day",from:"2026-05-31",to:"2026-05-31"});assert.deepEqual(dates.searchPeriod("amanhã",new Date("2026-06-02T01:00:00Z")),{kind:"future",from:"2026-06-02",to:"2026-06-02"});',
      'const day=dates.localDay(new Date()),y=+day.slice(0,4),t=new Date();const local=dates.localDay(t)+"T"+new Intl.DateTimeFormat("en-GB",{timeZone:"America/Bahia",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(t);const match={id:42,data_realizacao:local,jogo_ja_comecou:true,equipes:{mandante:{nome_popular:"Vasco"},visitante:{nome_popular:"Vitória"}},placar_oficial_mandante:2,placar_oficial_visitante:0,transmissao:{url:"https://ge.globo.com/rj/futebol/serie-a/jogo/fixture.ghtml"}};const raw={edicao:{data_inicio:y+"-01-01"},rodada:{atual:38},classificacao:[{nome_popular:"Vasco",ordem:1,pontos:50,jogos:38}],lista_jogos:[match]};const html="<script id=\\"scriptReact\\">const classificacao = "+JSON.stringify(raw)+";"+String.fromCharCode(10)+"</script>";',
      'process.env.TAVILY_API_KEY="fixture";process.env.ATLAS_TAVILY_FREE="true";delete process.env.ATLAS_SEARXNG_URL;delete process.env.ATLAS_FOOTBALL_DATA_FREE;let providers=[],limit=false;globalThis.fetch=async(input,init)=>{const u=new URL(String(input));providers.push(u.hostname);if(u.hostname==="ge.globo.com")return new Response(u.pathname.includes("/jogo/")?JSON.stringify({id:42,matchSheet:{plainText:null},period:{id:"SEGUNDO_TEMPO"}}):html);if(u.hostname==="api.tavily.com"){if(limit)return new Response(null,{status:432});const p=JSON.parse(init.body);assert(!p.include_answer);return Response.json({usage:{credits:1},results:[{title:"Matéria velha",url:"https://www.gov.br/noticias/2021/01/01/antiga",published_date:"2021-01-01",content:"Antiga"},{title:"Manchete de teste",url:"https://www.gov.br/noticias/"+day.replaceAll("-","/")+"/teste",published_date:day,content:"Trecho da notícia"},{title:"Link inválido",url:"http://127.0.0.1",content:"local"}]});}if(u.hostname==="pt.wikipedia.org")return Response.json({query:{search:[{pageid:1,title:"Wikipedia",snippet:"Resultado enciclopédico"}]}});return Response.json({articles:[]});};',
      'const current=await s.runSearch(s.searchIntent(examples[1][0]),()=>{});assert.match(current,/Vasco 2 × 0 Vitória/);assert.match(current,/Em andamento · 2º tempo/);assert.doesNotMatch(current,/Encerrado/);const table=await s.runSearch(s.searchIntent(examples[2][0]),()=>{});assert.match(table,/Vasco — 50 pts · 38 jogos/);assert.match(table,/https:\\/\\/ge.globo.com/);',
      'const before=providers.length;await s.runSearch(s.searchIntent(examples[2][0]),()=>{});assert.equal(providers.length,before);let modelCalled=false;const news=await s.runSearch(s.searchIntent(examples[3][0]),()=>{},()=>true,async()=>{modelCalled=true;return "Fato inventado [1]"});assert.match(news,/Manchete de teste/);assert.doesNotMatch(news,/Matéria velha|127.0.0.1|inventado/);assert.equal(modelCalled,false);',
      'limit=true;const web=await s.runSearch(s.searchIntent("!pesquisa bun"),()=>{});assert.match(web,/Wikipedia/);assert(s.searchDiagnostics().failures.some(row=>row.reason.includes("432")));assert(s.searchDiagnostics().reports.some(row=>row.excluded["fora do período"]===1));assert.match(await s.runSearch(s.searchIntent(examples[7][0]),()=>{}),/Qual notícia/);',
      'const panel=(await import('+mod("search-panel.ts")+')).runSearchPanel;const edits=[];let opens=0;await panel(s.searchIntent(examples[2][0]),{allowed:()=>true,open:async()=>{opens++;return {id:"one"}},edit:async(_id,text)=>edits.push(text),send:async()=>assert.fail("Mensagem duplicada")},async()=>table,undefined,false);assert.equal(opens,1);assert.match(edits.at(-1),/https:\\/\\/ge.globo.com/);'
    ].join("\n"));
  });
},15000);
