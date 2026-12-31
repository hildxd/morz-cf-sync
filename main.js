'use strict';
const endpoint='https://sync.hildxd.com/morz/';
const valid=p=>typeof p==='string'&&p.length<=700&&/\.(md|png|jpe?g|webp|gif)$/i.test(p)&&
 p.split('/').every(n=>n&&!n.startsWith('.')&&!/[\\:\x00-\x1f]/.test(n)&&n.length<=255);
const encode=s=>new TextEncoder().encode(s);
function pack(a){
 let s='';
 for(let i=0;i<a.length;i+=12288)s+=btoa(String.fromCharCode(...a.subarray(i,i+12288)));
 return s;
}
function unpack(s){
 const raw=atob(s),a=new Uint8Array(raw.length);
 for(let i=0;i<a.length;i++)a[i]=raw.charCodeAt(i);
 return a;
}
async function hash(s){
 const buf=await crypto.subtle.digest('SHA-256',encode(s));
 return Array.from(new Uint8Array(buf),v=>v.toString(16).padStart(2,'0')).join('');
}
const md=p=>/\.md$/i.test(p);
let stop;
module.exports={
 async activate(ctx){
 const t=(key,zh,en)=>ctx.i18n.t(key,{zh,en});
 const store=ctx.storage.scope('local'),v=ctx.vault;
 let closed=false,busy=false,status='',bar,auto=false;
 function show(s){status=s;bar?.refresh?.()}
 const notice=(s,kind='info')=>ctx.ui.notice(s,{kind});
 const guard=()=>{if(closed)throw Error('Stopped')};
 stop=()=>{closed=true};ctx.onDispose(stop);
 const root='MorzSync-v2/';
 const tokenField={key:'token',type:'password',secret:true,advanced:true,label:t('device','设备令牌（自动保存）','Device token (managed)'),value:''};
 const ws=ctx.workspace;
 const spaces=()=>ws.list().filter(w=>w.id&&w.name);
 let rows=[],signature='';
 const message=t('choose','请在插件设置中开启工作区','Enable a workspace in settings');
 const legacy='@v1';
 let revision=0;
 let capacity='',summary='';
 const mb=n=>n<1000000?(n/1000).toFixed(1)+' KB':(n/1000000).toFixed(1)+' MB';
 const desktop=!!ctx.tools||typeof navigator!=='undefined'&&/Macintosh|Mac OS X/i.test(navigator.userAgent||'')&&!/Android|iPhone|iPad/i.test(navigator.userAgent||'');
 const cfFields=!desktop?[]:[
  ...[['cfAccount','Cloudflare 账号 ID','Cloudflare account ID'],['cfMorz','Morz 命名空间 ID','Morz namespace ID'],['cfQuiet','Quiet 命名空间 ID（逗号分隔，可选）','Quiet namespace IDs (optional, comma separated)']].map(([key,zh,en])=>({key,advanced:true,type:'text',value:'',group:t('cf','Cloudflare 账号 · 仅本机','Cloudflare account · Local only'),label:t(key,zh,en)})),
  {key:'cfRead',type:'password',secret:true,value:'',label:t('analytics','账号统计只读令牌','Analytics read token'),
  group:t('cf','Cloudflare 账号 · 仅本机','Cloudflare account · Local only'),
  help:t('helpCf','只需 Account Analytics Read。仅由本机直接向 Cloudflare 查询。填写后点刷新容量。','Use Account Analytics Read only. Requests go directly to Cloudflare. Refresh after saving.')}];
 async function accountStats(live){
  if(!desktop)return {};
  const prefs=await ctx.settings.get();
  const key=String(prefs.cfRead||'').trim();
  const clean=x=>String(x||'').trim().replaceAll('-','').toLowerCase();
  const account=clean(prefs.cfAccount),morzId=clean(prefs.cfMorz);
  const quietIds=new Set(String(prefs.cfQuiet||'').split(/[,，\s]+/).map(clean).filter(Boolean));
  if(![account,morzId,...quietIds].every(x=>/^[a-f0-9]{32}$/.test(x)))return {hint:t('cfSetup','账号统计可在高级设置中填写账号和命名空间 ID 后启用。','Set account and namespace IDs in Advanced for account usage.')};
  if(!key)return {hint:t('need','请填写只读令牌','Read token required')};
  try{
   const latest=new Map();
   async function load(hours,dim){
    const start=new Date(Date.now()-hours*3600000).toISOString().slice(0,19)+'Z';
    const query='{viewer{accounts(filter:{accountTag:"'+account+'"}){durableObjectsSqlStorageGroups(limit:10000,filter:{datetime_geq:"'+start+'"}){dimensions{namespaceId '+dim+'}max{storedBytes}}}}}';
    const r=await ctx.http.request('https://api.cloudflare.com/client/v4/graphql',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({query})});
    if(r.status!==200)throw Error();
    const obj=typeof r.body==='string'?JSON.parse(r.body):r.body;
    const samples=obj.data?.viewer?.accounts?.[0]?.durableObjectsSqlStorageGroups;
    if(obj.errors?.length||!Array.isArray(samples)||samples.length>=10000)throw Error();
    for(const item of samples){
     const id=item.dimensions.namespaceId?.toLowerCase().replaceAll('-',''),time=Date.parse(item.dimensions[dim]),size=item.max.storedBytes;
     if(!id||!Number.isFinite(time)||!Number.isSafeInteger(size)||size<0)throw Error();
     if(!latest.has(id)||latest.get(id).time<time)latest.set(id,{size,time});
    }
   }
   await load(6,'datetime');
   if(![...quietIds].every(id=>latest.has(id)))await load(24,'datetimeHour').catch(()=>{});
   if(!latest.size)return {hint:t('missing','暂未收到账号统计','No account data yet')};
   let quiet=0,total=live,oldest=Infinity;
   for(const [id,{size,time}] of latest){
    if(id===morzId)continue;
    if(quietIds.has(id))quiet+=size;
    total+=size;oldest=Math.min(oldest,time);
   }
   const missing=[...quietIds].filter(id=>!latest.has(id)).length;
   if(!Number.isFinite(oldest))return {hint:t('partial','暂无其他库统计','Other namespaces not reported yet')};
   const stamp=new Date(oldest).toLocaleString();
   const fmt=n=>n.toLocaleString('en-US')+' B';
   const left=Math.max(0,5000000000-total);
   const brief=t('balance','账号剩余约 ','Account free ≈ ')+(left/1e9).toFixed(5)+' / 5 GB';
   const detail=t('total','账号已计入 ','Accounted ')+fmt(total)+(quietIds.size?' · Quiet '+fmt(quiet):'')+' · Morz '+fmt(live)+'\n'+t('sample','最早采样 ','Oldest sample ')+stamp+(missing?' · '+missing+t('inactive',' 个 Quiet 空间未上报',' Quiet namespaces not reporting'):'');
   return {brief,detail};
  }catch{return {hint:t('failcf','账号查询失败，请检查网络和只读权限','Check network and read permissions')}}
 }

 let timer,period=0;
 const intervalFields=[
  {group:t('frequency','自动同步','Automatic sync'),key:'frequency',type:'radio',label:t('int','同步间隔','Interval'),value:'30',
   options:[['30',t('half','30 分钟','30 min')],['60',t('hour','60 分钟','60 min')],['custom',t('custom','自定义','Custom')]],
   help:t('intervalHelp','仅同步已开启的工作区。修改后重新计时，编辑不会提前上传。','Applies to automatic workspaces. Changes restart the timer. Edits do not upload early.')},
  {group:t('frequency','自动同步','Automatic sync'),key:'minutes',type:'number',value:15,min:1,max:1440,label:t('minutes','自定义间隔（分钟）','Custom interval (minutes)'),showIf:{key:'frequency',equals:'custom'}}
 ];
 async function resetTimer(){
  const pref=await ctx.settings.get();
  if(closed)return;
  const min=pref.frequency==='custom'?Number(pref.minutes??15):pref.frequency==='60'?60:30;
  const delay=Number.isInteger(min)&&min>=1&&min<=1440?min*60000:0;
  if(delay===period)return;
  if(timer!=null)ctx.timers.clear(timer);
  timer=null;period=delay;
  if(!delay){notice(t('invalid','自动同步已暂停，请输入 1 至 1440 的整数分钟','Auto sync paused. Enter 1–1440 whole minutes'),'warning');return}
  timer=ctx.timers.setInterval(()=>{if(auto&&!closed)return action(()=>sync(false))},delay);
 }
 async function refreshStorage(manual){
  const {token}=await ctx.settings.get();
  if(!token){if(manual)notice(t('pair','请先连接设备','Connect a device first'));return}
  try{
   const {usedBytes:n,files,shards=0,trashBytes,trashCount}=await api('storage',token);
   if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid storage response');
   const info=await accountStats(n);
   const local='Morz '+mb(n)+' · '+shards+t('parts',' 个分片',' shards');
   capacity=info.brief||local;
   const trash=Number.isSafeInteger(trashBytes)?t('trash','全部 Morz 库回收站','All Morz trash')+' · '+trashCount+t('trashFiles',' 个文件',' files')+' · '+(trashBytes<1000?trashBytes+' B':mb(trashBytes))+t('ttl','（含历史版本，保留 30 天）',' (includes versions, 30 days)'):'';
   const details=[info.detail||info.hint,trash].filter(Boolean).join('\n')+'\n'+shards+t('parts',' 个分片',' shards')+' · '+files+t('files',' 个文件',' files');
   summary=[info.detail,trash].filter(Boolean).join('\n');await store.set('meter3',{capacity,summary,time:Date.now()});
   signature='';await schema();show(capacity);
   if(manual)notice(capacity+'\n'+details+'\n'+scopeHelp);
  }catch(e){
   if(!manual)return;
   if(e.message==='HTTP 404')throw Error(t('upgrade','请先更新 Morz Worker，当前版本未提供容量数据','Update the Morz Worker to enable storage stats'));
   throw e
  }
 }
 const scopeHelp=!desktop?t('localScope','账号统计仅在 Mac 本机查询。','Account statistics are available on Mac only.'):t('scope','Morz 包含索引和历史版本。5 GB 减去 Morz 实测和其他库上报用量。未上报的空间不计入，统计有延迟。','Morz includes indexes and history. Account free space uses the latest reported SQLite totals against the 5 GB free quota. Reports may lag.');
 async function schema(){
  const all=spaces(),sig=JSON.stringify(all);
  if(sig===signature)return;
  const old=await store.get('binding');
  const next=await Promise.all(all.map(async w=>{
   const key=(await hash(w.id)).slice(0,24);
   return {...w,mode:'enabled_'+key,cloud:'cloud_'+key,defaultCloud:old?.id===w.id?legacy:w.name};
  }));
  if(closed)return;
  const fields=[{group:t('storage','Cloudflare 存储 · Morz','Cloudflare storage · Morz'),key:'refreshStorage',type:'button',
   label:capacity||t('space','数据库容量','Database storage'),help:summary?summary+'\n'+scopeHelp:scopeHelp,value:t('refresh','刷新容量','Refresh usage'),action:()=>action(()=>refreshStorage(true))}];
  fields.push({group:t('storage','Cloudflare 存储 · Morz','Cloudflare storage · Morz'),key:'emptyTrash',type:'button',
   label:t('trashTitle','云端回收站 · 30 天','Cloud trash · 30 days'),help:t('trashScope','仅清空已开启工作区的云端回收站。清空后无法从插件恢复。','Only enabled workspaces. Cannot be undone in the plugin.'),
   value:t('clear','清空回收站','Empty trash'),action:()=>action(emptyTrash)});
  fields.push(...cfFields,...intervalFields);
  const advanced=[];
  for(const w of next){
   const title=all.filter(x=>x.name===w.name).length>1?w.name+' · '+w.mode.slice(-6):w.name;
   const group=t('work','同步工作区','Sync workspaces');
   fields.push({group,key:w.mode,label:title,type:'boolean',value:false,
    help:t('toggle','开启后按同步间隔运行，也可以立即同步。关闭后保留本地和云端文件。','Sync on schedule or on demand. Turning off keeps both copies.')});
   advanced.push(
    {advanced:true,key:w.cloud,type:'text',label:t('cloud','云端库名','Cloud library')+' · '+title,value:w.defaultCloud,placeholder:w.defaultCloud,
     disabledWhen:{key:w.mode,equals:true},help:t('match','关闭同步后可修改。两端使用同名库。@v1 对应旧版默认库。','Turn off to edit. Match names on both devices. @v1 selects the legacy library.')});
  }
  fields.push(
   {key:'todayLog',type:'button',label:logTitle,value:t('logOpen','查看日志','View log'),help:t('logHelp','仅本机，按完成时间倒序，点选查看文件。','Local device only. Select a sync to see files.'),action:viewLog},
   {key:'runSync',type:'button',label:t('manualSync','同步已启用的工作区','Sync enabled workspaces'),value:t('now','立即同步','Sync now'),action:()=>action(()=>sync(true))},
   ...advanced,tokenField);
  ctx.settings.defineSchema(fields);rows=next;signature=sig;
 }
 async function apply(){
  const ticket=++revision;
  const settings=await ctx.settings.get();
  const token=settings.token;
  const plan=[],used=new Set();
  for(const w of rows){
   if(settings[w.mode]!==true)continue;
   const name=String(settings[w.cloud]??w.defaultCloud).trim().normalize('NFC');
   if(!name||name.length>80||/[\\/\x00-\x1f]/.test(name))throw Error(t('bad','请填写有效的云端库名','Invalid cloud library name'));
   if(used.has(name.toLowerCase()))throw Error(t('duplicate','同一设备上的工作区不能共用云端库名','Choose a distinct cloud name for each workspace'));
   used.add(name.toLowerCase());
   if(!token)throw Error(t('pair','请先连接设备','Connect a device first'));
   const prefix=name===legacy?'':root+await hash(name)+'/';
   plan.push({id:w.id,label:w.name,name,mode:'auto',prefix,key:await hash(token)});
  }
  if(ticket!==revision||closed)return;
  const before=await store.get('plan')||[];
  if(ticket!==revision||closed)return;
  auto=plan.length>0;
  if(JSON.stringify(plan)!==JSON.stringify(before)){
   await store.set('plan',plan);
   show(t('active','已启用工作区','Enabled workspaces')+' · '+plan.length);
  }
  return plan;
 }
 // Device-local daily log. Never store raw exceptions or request objects.
 const logTitle=t('todayLog','今日同步日志','Today’s sync log');
 const logKey='dailySyncLog1';
 const pad=x=>String(x).padStart(2,'0');
 const day=d=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
 const cleanLabel=x=>String(x).replace(/[\x00-\x1f\x7f]/g,' ').replace(/[a-z0-9_-]{32,}/gi,'…').slice(0,150);
 const names={
  up:t('logUp','上传','Uploaded'),down:t('logDown','下载','Downloaded'),
  local:t('logLocal','本机删除','Deleted locally'),cloud:t('logCloud','云端删除','Deleted in cloud'),
  conflict:t('logConflict','冲突','Conflict'),skip:t('logSkip','跳过','Skipped')
 };
 function beginLog(manual,label){
  return {manual,label:cleanLabel(label),start:Date.now(),counts:{},events:[]};
 }
 function record(log,kind,path,reason=''){
  log.counts[kind]=(log.counts[kind]||0)+1;
  if(log.events.length<40)log.events.push([kind,cleanLabel(path),reason]);
 }
 function safeError(e){
  const m=String(e?.message||'');
  if(/^HTTP [1-5]\d\d$/.test(m))return m;
  if(/offline|fetch|network|timeout|timed out|网络/i.test(m))return t('logNetwork','网络连接失败或超时','Network failure or timeout');
  if(/verification|unverified/i.test(m))return t('logCheck','文件校验失败','File verification failed');
  if(/Remote changed|云端已更新/.test(m))return t('logStale','云端版本变化，请重试','Remote changed. Retry');
  if(/工作区|workspace/i.test(m))return t('logSpace','请检查工作区及同步设置','Check workspace and sync settings');
  if(/设备|device/i.test(m))return t('logPair','请检查设备配对','Check device pairing');
  return t('logUnknown','同步异常，请手动重试','Sync failed. Retry manually');
 }
 async function readLog(){
  const today=day(new Date(Date.now())),saved=await store.get(logKey);
  if(saved?.day===today&&Array.isArray(saved.rows))return saved;
  return {day:today,rows:[]};
 }
 async function finishLog(log,e){
  try{
   const data=await readLog(),now=new Date(Date.now());
   if(data.day!==day(now)){data.day=day(now);data.rows=[]}
   log.time=[now.getHours(),now.getMinutes(),now.getSeconds()].map(pad).join(':');
   log.ms=Math.max(0,now.getTime()-log.start);
   delete log.start;
   if(e)log.error=safeError(e);
   else delete log.path;
   data.rows.unshift(log);
   data.rows.length=Math.min(data.rows.length,200);
   while(data.rows.length>1&&JSON.stringify(data.rows).length>150000)data.rows.pop();
   await store.set(logKey,data);
  }catch{notice(t('logSave','本机日志保存失败','Local log could not be saved'),'warning')}
 }
 async function viewLog(){
  const data=await readLog();
  if(!data.rows.length)return notice(t('logNone','今天还没有同步记录','No syncs today'));
  const items=data.rows.map((r,index)=>{
   const state=r.error?t('failed','失败','Failed'):r.counts.skip||r.counts.conflict?t('warn','注意','Warning'):t('ok','成功','OK');
   const summary=Object.entries(r.counts).map(([k,n])=>names[k]+' '+n).join(' · ');
   const label=r.time+'  '+(r.manual?t('logManual','手动','Manual'):t('logAuto','自动','Auto'))+' · '+r.label+' · '+state;
   const detail=[r.error,summary||(!r.error?t('logSame','无变化','No changes'):''),r.ms+' ms'].filter(Boolean).join(' · ');
   return {label,detail,index};
  });
  function list(query=''){
   ctx.ui.quickPick({placeholder:logTitle+' · '+data.day,initialQuery:query,items,
    onPick(item,q){
     const i=items.findIndex(x=>x===item||x.index===item.index||(x.label===item.label&&x.detail===item.detail));
     const r=data.rows[i];if(!r)return;
     const lines=[{label:t('logBack','返回今日日志','Back to today'),detail:items[i].detail}];
     if(r.error)lines.push({label:r.error,detail:r.path||r.label});
     for(const [kind,path,reason] of r.events)lines.push({label:names[kind]+' · '+path,detail:reason||r.time});
     if(Object.values(r.counts).reduce((a,b)=>a+b,0)>r.events.length)lines.push({label:t('logLimit','仅列出前 40 项','First 40 events shown')});
     ctx.ui.quickPick({placeholder:item.label,items:lines,onPick:()=>list(q),onCancel:()=>list(q)});
    }
   });
  }
  list();
 }
 async function sync(manual){
  let selected,prefs;
  try{selected=await apply();prefs=await ctx.settings.get()}
  catch(e){await finishLog(beginLog(manual,t('config','同步设置','Sync settings')),e);throw e}
  if(!selected)return;
  if(!selected.length){if(manual)notice(message);return}
  const results=[];
  for(const b of selected){
   guard();
   const log=beginLog(manual,b.label);
   const w=rows.find(x=>x.id===b.id);
   if(!w||prefs[w.mode]!==true||String(prefs[w.cloud]??w.defaultCloud).trim().normalize('NFC')!==b.name){
    record(log,'skip',b.label,t('changedSettings','设置已变更','Settings changed'));await finishLog(log);
    results.push(b.label+' · '+t('pending','设置已变更，本轮跳过','Settings changed, skipping'));continue
   }
   try{
    if(!spaces().some(w=>w.id===b.id))throw Error(t('gone','工作区不可用','Workspace unavailable'));
    results.push(b.label+' '+await syncOne(manual,b,log));
    await finishLog(log);
   }catch(e){await finishLog(log,e);results.push(b.label+' ⚠ '+String(e.message).slice(0,100))}
  }
  await refreshStorage(false);
  show(results.join(' · ')+(capacity?' · '+capacity:''));
  if(manual)notice(results.join('\n'),status.includes('⚠')?'warning':'info');
 }
 bar=ctx.ui.statusBar({id:'sync',title:'Morz Cloudflare Sync',text:()=>status});
 async function api(op,token,body={}){
  guard();
  if(!/^[a-f0-9]{64}$/.test(token||''))throw Error(t('pair','请先连接设备','Connect a device first'));
  const r=await ctx.http.request(endpoint+op,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});
  guard();
  if(r.status!==200)throw Error(r.status===409?t('retry','云端已更新，请重试','Remote changed. Retry'):('HTTP '+r.status));
  return typeof r.body==='string'?JSON.parse(r.body):r.body;
 }
 async function action(fn){
  if(busy||closed)return;
  busy=true;
  try{await fn()}catch(e){if(!closed){show(t('err','同步异常','Sync error'));notice(String(e.message).slice(0,120),'error')}}
  finally{busy=false}
 }
 async function syncOne(manual,binding,log){
  const prefix=binding.prefix;
  const field=rows.find(w=>w.id===binding.id);
  const assertEnabled=async()=>{
   const current=await ctx.settings.get();
   if(!field||current[field.mode]!==true||String(current[field.cloud]??field.defaultCloud).trim().normalize('NFC')!==binding.name)throw Error(t('cancel','工作区同步已关闭或更改','Workspace paused or changed'));
   guard();
  };
  await assertEnabled();
  const request=(op,body)=>api(op,token,{...body,path:prefix+body.path});
  const {token}=await ctx.settings.get(),opts={workspaceId:binding.id};
  if(!token||await hash(token)!==binding.key)throw Error(t('changed','设备已变更，请重新绑定','Device changed. Bind again'));
  show(t('sync','同步中…','Syncing…'));
  const local=new Set(),remote=new Map(),names=new Map();
  const norm=p=>p.normalize('NFC').toLowerCase();
  function add(p){
   if(!valid(p))return false;
   const k=norm(p);
   if(names.has(k)&&names.get(k)!==p)throw Error(t('collision','路径大小写或编码冲突','Ambiguous paths'));
   names.set(k,p);return true;
  }
  for(const f of [...await v.list(opts),...await v.attachments(opts)]){
   if(f.workspaceId!=null&&f.workspaceId!==binding.id)throw Error('Workspace mismatch');
   if(add(f.path))local.add(f.path);
  }
  const list=await api('list',token,{prefix,deletions:1});
  if(list.deletions!==1)throw Error(t('upgrade','请先升级云同步 Worker','Update the sync Worker first'));
  for(const row of list.files){
   if(prefix?!row.path.startsWith(prefix):row.path.startsWith(root))continue;
   const f={...row,path:row.path.slice(prefix.length)};
   if(!add(f.path)||!Number.isSafeInteger(f.rev)||!/^[a-f0-9]{64}$/.test(f.digest))throw Error('Invalid manifest');
   remote.set(f.path,f);
  }
  let up=0,down=0,conflicts=0,skipped=0,removed=0;
  const pending=[];
  const keyFor=p=>binding.key+':'+binding.id+':'+prefix+p;
  const remember=(k,digest,rev)=>store.set(k,{digest,rev});
  const markGone=(k,rev)=>store.set(k,{gone:true,rev});
  const read=async p=>{
   if(md(p)){const s=await v.read(p,opts);if(typeof s!=='string')throw Error('Read failed');return encode(s)}
   const b=await v.readBlob(p,opts);if(!b)throw Error('Image read failed');
   if(b.size>4194304)return null;
   return new Uint8Array(await b.arrayBuffer());
  };
  const all=new Set([...local,...remote.keys()]);
  for(const p of all){
   await ctx.timers.nextTick();await assertEnabled();
   log.path=cleanLabel(p);
   if(prefix.length+p.length>700){skipped++;record(log,'skip',p);continue}
   const k=keyFor(p),state=await store.get(k),r=remote.get(p);
   const prev=typeof state==='string'?state:state?.digest;
   const a=local.has(p)?await read(p):null;
   if(local.has(p)&&(!a||a.length>4194304)){skipped++;record(log,'skip',p);continue}
   const data=a?pack(a):null,h=a?await hash(data):null;
   if(r?.gone){
    if(!a){
     if(state?.rev!==r.rev&&!await v.exists(p,opts))await markGone(k,r.rev);
     continue;
    }
    if(prev&&h===prev){
     // trash/remove target the current workspace only. Require the same
     // file there and rule out ambiguous paths before changing anything.
     if(!r.purged){
      const backup=await request('archive',{path:p,rev:r.rev});
      if(await hash(backup.data)!==r.digest)throw Error('Archive verification failed');
     }else if(typeof v.trash!=='function'){
      skipped++;record(log,'skip',p);continue;
     }
     const active=spaces().find(w=>w.active===true||w.current===true);
     let safe=active?active.id===binding.id:true;
     if(!active)for(const w of spaces()){
      if(w.id!==binding.id&&await v.exists(p,{workspaceId:w.id}))safe=false;
     }
     if(!safe||!await v.exists(p)||!await v.exists(p,opts))throw Error(t('switch','请打开目标工作区后同步删除','Open the target workspace to apply deletion'));
     await assertEnabled();
     const latest=await read(p);
     if(!latest||await hash(pack(latest))!==h){conflicts++;record(log,'conflict',p);continue}
     const current=md(p)?encode(await v.read(p)):new Uint8Array(await (await v.readBlob(p)).arrayBuffer());
     if(await hash(pack(current))!==h){skipped++;record(log,'skip',p);continue}
     guard();
     if(typeof v.trash==='function')await v.trash(p);
     else if(!r.purged&&h===r.digest)await v.remove(p);
     else {skipped++;record(log,'skip',p);continue}
     if(await v.exists(p,opts)){skipped++;record(log,'skip',p);continue}
     await markGone(k,r.rev);removed++;record(log,'local',p);continue;
    }
    // Never erase an unsynced local copy. A known edit or recreation wins.
    if(!prev&&!(state?.gone&&state.rev===r.rev)){
     if(!manual||!await ctx.ui.confirm({title:t('recover','云端已删除，保留本机文件并重新上传？','Upload this local file again?'),message:p})){conflicts++;record(log,'conflict',p);continue}
    }
    if(prev){conflicts++;record(log,'conflict',p);}
   }else{
    if(r&&h===r.digest){if(prev!==h||state?.rev!==r.rev)await remember(k,h,r.rev);continue}
    if(prev&&!r){skipped++;record(log,'skip',p);continue}
    if(prev&&!a&&r.digest===prev&&(!state.rev||state.rev===r.rev)){
     if(!await v.exists(p,opts))pending.push({p,k,r,legacy:typeof state==='string'});
     else {skipped++;record(log,'skip',p);}
     continue;
    }
   }
   if(!r||r.gone||(a&&r.digest===prev)){
    const result=await request('put',{path:p,rev:r?.rev||0,data,recreate:!!r?.gone});
    if(result.digest!==h)throw Error('Upload verification failed');
    if(manual){
     const saved=await request('get',{path:p,rev:result.rev});
     if(await hash(saved.data)!==h)throw Error('Readback verification failed');
    }
    await remember(k,h,result.rev);up++;record(log,'up',p);continue
   }
   const file=await request('get',{path:p,rev:r.rev});
   if(await hash(file.data)!==r.digest)throw Error('Download verification failed');
   await assertEnabled();
   const incoming=unpack(file.data);
   const text=md(p)?new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(incoming):null;
   guard();
   if(a&&(prev!==h||!md(p))){
    const copy=p.replace(/(\.[^.]+)$/,'.conflict-'+r.digest.slice(0,12)+'$1');
    if(manual&&md(p)&&await ctx.ui.confirm({title:t('resolve','将本机版本作为主版本？','Keep local as primary?'),message:p+'\n'+t('savecopy','会先把云端版本另存为冲突副本。取消则保留冲突，暂不覆盖。','The remote version will be saved separately. Cancel to keep the conflict unresolved.')})){
     const path=await v.uniquePath(copy.split('/').slice(0,-1).join('/'),copy.split('/').pop(),opts);
     await v.create(path,text,opts);
     if(await hash(pack(await read(path)))!==r.digest)throw Error('Conflict copy verification failed');
     const next=await request('put',{path:p,rev:r.rev,data});
     if(next.digest!==h)throw Error('Conflict resolution failed');
     if(manual){
     const saved=await request('get',{path:p,rev:next.rev});
     if(await hash(saved.data)!==h)throw Error('Readback verification failed');
    }
    await remember(k,h,next.rev);up++;record(log,'up',p);continue
    }
    if(!await v.exists(copy,opts)){
     if(md(p))await v.create(copy,text,opts);
     else await v.writeBlob(copy,new Blob([incoming]),opts);
    }
    conflicts++;record(log,'conflict',p);continue
   }
   if(!a){
    const dirs=p.split('/');dirs.pop();let dir='';
    for(const name of dirs){dir=dir?dir+'/'+name:name;if(!await v.exists(dir,opts))await v.mkdir(dir,opts)}
    if(await v.exists(p,opts)){skipped++;record(log,'skip',p);continue}
    if(md(p))await v.create(p,text,opts);
    else await v.writeBlob(p,new Blob([incoming]),opts);
   }else{
    const before=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(a);
    await v.process(p,current=>current===before?text:null,opts);
   }
   const check=await read(p);
   if(!check||await hash(pack(check))!==r.digest){skipped++;record(log,'skip',p);continue}
   await remember(k,r.digest,r.rev);down++;record(log,'down',p);
  }
  // Publish deletions last so renamed files are uploaded first.
  if(pending.length){
   const risky=!local.size||pending.length>=5||pending.some(x=>x.legacy);
   const approved=!risky||(manual&&await ctx.ui.confirm({
    title:t('batch','同步删除以下文件？','Sync these deletions?')+' ('+pending.length+')',
    message:binding.label+'\n'+pending.slice(0,10).map(x=>x.p).join('\n')+'\n'+t('recoverable','云端保留可恢复副本。取消则暂不删除。','Cloud copies remain recoverable. Cancel to defer.')
   }));
   if(!approved){skipped+=pending.length;for(const x of pending)record(log,'skip',x.p,t('waitDelete','删除未确认','Deletion not confirmed'))}
   else for(const {p,k,r} of pending){
    log.path=cleanLabel(p);await assertEnabled();
    if(!spaces().some(w=>w.id===binding.id)||await v.exists(p,opts)!==false){skipped++;record(log,'skip',p);continue}
    const result=await request('delete',{path:p,rev:r.rev,digest:r.digest});
    if(!result.gone||result.rev!==r.rev+1)throw Error('Deletion not confirmed');
    await markGone(k,result.rev);removed++;record(log,'cloud',p);
   }
  }
  const result='↑'+up+' ↓'+down+' · '+t('deleted','删除','Deleted')+' '+removed+' · '+t('conflicts','冲突','Conflicts')+' '+conflicts+' · '+t('skip','跳过','Skipped')+' '+skipped;
  return (conflicts||skipped?'⚠ ':'✓ ')+result;
 }
 const command=(id,name,fn)=>ctx.ui.command({id,name,run:()=>action(fn)});
 command('connect',t('join','连接设备','Connect device'),async()=>{
  if((await ctx.settings.get()).token)throw Error(t('already','本机已连接，请先撤销旧连接','Disconnect the current device first'));
  const code=(await ctx.ui.input({title:t('input','输入一次性配对码或初始安装密钥','Enter pairing code or setup key'),password:true}))?.trim();
  if(!code)return;
  const name=await ctx.ui.input({title:t('name','设备名称','Device name')});
  if(!name)return;
  const {token}=await api('join',code,{name});
  if(!/^[a-f0-9]{64}$/.test(token))throw Error('Invalid device response');
  await store.set(logKey,null);await store.set('plan',[]);await store.set('binding',null);auto=false;await store.set('auto',false);
  await ctx.settings.set({token,...Object.fromEntries(rows.map(w=>[w.mode,false]))});
  show(t('ready','已连接，待绑定','Connected, bind workspace'));
  notice(message);
 });
 command('storage',t('usage','查看云端剩余空间','Check cloud storage'),()=>refreshStorage(true));

 ctx.ui.command({id:'today-log',name:logTitle,run:viewLog});
 command('sync',t('now','立即同步','Sync now'),()=>sync(true));
 async function trashItems(plan,token){
  const items=[];
  for(const b of plan){
   const list=await api('list',token,{prefix:b.prefix,deletions:1});
   if(list.trashDays!==30)throw Error(t('trashUpdate','请更新回收站服务','Update the trash service'));
   for(const r of list.files)if(r.gone&&!r.purged&&(b.prefix?r.path.startsWith(b.prefix):!r.path.startsWith(root)))items.push({b,r});
  }
  return items;
 }
 async function emptyTrash(){
  const plan=await apply(),{token}=await ctx.settings.get();
  if(!plan?.length)return notice(message);
  const items=await trashItems(plan,token);
  if(!items.length)return notice(t('empty','没有已删除文件','No deleted files'));
  const labels=[...new Set(items.map(x=>x.b.name))].join(' / ');
  if(!await ctx.ui.confirm({title:t('purgeConfirm','清空云端回收站？','Empty cloud trash?'),
   message:labels+' · '+items.length+t('purgeCount',' 个文件及其历史版本，清空后无法通过插件恢复。不会删除当前笔记。',' deleted files and their versions. Cannot be restored in the plugin. Live notes stay intact.')}))return;
  for(let i=0;i<items.length;i+=20){
   if((await ctx.settings.get()).token!==token||JSON.stringify(await apply())!==JSON.stringify(plan))throw Error('Settings changed');
   const batch=items.slice(i,i+20).map(({r})=>({path:r.path,rev:r.rev}));
   const result=await api('empty',token,{items:batch});
   if(result.cleared!==batch.length)throw Error('Refresh trash');
  }
  await refreshStorage(false);
  notice(t('cleared','已清空，云端后台回收空间','Trash emptied. Storage cleanup queued.'));
 }
 command('empty',t('clearCloud','清空云端回收站','Empty cloud trash'),emptyTrash);
 command('restore',t('undo','恢复云端已删除文件','Restore deleted files'),async()=>{
  const plan=await apply(),{token}=await ctx.settings.get();
  if(!plan?.length)return notice(message);
  const items=await trashItems(plan,token);
  if(!items.length)return notice(t('empty','没有已删除文件','No deleted files'));
  items.sort((x,y)=>y.r.time-x.r.time);
  const select=await ctx.ui.input({title:t('pick','输入序号恢复文件，或输入完整相对路径','Enter a number or relative path')+'\n'+items.slice(0,10).map(({b,r},i)=>(i+1)+' · '+b.label+' / '+r.path.slice(b.prefix.length)).join('\n')});
  if(!select)return;
  const matches=items.filter(({b,r},i)=>String(i+1)===select.trim()||r.path.slice(b.prefix.length)===select.trim());
  if(matches.length!==1)throw Error(t('invalid','请选择唯一文件','Select one file'));
  const [{b,r}]=matches;
  if(!await ctx.ui.confirm({title:t('confirmrestore','恢复到云端？','Restore in cloud?'),message:b.label+' / '+r.path.slice(b.prefix.length)}))return;
  await api('restore',token,{path:r.path,rev:r.rev,digest:r.digest});
  notice(t('restored','云端已恢复，请立即同步下载','Restored. Sync to download.'));
 });
 command('pair',t('new','添加另一台设备','Pair another device'),async()=>{
  const {code}=await api('pair',(await ctx.settings.get()).token);
  await ctx.ui.input({title:t('copy','复制配对码，10 分钟内有效','Copy one-time code, valid for 10 minutes'),value:code,placeholder:code});
 });
 command('disconnect',t('disconnect','撤销本机连接','Disconnect this device'),async()=>{
  const {token}=await ctx.settings.get();
  if(!await ctx.ui.confirm({title:t('revoke','撤销本机连接？','Revoke this device?'),message:endpoint}))return;
  await api('revoke',token,{id:await hash(token)});
  auto=false;await store.set('auto',false);await store.set('plan',[]);await store.set('binding',null);await ctx.settings.set({token:'',...Object.fromEntries(rows.map(w=>[w.mode,false]))});await store.set('meter3',null);await store.set(logKey,null);capacity='';signature='';await schema();show('');
 });
 const last=await store.get('meter3');
 if(last)summary=last.summary||'';
 if(last)capacity=last.capacity+' · '+new Date(last.time).toLocaleTimeString();
 await schema();
 ws.onChange(()=>schema().then(apply).catch(e=>notice(e.message,'error')));
 const saved=await store.get('plan')||[];
 if(!await store.get('switchVersion')){
  const prefs=await ctx.settings.get(),patch={};
  for(const w of rows){
   const old=saved.find(b=>b.id===w.id);
   if(old?.mode==='auto'&&prefs['mode_'+w.mode.slice(8)]==='auto'&&prefs.token&&await hash(prefs.token)===old.key){
    patch[w.mode]=true;patch[w.cloud]=old.name;
   }
  }
  if(Object.keys(patch).length)await ctx.settings.set(patch);
  await store.set('switchVersion',1);
 }
 if((await ctx.settings.get()).token)show(capacity||(saved.length?t('active','已启用工作区','Enabled workspaces')+' · '+saved.length:t('ready','已连接，待选择工作区','Connected, choose workspaces')));

 async function changed(){
  try{await resetTimer();await apply()}catch(e){auto=false;notice(e.message,'error')}
 }
 ctx.settings.onChange(changed);
 await changed();
 },
 deactivate(){stop?.()}
};
