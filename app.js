/* FAST MAIA — triagem last mile, execução local/offline e interface web. */
'use strict';

const INITIAL_PARAMS = new URLSearchParams(location.search);
const ACTIVE_BASE_ID = INITIAL_PARAMS.get('base') || (INITIAL_PARAMS.get('modo')==='operacao'?localGet('fastmaia-operator-base'):'') || 'local';
const STORE_KEY = ACTIVE_BASE_ID === 'local' ? 'fastmaia-pwa-v1' : `fastmaia-pwa-v1:${encodeURIComponent(ACTIVE_BASE_ID)}`;
const LEGACY_KEY = 'fastmaia-v1';
const OPERATOR_MODE = new URLSearchParams(location.search).get('modo') === 'operacao';
const REMOTE_READER_MODE = INITIAL_PARAMS.get('modo') === 'leitor' || INITIAL_PARAMS.get('m') === 'l';
const DUPLICATE_WINDOW_MS = 2000;
const DEMO_ROWS = [
  {codigo:'DEMO-001',nome:'Ana Souza',etiqueta:'ROTA CENTRO · M02 · N1',fala:'Centro, módulo dois, nível um',city:'São Paulo',neighborhood:'Centro',street:'Rua da Consolação',cep:'01302000',content:'Acessório eletrônico',volume:'1'},
  {codigo:'DEMO-002',nome:'Bruno Lima',etiqueta:'ROTA CENTRO · M02 · N2',fala:'Centro, módulo dois, nível dois',city:'São Paulo',neighborhood:'Centro',street:'Rua Augusta',cep:'01305000',content:'Livro',volume:'1'},
  {codigo:'DEMO-003',nome:'Carla Mendes',etiqueta:'ROTA SUL · M04 · N1',fala:'Vila Mariana, módulo quatro, nível um',city:'São Paulo',neighborhood:'Vila Mariana',street:'Rua Domingos de Morais',cep:'04010000',content:'Roupa',volume:'2'},
  {codigo:'DEMO-004',nome:'Diego Rocha',etiqueta:'ROTA ABC · M01 · N3',fala:'Santo André, módulo um, nível três',city:'Santo André',neighborhood:'Centro',street:'Rua Coronel Oliveira Lima',cep:'09010000',content:'Peça automotiva',volume:'1'}
];
const DEFAULT_SETTINGS = {feedback:'voice',speakField:'label',voiceName:'',rate:1,errorSound:'low',defaultGroup:'city',repeatGuard:true,syncSeconds:60,sheetUrl:'',catalogUrl:''};
let store = loadStore();
let sharedBases = [];
let selectedSharedBase = null;
let currentMode = 'CHEGADA';
let currentFilter = 'all';
let cameraStream = null;
let cameraDetector = null;
let cameraLoopActive = false;
let audioContext = null;
let audioUnlocked = false;
let duplicateReads = new Map();
let syncTimer = null;
let syncBusy = false;
let remoteBridgeFrame=null,remoteBridgeEndpoint='',remoteBridgeNonce='',remoteBridgeReadyPromise=null,remoteBridgeReadyResolve=null,remoteBridgeRequests=new Map(),remoteDesktopTicket='',remoteDesktopScanCursor=0,remotePhoneAckCursor=0,remoteDesktopPollTimer=0,remotePhonePollTimer=0,remoteDesktopPolling=false,remotePhonePolling=false,remotePhoneConnected=false,remoteCameraStream=null,remoteCameraDetector=null,remoteCameraActive=false,remoteLastCode='',remoteLastSentAt=0,remoteLastSeenAt=0;
const REMOTE_READER_ENDPOINT_KEY='fastmaia-reader-relay-url';
const REMOTE_READER_DEFAULT_ENDPOINT='https://script.google.com/macros/s/AKfycbyKYq52YzjpF_rthtwuR5C7U58Rir3ycinNdJZHJJ_J0R17DdLs6-kf7XAnDRFDrzfYSQ/exec';

function loadStore(){
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if(saved){
      const orders={};Object.entries(saved.orders||{}).forEach(([key,order])=>{if(!order)return;const {raw,...compact}=order,mapped=raw?mapRow(raw):null;orders[key]={...(mapped||{}),...compact};});
      return {orders,routes:saved.routes||[],events:saved.events||[],backlogActions:saved.backlogActions||[],cep:saved.cep||{},settings:{...DEFAULT_SETTINGS,...(saved.settings||{})},hasUserBase:saved.hasUserBase!==false};
    }
    const old = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
    if(old){
      const orders = {};
      Object.values(old.orders||{}).forEach(o=>{if(o?.id)orders[String(o.id)]={...o,label:o.label||o.route||o.city||'',speech:o.speech||o.neighborhood||o.city||''}});
      const events = (old.events||[]).map(e=>({code:e.code,mode:e.mode||'CHEGADA',ok:e.ok!==false,name:e.o?.name||'',label:e.o?e.o.label||e.o.street||e.o.city:'',route:e.o?e.o.route||e.o.city:'',address:e.o?e.o.address||e.o.street||'':'',time:e.time||new Date().toISOString(),volume:e.o?.volume||'1'}));
      const routes=(old.routes||[]).map(route=>({...route,criterion:route.criterion||({city:'city',bairro:'neighborhood',rua:'street',cliente:'customer',endereco:'address'}[route.by]||'neighborhood'),color:route.color||'#EC4899'}));
      const oldSpeak=old.settings?.speak,voiceMap={bairro:'neighborhood',rua:'street',cliente:'customer',rota:'route'};
      return {orders,routes,events,backlogActions:[],cep:old.cep||{},settings:{...DEFAULT_SETTINGS,...(old.settings||{}),speakField:old.settings?.speakField||voiceMap[oldSpeak]||'label',syncSeconds:old.settings?.syncSeconds??60},hasUserBase:true};
    }
  } catch(err){ console.warn('Base local anterior não pôde ser lida.',err); }
  const orders={};DEMO_ROWS.forEach(r=>{const o=mapRow(r);orders[o.id]=o});
  return {orders,routes:[],events:[],backlogActions:[],cep:{},settings:{...DEFAULT_SETTINGS},hasUserBase:false};
}
function persist(){
  try{localStorage.setItem(STORE_KEY,JSON.stringify(store));}
  catch(err){toast('O armazenamento do navegador está cheio. Exporte o histórico e reduza a base local.','error');console.error(err);}
  renderAll();
}
function byId(id){return document.getElementById(id)}
function localGet(key){try{return localStorage.getItem(key)||''}catch{return '';}}
function showScreen(name){
  if(OPERATOR_MODE&&name!=='reader')return;
  document.querySelectorAll('.screen').forEach(el=>el.classList.toggle('active',el.id===`screen-${name}`));
  document.querySelectorAll('[data-screen]').forEach(el=>el.classList.toggle('active',el.dataset.screen===name));
  const title={triage:'Triagem last mile',reader:'Câmera e leitor',routes:'Rotas e carga',backlog:'Backlog',base:'Base de pedidos',history:'Histórico da sessão',settings:'Administração'}[name]||'FAST MAIA';
  if(byId('mobileSubtitle'))byId('mobileSubtitle').textContent=title;
  window.scrollTo({top:0,behavior:'smooth'});
  if(name==='reader')setTimeout(()=>byId('scanInput').focus({preventScroll:true}),100);
  if(name==='routes'){renderLoadBoard();renderLocationBoard();}
  if(name==='backlog'){renderBacklog();setTimeout(()=>byId('backlogScanInput')?.focus({preventScroll:true}),100);}
  if(name==='settings')refreshVoiceOptions();
}
function setMode(mode){currentMode=mode;byId('arrivalMode').classList.toggle('selected',mode==='CHEGADA');byId('departureMode').classList.toggle('selected',mode==='SAÍDA');}
function toast(message,type='info'){
  const el=document.createElement('div');el.className=`toast ${type}`;el.textContent=message;byId('toastStack').appendChild(el);setTimeout(()=>el.remove(),3600);
}
function norm(value){return String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim()}
function cleanCode(value){return String(value??'').trim().replace(/\r|\n/g,'')}
function readField(row,...aliases){
  const keys=Object.keys(row||{});for(const alias of aliases){const key=keys.find(k=>norm(k)===norm(alias));if(key!==undefined&&row[key]!==undefined&&row[key]!==null&&String(row[key]).trim()!=='')return String(row[key]).trim();}return '';
}
function mapRow(row){
  const raw={};Object.entries(row||{}).forEach(([k,v])=>raw[String(k).trim()]=v);
  const id=readField(raw,'codigo','código','Número de pedido JMS','Numero de pedido JMS','Encomenda No.','Número de pedido','codigo de barras','jms');
  if(!id)return null;
  const city=readField(raw,'Município de Destino','Municipio de Destino','municipio','cidade','city');
  const cep=readField(raw,'CEP destino','cep','cep destino','postal code');
  const name=readField(raw,'Nome do destinatário','Nome do destinatario','nome','name','cliente');
  const content=readField(raw,'Conteúdo do pacote','Conteudo do pacote','conteudo','content');
  const neighborhood=readField(raw,'Bairro','bairro destino','neighborhood');
  const street=readField(raw,'Rua','Logradouro','logradouro destino','street');
  const address=readField(raw,'Endereço completo','Endereco completo','Endereço','Endereco','address');
  const label=readField(raw,'etiqueta','label','grupo de triagem','localização','localizacao','destino');
  const speech=readField(raw,'fala','speech','texto falado');
  const courier=readField(raw,'Entregador','Nome do entregador','Responsável pela entrega','Responsavel pela entrega','courier');
  const shipper=readField(raw,'Nome do cliente de envio','Embarcador','Cliente de envio','Plataforma de e-commerce','shipper');
  const volume=readField(raw,'Quantidade de volumes','volumes','volume');
  const lastBip=readField(raw,'Status último bipe','Último Bipe do Cliente','Ultimo Bipe do Cliente','Último bipe','last bip');
  const lastOperation=readField(raw,'Horário da última operação','Horario da ultima operacao','Última operação','last operation');
  const baseArrival=readField(raw,'Horário do pacote chegado da base destino','Horario do pacote chegado da base destino','Data de chegada à base','Chegada na base destino');
  const predictedDelivery=readField(raw,'Data prevista de entrega','data prevista de entrega','forecast delivery');
  const attempts=[1,2,3].map(number=>({time:readField(raw,`Horário da ${number===1?'primeira':number===2?'segunda':'terceira'} saída para entrega`,`Horario da ${number===1?'primeira':number===2?'segunda':'terceira'} saida para entrega`),reason:readField(raw,`Motivo de insucesso na ${number===1?'primeira':number===2?'segunda':'terceira'} saída para entrega`,`Motivo de insucesso na ${number===1?'primeira':number===2?'segunda':'terceira'} saida para entrega`)}));
  const deliveredAt=readField(raw,'Horário da entrega','Horario da entrega','Data da entrega');
  const returnedAt=readField(raw,'horário de registro de devolução','Horario de registro de devolucao','Data de devolução registrada');
  const finalType=readField(raw,'Tipo de finalização','Tipo de finalizacao');
  const lastBase=readField(raw,'Última base de escaneamento','Ultima base de escaneamento','Nome da base destino do pacote chegado');
  const departureDate=readField(raw,'Horário de saída para entrega','Horario de saida para entrega'),genericStatus=readField(raw,'Status','status');
  return {id:String(id),name,content,city,cep,neighborhood,street,address,label,speech,courier,shipper,volume,lastBip,lastOperation,baseArrival,predictedDelivery,attempts,deliveredAt,returnedAt,finalType,lastBase,departureDate,genericStatus};
}
function parseCsv(text){
  const first=(text.replace(/^\uFEFF/,'').split(/\r?\n/,1)[0]||'');
  const delimiter=(first.match(/;/g)||[]).length>(first.match(/,/g)||[]).length?';':',';
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"'&&quoted&&text[i+1]==='"'){cell+='"';i++;}
    else if(c==='"')quoted=!quoted;
    else if(c===delimiter&&!quoted){row.push(cell);cell='';}
    else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(x=>String(x).trim()))rows.push(row);row=[];cell='';}
    else cell+=c;
  }
  row.push(cell);if(row.some(x=>String(x).trim()))rows.push(row);
  const headers=(rows.shift()||[]).map((x,i)=>String(x).replace(/^\uFEFF/,'').trim()||`coluna_${i+1}`);
  return matrixToObjects(headers,rows);
}
function matrixToObjects(headers,rows){
  return rows.map(values=>{const obj={};headers.forEach((h,i)=>{const val=values[i]??'';if(obj[h]===undefined||(!String(obj[h]).trim()&&String(val).trim()))obj[h]=val;});return obj;});
}
async function parseXlsx(buffer){
  const bytes=new Uint8Array(buffer),view=new DataView(buffer),decoder=new TextDecoder();let eocd=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65558);i--){if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}}
  if(eocd<0)throw new Error('Arquivo Excel inválido.');
  const total=view.getUint16(eocd+10,true),directoryOffset=view.getUint32(eocd+16,true),entries={};let pos=directoryOffset;
  for(let i=0;i<total;i++){
    if(view.getUint32(pos,true)!==0x02014b50)break;
    const method=view.getUint16(pos+10,true),size=view.getUint32(pos+20,true),nameLength=view.getUint16(pos+28,true),extraLength=view.getUint16(pos+30,true),commentLength=view.getUint16(pos+32,true),offset=view.getUint32(pos+42,true),name=decoder.decode(bytes.slice(pos+46,pos+46+nameLength));
    entries[name]={method,size,offset};pos+=46+nameLength+extraLength+commentLength;
  }
  async function get(name){
    const entry=entries[name];if(!entry)return '';
    const local=entry.offset,nameLength=view.getUint16(local+26,true),extraLength=view.getUint16(local+28,true),start=local+30+nameLength+extraLength,data=bytes.slice(start,start+entry.size);
    if(entry.method===0)return decoder.decode(data);
    if(entry.method!==8||typeof DecompressionStream==='undefined')throw new Error('Este navegador não consegue descompactar XLSX. Salve a planilha como CSV.');
    return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  }
  const parser=new DOMParser(),workbook=parser.parseFromString(await get('xl/workbook.xml'),'text/xml'),relations=parser.parseFromString(await get('xl/_rels/workbook.xml.rels'),'text/xml');
  const sheet=workbook.getElementsByTagName('sheet')[0],relationId=sheet?.getAttribute('r:id'),relation=[...relations.getElementsByTagName('Relationship')].find(item=>item.getAttribute('Id')===relationId),target=relation?.getAttribute('Target')||'worksheets/sheet1.xml',sheetName=target.startsWith('/')?target.slice(1):target.startsWith('xl/')?target:`xl/${target}`;
  const sharedText=await get('xl/sharedStrings.xml'),shared=sharedText?[...parser.parseFromString(sharedText,'text/xml').getElementsByTagName('si')].map(item=>[...item.getElementsByTagName('t')].map(t=>t.textContent).join('')):[];
  const document=parser.parseFromString(await get(sheetName),'text/xml');
  const matrix=[...document.getElementsByTagName('row')].map(row=>{const values=[];[...row.getElementsByTagName('c')].forEach(cell=>{const letters=(cell.getAttribute('r')||'A1').match(/[A-Z]+/i)?.[0]||'A';let col=0;for(const char of letters.toUpperCase())col=col*26+char.charCodeAt(0)-64;col--;const type=cell.getAttribute('t'),value=cell.getElementsByTagName('v')[0]?.textContent||'',inline=[...cell.getElementsByTagName('t')].map(t=>t.textContent).join('');values[col]=type==='s'?shared[Number(value)]||'':type==='inlineStr'?inline:value;});return values;});
  const headers=(matrix.shift()||[]).map((value,index)=>String(value||'').trim()||`coluna_${index+1}`);return matrixToObjects(headers,matrix);
}
async function readFileRows(file){return file.name.toLowerCase().endsWith('.csv')?parseCsv(await file.text()):parseXlsx(await file.arrayBuffer());}
function updateOrders(rows,replace=false){
  const next=replace?{}:{...store.orders};let count=0;
  for(const row of rows){const mapped=mapRow(row);if(mapped){next[mapped.id]=mapped;count++;}}
  if(!count)throw new Error('Não encontrei pedidos. Confira se existe uma coluna “Número de pedido JMS” ou “codigo”.');
  store.orders=next;store.hasUserBase=true;persist();return count;
}
async function importBaseFile(input){
  const file=input.files?.[0];if(!file)return;
  try{byId('fileStatus').textContent='Lendo arquivo…';const rows=await readFileRows(file),count=updateOrders(rows,true),backlogCount=currentBacklog().length,overdueCount=currentBacklog().filter(item=>item.days!==null&&item.days>=3).length;byId('fileStatus').textContent=`${count} pedidos importados · ${backlogCount} no backlog (${overdueCount} com 3+ dias). ${file.name}`;toast(`Base atualizada: ${count} pedidos · ${backlogCount} no backlog.`,'success');}
  catch(error){byId('fileStatus').textContent=error.message||'Falha ao ler arquivo.';toast(error.message||'Falha ao ler arquivo.','error');}
  input.value='';
}
function matchRoute(order){
  for(const route of store.routes){
    const terms=route.values||[];let value='';
    if(route.criterion==='city')value=norm(order.city);
    if(route.criterion==='neighborhood')value=norm(order.neighborhood);
    if(route.criterion==='street')value=norm(order.street||order.address);
    if(route.criterion==='address')value=norm(order.address||[order.street,order.neighborhood,order.city].filter(Boolean).join(', '));
    if(route.criterion==='customer')value=norm(order.name);
    if(route.criterion==='cep')value=String(order.cep||'').replace(/\D/g,'');
    if(terms.some(term=>{const t=route.criterion==='cep'?String(term).replace(/\D/g,''):norm(term);return t&&(route.criterion==='cep'?value.startsWith(t):['street','address'].includes(route.criterion)?value.includes(t):value===t);}))return route;
  }
  return null;
}
function fallbackGroup(order){
  const field=store.settings.defaultGroup;
  return ({city:order.city,neighborhood:order.neighborhood,street:order.street,address:order.address,customer:order.name})[field]||order.city||'Destino sem informação';
}
function visualLabel(order,route){return order.label||route?.name||order.neighborhood||order.street||order.city||'Destino sem informação';}
function speakText(order,route){
  const mode=store.settings.speakField;
  if(mode==='neighborhood')return order.neighborhood||order.city||route?.name||'Destino sem informação';
  if(mode==='street')return order.street||order.address||route?.name||'Destino sem informação';
  if(mode==='customer')return order.name||'Destinatário não informado';
  if(mode==='route')return route?.name||fallbackGroup(order);
  return order.speech||route?.name||order.neighborhood||order.street||order.city||'Destino sem informação';
}
async function resolveCep(order){
  const digits=String(order.cep||'').replace(/\D/g,'');if(digits.length!==8||order.street&&order.neighborhood)return order;
  if(store.cep[digits])return {...store.cep[digits],...order,street:order.street||store.cep[digits].street,neighborhood:order.neighborhood||store.cep[digits].neighborhood,address:order.address||store.cep[digits].address};
  try{
    const response=await fetch(`https://viacep.com.br/ws/${digits}/json/`);if(!response.ok)throw new Error('ViaCEP indisponível');const data=await response.json();if(data.erro)return order;
    const street=data.logradouro||order.street||'',neighborhood=data.bairro||order.neighborhood||'',city=data.localidade||order.city||'',state=data.uf||'';
    const resolved={street,neighborhood,city,state,address:order.address||[street,neighborhood,city,state].filter(Boolean).join(', ')};store.cep[digits]=resolved;
    try{localStorage.setItem(STORE_KEY,JSON.stringify(store));}catch(err){console.warn('Não foi possível salvar o cache de CEP.',err);}
    return {...order,...resolved};
  }catch{return order;}
}
function volumeCount(order){const match=String(order.volume||'').match(/\d+(?:[.,]\d+)?/);const n=Number((match?.[0]||'1').replace(',','.'));return n>0?Math.ceil(n):1;}
function colorFor(label){let hash=0;for(const char of String(label))hash=(hash*31+char.charCodeAt(0))|0;return `hsl(${Math.abs(hash)%360} 62% 58%)`;}
function eventIsToday(event){return new Date(event.time).toDateString()===new Date().toDateString();}
function parseSheetDate(value){
  const text=String(value??'').trim();if(!text)return null;
  if(/^\d{4,6}(?:\.\d+)?$/.test(text)){const serial=Number(text);if(serial>20000&&serial<100000)return new Date(Date.UTC(1899,11,30)+serial*86400000);}
  const br=text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);if(br){let year=Number(br[3]);if(year<100)year+=year<70?2000:1900;const date=new Date(year,Number(br[2])-1,Number(br[1]),Number(br[4]||0),Number(br[5]||0),Number(br[6]||0));return Number.isNaN(date.getTime())?null:date;}
  const parsed=new Date(text);return Number.isNaN(parsed.getTime())?null:parsed;
}
function daysSince(date){return date?Math.max(0,Math.floor((Date.now()-date.getTime())/86400000)):null;}
function retentionKey(days){if(days===null)return'unknown';if(days<=2)return'0-2';if(days>10)return'gt10';return String(days);}
function retentionLabel(days){if(days===null)return'Sem data';if(days<=2)return'0–2 dias';if(days>10)return'Mais de 10 dias';return`${days} ${days===1?'dia':'dias'}`;}
function displayDate(value){const date=value instanceof Date?value:parseSheetDate(value);return date?date.toLocaleDateString('pt-BR',{day:'2-digit',month:'short',year:'numeric'}):'Sem data';}
function backlogModel(order){
  const attemptRows=(order.attempts||[]).map((attempt,index)=>({...attempt,index:index+1,date:parseSheetDate(attempt.time)})).filter(attempt=>attempt.reason||attempt.date);
  const latestOperation=parseSheetDate(order.lastOperation),baseArrival=parseSheetDate(order.baseArrival),forecast=parseSheetDate(order.predictedDelivery),delivery=parseSheetDate(order.deliveredAt),returnDate=parseSheetDate(order.returnedAt);
  const candidates=[baseArrival,...attemptRows.map(attempt=>attempt.date),parseSheetDate(order.departureDate)].filter(Boolean).sort((a,b)=>b-a);
  const lastActivity=latestOperation||candidates[0]||null,days=daysSince(lastActivity),baseDays=daysSince(baseArrival),status=order.lastBip||order.genericStatus||'Status de bipe não informado';
  const finalNorm=norm(order.finalType),statusNorm=norm(status),failureCount=attemptRows.filter(attempt=>attempt.reason).length;
  // The delivery/return columns are historical events in the consolidated report.
  // They can be populated even when a later scan puts the parcel back in the base
  // backlog. Close only on an explicit terminal result from the finalization or
  // latest-scan fields; use a delivery timestamp only for older rows with no status.
  const deliveredNow=/(^|\b)(entregue|entrega realizada|entrega concluida|delivered|delivery completed)(\b|$)/.test(statusNorm);
  const finalDelivery=/(entregue|entrega realizada|entrega concluida|delivered|delivery completed|devolucao concluida|devolvido ao remetente|retorno concluido|return completed)/.test(finalNorm);
  const closed=deliveredNow||finalDelivery||(!statusNorm&&!finalNorm&&!!delivery);
  const failedAt=attemptRows.filter(attempt=>attempt.reason).map(attempt=>attempt.date).filter(Boolean).sort((a,b)=>b-a)[0]||null;
  const returnedToBase=failureCount>0&&((baseArrival&&failedAt&&baseArrival>failedAt)||/(retorn|recebido na base|chegou na base|transferido para base)/.test(statusNorm));
  const route=matchRoute(order),responsible=order.courier||route?.courier||'';
  let action='base',actionLabel='Direcionar para a base',actionWhy='Revisar a localização e concluir a triagem da base.';
  if(failureCount>=3){action='return';actionLabel='Devolução · validar';actionWhy='Há falha na terceira tentativa; confira a regra antes de registrar devolução.';}
  else if(/saiu para entrega|saida para entrega|em rota|em entrega|out for delivery/.test(statusNorm)){action=responsible?'courier':'base';actionLabel=responsible?`Entregador · ${responsible}`:'Base · localizar responsável';actionWhy=responsible?'O último status indica saída para entrega. Confirmar com o responsável.':'A peça saiu para entrega, mas não há responsável identificado na planilha.';}
  else if(returnedToBase&&responsible){action='courier';actionLabel=`Entregador · ${responsible}`;actionWhy='A peça teve insucesso e voltou à base; pode ser preparada para nova saída.';}
  else if(responsible){action='courier';actionLabel=`Entregador · ${responsible}`;actionWhy='A planilha identifica o responsável pela entrega.';}
  const reasons=attemptRows.filter(attempt=>attempt.reason).map(attempt=>({attempt:attempt.index,reason:attempt.reason,time:attempt.time,date:attempt.date}));
  return {order,attemptRows,reasons,latestOperation,baseArrival,forecast,delivery,returnDate,lastActivity,days,baseDays,status,failureCount,returnedToBase,route,responsible,action,actionLabel,actionWhy,closed,retention:retentionKey(days),retentionText:retentionLabel(days)};
}
function currentBacklog(){return Object.values(store.orders).map(backlogModel).filter(item=>!item.closed);}
function backlogSelectedFilters(){return {search:norm(byId('backlogSearch')?.value),basis:byId('backlogDateBasis')?.value||'last',from:byId('backlogDateFrom')?.value||'',to:byId('backlogDateTo')?.value||'',retention:byId('backlogRetentionFilter')?.value||'all',shipper:byId('backlogShipperFilter')?.value||'all',courier:byId('backlogCourierFilter')?.value||'all',reason:byId('backlogReasonFilter')?.value||'all',action:byId('backlogActionFilter')?.value||'all',group:byId('backlogGroupBy')?.value||'retention'};}
function getFilteredBacklog(){
  const filters=backlogSelectedFilters(),from=filters.from?new Date(`${filters.from}T00:00:00`):null,to=filters.to?new Date(`${filters.to}T23:59:59`):null;
  return currentBacklog().filter(item=>{
    const {order}=item,periodDate=filters.basis==='arrival'?item.baseArrival:filters.basis==='forecast'?item.forecast:item.lastActivity;
    if(filters.search&&!norm([order.id,order.name,order.city,order.neighborhood,order.street,order.address,order.content,order.shipper,order.lastBip,item.responsible,...item.reasons.map(reason=>reason.reason)].join(' ')).includes(filters.search))return false;
    if(filters.retention==='gt3'&&!(item.days!==null&&item.days>=3))return false;
    if(filters.retention!=='all'&&filters.retention!=='gt3'&&filters.retention!==item.retention)return false;
    if(filters.shipper!=='all'&&order.shipper!==filters.shipper)return false;
    if(filters.courier!=='all'&&item.responsible!==filters.courier)return false;
    if(filters.reason!=='all'&&!item.reasons.some(reason=>reason.reason===filters.reason))return false;
    if(filters.action!=='all'&&item.action!==filters.action)return false;
    if(from&&(!periodDate||periodDate<from))return false;if(to&&(!periodDate||periodDate>to))return false;
    return true;
  }).sort((a,b)=>(b.days??-1)-(a.days??-1)||String(a.order.id).localeCompare(String(b.order.id),'pt-BR'));
}
function backlogGroupLabel(item,group){
  const order=item.order;
  if(group==='retention')return item.retentionText;
  if(group==='arrival')return item.baseArrival?`Chegada · ${displayDate(item.baseArrival)}`:'Chegada sem data';
  if(group==='forecast')return item.forecast?`Previsão · ${displayDate(item.forecast)}`:'Sem data prevista';
  if(group==='shipper')return order.shipper||'Embarcador não informado';
  if(group==='courier')return item.responsible||'Sem entregador responsável';
  if(group==='reason')return item.reasons[0]?.reason||'Sem falha registrada';
  if(group==='action')return item.actionLabel;
  return order.city||'Município não informado';
}
function uniqueSorted(values){return [...new Set(values.map(value=>String(value||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'pt-BR'));}
function setBacklogOptions(id,values,firstLabel){
  const select=byId(id);if(!select)return;const previous=select.value;select.innerHTML=`<option value="all">${escapeHtml(firstLabel)}</option>`+values.map(value=>`<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');select.value=values.includes(previous)?previous:'all';
}
function renderBacklog(){
  if(!byId('backlogList'))return;
  const all=currentBacklog(),items=getFilteredBacklog(),activeTotal=all.length,overdue=all.filter(item=>item.days!==null&&item.days>=3).length,noDate=all.filter(item=>item.days===null).length,returned=all.filter(item=>item.returnedToBase).length,volumes=all.reduce((sum,item)=>sum+volumeCount(item.order),0);
  byId('backlogTotal').textContent=activeTotal.toLocaleString('pt-BR');byId('backlogVolumes').textContent=`${volumes.toLocaleString('pt-BR')} volumes`;byId('backlogOverdue').textContent=overdue.toLocaleString('pt-BR');byId('backlogOverduePct').textContent=`${activeTotal?Math.round(overdue/activeTotal*100):0}% do backlog · limite 3 dias`;byId('backlogNoMovement').textContent=noDate.toLocaleString('pt-BR');byId('backlogFailedReturns').textContent=returned.toLocaleString('pt-BR');byId('backlogNavCount').textContent=activeTotal.toLocaleString('pt-BR');
  setBacklogOptions('backlogShipperFilter',uniqueSorted(all.map(item=>item.order.shipper)),'Todos');setBacklogOptions('backlogCourierFilter',uniqueSorted(all.map(item=>item.responsible)),'Todos');setBacklogOptions('backlogReasonFilter',uniqueSorted(all.flatMap(item=>item.reasons.map(reason=>reason.reason))),'Todos os motivos');
  const pageCount=Math.max(1,Math.ceil(items.length/100));backlogPage=Math.min(backlogPage,pageCount);renderBacklogChart(items);renderBacklogInsights(all);renderBacklogList(items);
  const group=byId('backlogGroupBy').value,grouped=new Map();items.forEach(item=>{const label=backlogGroupLabel(item,group);if(!grouped.has(label))grouped.set(label,[]);grouped.get(label).push(item);});
  byId('backlogFilterSummary').textContent=`${items.length.toLocaleString('pt-BR')} de ${activeTotal.toLocaleString('pt-BR')} pedidos · ${grouped.size} grupo(s) · fila local por base.`;
  byId('backlogBatchCount').textContent=(store.backlogActions||[]).filter(eventIsToday).length;
  if(currentBacklogSelection&&!items.some(item=>item.order.id===currentBacklogSelection))currentBacklogSelection='';
  if(currentBacklogSelection)renderBacklogDetail(currentBacklogSelection,items.find(item=>item.order.id===currentBacklogSelection)||all.find(item=>item.order.id===currentBacklogSelection));else if(items.length)renderBacklogDetail(items[0].order.id,items[0]);else clearBacklogDetail();
}
function renderBacklogChart(items){
  const buckets=[['0-2','0–2'],['3','3'],['4','4'],['5','5'],['6','6'],['7','7'],['8','8'],['9','9'],['10','10'],['gt10','>10'],['unknown','Sem data']];
  const counts=new Map(buckets.map(([key])=>[key,0]));items.forEach(item=>counts.set(item.retention,(counts.get(item.retention)||0)+1));const max=Math.max(1,...counts.values());
  byId('backlogChart').innerHTML=buckets.map(([key,label])=>{const count=counts.get(key)||0,height=count?Math.max(7,Math.round(count/max*105)):3;return `<div class="retention-bar ${key==='gt10'||(key!=='unknown'&&key!=='0-2'&&Number(key)>=3)?'danger':''}" title="${escapeHtml(label)} dias: ${count} pedidos"><b>${count}</b><i style="height:${height}px"></i><small>${escapeHtml(label)}</small></div>`;}).join('');
}
function renderBacklogInsights(all){
  const over3=all.filter(item=>item.days!==null&&item.days>=3).length,over10=all.filter(item=>item.days!==null&&item.days>10).length,multi=all.filter(item=>item.failureCount>=2).length,waitingCourier=all.filter(item=>item.action==='courier').length;
  const cards=[{icon:'!',title:`${over10} peças · mais de 10 dias sem movimentação`,note:'Verifique endereço e permanência antes de redistribuir.',filter:'gt10',type:'danger'},{icon:'↻',title:`${multi} peças · duas ou três tentativas frustradas`,note:'Agrupe por motivo e confira as próximas ações.',reason:true,type:'warn'},{icon:'↗',title:`${waitingCourier} peças · encaminhamento para entregador`,note:'Separe por responsável e rota para a próxima saída.',action:'courier',type:'ok'},{icon:'3',title:`${over3} peças · já passaram do limite de 3 dias`,note:'Priorize primeiro as mais antigas e sem evento recente.',filter:'gt3',type:'danger'}];
  byId('backlogInsights').innerHTML=cards.map(card=>`<article class="backlog-insight ${card.type}"><i>${card.icon}</i><div><b>${escapeHtml(card.title)}</b><small>${escapeHtml(card.note)}</small></div><button onclick="${card.filter?`setBacklogFilter('retention','${card.filter}')`:card.action?`setBacklogFilter('action','${card.action}')`:card.reason?`setBacklogFilter('reason','all')`:'showScreen(\'backlog\')'}">${card.reason?'Ver motivos':'Abrir fila'} →</button></article>`).join('');
}
let backlogPage=1;
function setBacklogPage(page){backlogPage=Math.max(1,Number(page)||1);renderBacklogList(getFilteredBacklog());}
function renderBacklogList(items){
  const pageCount=Math.max(1,Math.ceil(items.length/100)),start=(backlogPage-1)*100,visible=items.slice(start,start+100);
  byId('backlogListMeta').textContent=items.length?`Exibindo ${start+1}–${Math.min(start+100,items.length)} de ${items.length.toLocaleString('pt-BR')} peça(s) · QR e detalhes aparecem no computador.`:'Nenhuma peça corresponde aos filtros.';
  byId('backlogPagination').innerHTML=items.length>100?`<button class="button secondary compact" ${backlogPage<=1?'disabled':''} onclick="setBacklogPage(${backlogPage-1})">← Anterior</button><span>Página ${backlogPage} de ${pageCount}</span><button class="button secondary compact" ${backlogPage>=pageCount?'disabled':''} onclick="setBacklogPage(${backlogPage+1})">Próxima →</button>`:'';
  if(!items.length){byId('backlogList').innerHTML='<div class="backlog-empty">Não há peças nesta seleção. Limpe os filtros ou sincronize/importa a planilha consolidada.</div>';return;}
  const head='<div class="backlog-row header"><span>PEDIDO / ÚLTIMO BIPE</span><span>RETENÇÃO</span><span>PREVISÃO / BASE</span><span>EMBARCADOR / MOTIVO</span><span class="backlog-driver-cell">RESPONSÁVEL</span><span>AÇÃO</span><span></span></div>',group=byId('backlogGroupBy').value,groups=new Map();visible.forEach(item=>{const key=backlogGroupLabel(item,group);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);});
  const rows=[...groups.entries()].map(([label,groupItems])=>`<section class="backlog-group"><div class="backlog-group-heading"><b>${escapeHtml(label)}</b><span>${groupItems.length} ${groupItems.length===1?'peça':'peças'}</span></div>${groupItems.map(item=>{const order=item.order,selected=currentBacklogSelection===order.id,reason=item.reasons.length?`${item.reasons.length} tentativa(s) · ${item.reasons.at(-1).reason}`:'Sem falha registrada',ageClass=item.days===null?'':item.days>10?'danger':item.days>=3?'warn':'ok',actionClass=item.action==='return'?'return':'';return `<article class="backlog-row ${selected?'selected':''}" onclick="selectBacklogOrder('${safeAttr(order.id)}')"><div class="backlog-row-main"><b>${escapeHtml(order.id)} · ${escapeHtml(order.name||'Destinatário não informado')}</b><small>Último bipe: ${escapeHtml(item.status)} · ${escapeHtml(displayDate(item.lastActivity))}${order.city?' · '+escapeHtml(order.city):''}</small></div><div class="backlog-age-cell"><span class="retention-pill ${ageClass}">${escapeHtml(item.retentionText)}</span><small>na base: ${item.baseDays===null?'sem data':`${item.baseDays} dia(s)`}</small></div><div class="backlog-cell backlog-date-cell">Prev. ${escapeHtml(displayDate(item.forecast))}<small>Chegada: ${escapeHtml(displayDate(item.baseArrival))}</small></div><div class="backlog-cell backlog-shipper-cell">${escapeHtml(order.shipper||'Embarcador não informado')}<small class="backlog-reason-mobile">${escapeHtml(reason)}</small></div><div class="backlog-cell backlog-reason-cell">${escapeHtml(reason)}</div><div class="backlog-cell backlog-driver-cell">${escapeHtml(item.responsible||'Sem responsável')}<small>${item.returnedToBase?'Saiu e voltou à base':escapeHtml(item.status)}</small></div><div class="backlog-action-cell"><button class="backlog-action-button ${actionClass}" onclick="event.stopPropagation();selectBacklogOrder('${safeAttr(order.id)}')">${escapeHtml(item.actionLabel)}</button></div></article>`;}).join('')}</section>`).join('');
  byId('backlogList').innerHTML=head+rows;
}
let currentBacklogSelection='';let backlogQrCache='';
function selectBacklogOrder(code){currentBacklogSelection=code;const item=currentBacklog().find(entry=>entry.order.id===code);if(item)renderBacklogDetail(code,item);renderBacklogList(getFilteredBacklog());}
function clearBacklogDetail(){currentBacklogSelection='';byId('backlogDetailCode').textContent='Selecione uma peça';byId('backlogDetailInfo').textContent='Os dados e o código QR aparecem aqui ao selecionar um pedido.';byId('backlogQr').innerHTML='';byId('backlogDetailAction').innerHTML='';}
function renderBacklogDetail(code,item){
  if(!item){clearBacklogDetail();return;}currentBacklogSelection=code;const order=item.order;
  byId('backlogDetailCode').textContent=order.id;byId('backlogDetailInfo').innerHTML=`<b>Último bipe:</b> ${escapeHtml(item.status)}<br><b>Destinatário:</b> ${escapeHtml(order.name||'Não informado')}<br><b>Entregador:</b> ${escapeHtml(item.responsible||'Não identificado')}<br><b>Última base:</b> ${escapeHtml(order.lastBase||order.city||'Não informada')}<br><b>Chegada à base:</b> ${escapeHtml(displayDate(item.baseArrival))}<br><b>Conteúdo:</b> ${escapeHtml(order.content||'Não informado')}<br><b>Falhas:</b> ${item.reasons.length?escapeHtml(item.reasons.map(reason=>`${reason.attempt}ª: ${reason.reason}`).join(' · ')):'Nenhuma registrada'}<br><b>Tempo sem movimentação:</b> ${escapeHtml(item.retentionText)}`;
  if(window.matchMedia('(min-width: 761px)').matches){if(backlogQrCache!==code){byId('backlogQr').innerHTML=makeQrSvg(code);backlogQrCache=code;}}else{byId('backlogQr').innerHTML='';backlogQrCache='';}
  const sequence=getFilteredBacklog(),sequenceIndex=sequence.findIndex(entry=>entry.order.id===code),position=sequenceIndex>=0?sequenceIndex+1:0,hasNext=sequenceIndex>=0&&sequenceIndex<sequence.length-1;
  byId('backlogDetailAction').innerHTML=`<b>${escapeHtml(item.actionLabel)}</b><small>${escapeHtml(item.actionWhy)}${item.returnedToBase?' A planilha mostra retorno à base após uma tentativa frustrada.':''}<br>${position?`Peça ${position} de ${sequence.length} na sequência filtrada. `:''}Leia o JMS no sistema da transportadora; esta tela apenas exibe os pedidos.</small><button class="button primary" ${hasNext?'':'disabled'} onclick="nextBacklogOrder('${safeAttr(code)}')">${hasNext?'Próxima ocorrência →':'Fim da sequência'}</button>`;
}
function nextBacklogOrder(code=currentBacklogSelection){
  const items=getFilteredBacklog(),index=items.findIndex(item=>item.order.id===code);
  if(index<0){toast('Selecione uma peça da lista para avançar.');return;}
  if(index>=items.length-1){toast('Esta é a última peça da sequência filtrada.');return;}
  const next=items[index+1];currentBacklogSelection=next.order.id;backlogPage=Math.floor((index+1)/100)+1;renderBacklogDetail(next.order.id,next);renderBacklogList(items);
}
function remoteReaderEndpoint(){const saved=localGet(REMOTE_READER_ENDPOINT_KEY).trim().replace(/\/+$/,'');return validRelayEndpoint(saved)?saved:REMOTE_READER_DEFAULT_ENDPOINT;}
function validRelayEndpoint(value){try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='script.google.com'&&!url.username&&!url.password&&!url.search&&!url.hash&&/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname);}catch{return false;}}
function saveRemoteReaderEndpoint(){
  const value=byId('remoteReaderEndpoint').value.trim().replace(/\/+$/,'');
  if(!validRelayEndpoint(value)){byId('remoteEndpointStatus').textContent='Cole o endereço publicado do Google Apps Script, terminando em /exec.';toast('Endereço do Apps Script inválido.','error');return;}
  localStorage.setItem(REMOTE_READER_ENDPOINT_KEY,value);byId('remoteEndpointStatus').textContent=`Serviço salvo neste aparelho: ${value}`;toast('Serviço do leitor remoto salvo.','success');
}
function remoteBridgeMessage(event){
  const message=event.data||{};if(!remoteBridgeFrame||event.source!==remoteBridgeFrame.contentWindow||message.source!=='fastmaia-apps-script-relay'||message.nonce!==remoteBridgeNonce)return;
  if(message.kind==='ready'){remoteBridgeReadyResolve?.();remoteBridgeReadyResolve=null;return;}
  const pending=remoteBridgeRequests.get(message.requestId);if(!pending)return;remoteBridgeRequests.delete(message.requestId);clearTimeout(pending.timer);message.error?pending.reject(new Error(message.error)):pending.resolve(message.result);
}
function ensureRemoteBridge(endpoint){
  if(remoteBridgeFrame&&remoteBridgeEndpoint===endpoint&&remoteBridgeReadyPromise)return remoteBridgeReadyPromise;
  remoteBridgeFrame?.remove();remoteBridgeEndpoint=endpoint;remoteBridgeNonce=[...crypto.getRandomValues(new Uint8Array(16))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  remoteBridgeReadyPromise=new Promise((resolve,reject)=>{let timedOut=false;remoteBridgeReadyResolve=resolve;setTimeout(()=>{if(remoteBridgeReadyResolve===resolve){timedOut=true;remoteBridgeReadyResolve=null;reject(new Error('O Google Apps Script não respondeu. Confira se o app da web está publicado para acesso por link.'));}},20000);});
  remoteBridgeFrame=document.createElement('iframe');remoteBridgeFrame.name=`fastmaia-relay-${remoteBridgeNonce}`;remoteBridgeFrame.title='Conexão segura temporária FAST MAIA';remoteBridgeFrame.setAttribute('aria-hidden','true');remoteBridgeFrame.referrerPolicy='no-referrer';remoteBridgeFrame.style.cssText='position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:-10px;bottom:-10px;border:0';remoteBridgeFrame.onload=()=>remoteBridgeFrame?.contentWindow?.postMessage({kind:'fastmaia-init',nonce:remoteBridgeNonce},'*');const bridgeUrl=new URL(endpoint);bridgeUrl.searchParams.set('nonce',remoteBridgeNonce);remoteBridgeFrame.src=bridgeUrl.toString();document.body.append(remoteBridgeFrame);
  return remoteBridgeReadyPromise;
}
async function remoteBridgeCall(endpoint,operation,payload={}){
  const nonce=[...crypto.getRandomValues(new Uint8Array(16))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  const requestId=crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const callback=`__fastMaiaRelay_${requestId.replace(/-/g,'_')}`;
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');let settled=false;
    const cleanup=()=>{if(settled)return;settled=true;clearTimeout(timer);script.remove();delete window[callback];};
    const timer=setTimeout(()=>{cleanup();reject(new Error('O serviço do Google não respondeu a tempo.'));},20000);
    window[callback]=response=>{if(response?.source!=='fastmaia-apps-script-relay'||response.nonce!==nonce||response.requestId!==requestId)return;cleanup();response.error?reject(new Error(response.error)):resolve(response.result);};
    script.onerror=()=>{cleanup();reject(new Error('Não foi possível acessar o Apps Script. Confira se o app da web está publicado para acesso por link.'));};
    const url=new URL(endpoint);url.searchParams.set('operation',operation);url.searchParams.set('callback',callback);url.searchParams.set('nonce',nonce);url.searchParams.set('requestId',requestId);
    for(const [key,value] of Object.entries(payload))if(value!==undefined&&value!==null)url.searchParams.set(key,String(value));
    script.src=url.toString();document.head.append(script);
  });
}
async function startRemoteReaderPairing(){
  const modal=byId('remotePairModal'),status=byId('remotePairStatus');modal.classList.remove('hidden');status.textContent='Criando sessão temporária…';byId('remotePairQr').innerHTML='';
  const endpoint=remoteReaderEndpoint();
  if(location.protocol!=='https:'){status.textContent='Para conectar a câmera do celular, publique e abra o FAST MAIA em um endereço HTTPS. Esta página foi aberta localmente e o QR não funcionaria no celular.';return;}
  if(!endpoint){status.innerHTML='Cole o endereço do Apps Script em <b>Ajustes → Leitor remoto</b> e salve. A sessão ainda não foi criada.';return;}
  try{
    const session=await remoteBridgeCall(endpoint,'create');if(!/^[a-f0-9]{32}$/i.test(session.ticket||''))throw new Error('O Apps Script retornou uma sessão inválida.');
    await remoteBridgeCall(endpoint,'join',{ticket:session.ticket,role:'desktop'});remoteDesktopTicket=session.ticket;remoteDesktopScanCursor=0;
    const pairUrl=new URL(location.href);pairUrl.search='';pairUrl.hash='';pairUrl.searchParams.set('m','l');pairUrl.searchParams.set('t',session.ticket);
    const qrSvg=makeQrSvg(pairUrl.toString());if(!qrSvg.startsWith('<svg'))throw new Error('O endereço do pareamento não coube no QR. Confira a URL padrão do Apps Script.');
    byId('remotePairQr').innerHTML=qrSvg;status.textContent='QR pronto · leia com a câmera do celular para conectar.';
    clearInterval(remoteDesktopPollTimer);remoteDesktopPollTimer=setInterval(pollRemoteDesktopScans,900);
  }catch(error){status.textContent=`Não foi possível iniciar o leitor remoto. ${error.message||'Verifique a configuração e a rede.'}`;}
}
function handleRemoteDesktopMessage(payload){
  let message;try{message=JSON.parse(payload);}catch{return;}
  if(message.type==='connected'&&message.role==='phone'){byId('remotePairStatus').textContent='Celular conectado · pronto para ler códigos.';toast('Celular conectado como leitor.','success');return false;}
  if(message.type==='scan'){
    const code=cleanCode(message.code).slice(0,80),input=byId('backlogScanInput');
    if(!code){byId('remotePairStatus').textContent='O celular enviou um código vazio. Tente ler novamente.';return false;}
    showScreen('backlog');input.value=code;input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true}));
    const found=currentBacklog().some(entry=>entry.order.id===code);
    byId('remotePairStatus').textContent=found?`Código ${code} recebido e processado no campo de bipagem.`:`Código ${code} recebido, mas não está no backlog ativo da base carregada.`;
    if(found)toast(`Bipagem recebida do celular: ${code}.`,'success');else toast(`O código ${code} não foi localizado no backlog atual.`,'error');
    return found;
  }
  return false;
}
async function pollRemoteDesktopScans(){
  if(remoteDesktopPolling||!remoteDesktopTicket||byId('remotePairModal').classList.contains('hidden'))return;remoteDesktopPolling=true;
  try{const endpoint=remoteReaderEndpoint(),result=await remoteBridgeCall(endpoint,'pollScans',{ticket:remoteDesktopTicket,after:remoteDesktopScanCursor});if(result.phone&&byId('remotePairStatus').textContent.includes('QR pronto'))byId('remotePairStatus').textContent='Celular conectado · pronto para ler códigos.';for(const item of result.items||[]){const found=handleRemoteDesktopMessage(JSON.stringify({type:'scan',code:item.code}));remoteDesktopScanCursor=item.seq;await remoteBridgeCall(endpoint,'ack',{ticket:remoteDesktopTicket,seq:item.seq,found});}}
  catch(error){byId('remotePairStatus').textContent=`Conexão interrompida: ${error.message||'gere outro QR.'}`;clearInterval(remoteDesktopPollTimer);remoteDesktopPollTimer=0;}
  finally{remoteDesktopPolling=false;}
}
async function closeRemoteReaderPairing(){clearInterval(remoteDesktopPollTimer);remoteDesktopPollTimer=0;if(remoteDesktopTicket){try{await remoteBridgeCall(remoteReaderEndpoint(),'close',{ticket:remoteDesktopTicket});}catch{}}remoteDesktopTicket='';byId('remotePairModal').classList.add('hidden');byId('remotePairQr').innerHTML='';}
function remotePhoneEndpoint(){const value=INITIAL_PARAMS.get('e')||'';return validRelayEndpoint(value)?value:remoteReaderEndpoint();}
async function connectRemoteReaderPhone(){
  const status=byId('remoteReaderStatus'),ticket=INITIAL_PARAMS.get('t')||'',endpoint=remotePhoneEndpoint();
  if(!/^[A-Za-z0-9_-]{32}$/.test(ticket)||!endpoint){status.textContent='QR inválido ou sessão expirada. Gere outro QR no computador.';return;}
  try{await remoteBridgeCall(endpoint,'join',{ticket,role:'phone'});remotePhoneConnected=true;status.textContent='Celular conectado ao computador. Ative a câmera para ler.';clearInterval(remotePhonePollTimer);remotePhonePollTimer=setInterval(pollRemotePhoneAcks,900);}
  catch(error){status.textContent=`Não foi possível conectar: ${error.message||'gere outro QR no computador.'}`;stopRemoteCamera();}
}
async function pollRemotePhoneAcks(){
  if(remotePhonePolling||!remotePhoneConnected)return;remotePhonePolling=true;
  try{const endpoint=remotePhoneEndpoint(),ticket=INITIAL_PARAMS.get('t')||'',result=await remoteBridgeCall(endpoint,'pollAcks',{ticket,after:remotePhoneAckCursor});for(const item of result.items||[]){remotePhoneAckCursor=item.seq;byId('remoteReaderLastScan').textContent=item.found?'Bipagem confirmada no computador.':'Código recebido, mas não encontrado no backlog ativo.';playTone(item.found?920:260,item.found ? .09 : .18);}}
  catch(error){remotePhoneConnected=false;clearInterval(remotePhonePollTimer);remotePhonePollTimer=0;byId('remoteReaderStatus').textContent=`Sessão encerrada: ${error.message||'gere outro QR no computador.'}`;stopRemoteCamera();}
  finally{remotePhonePolling=false;}
}
async function toggleRemoteCamera(){
  if(remoteCameraStream){stopRemoteCamera();return;}
  if(!navigator.mediaDevices?.getUserMedia||!('BarcodeDetector'in window)){toast('Este navegador não oferece câmera para leitura. Use Chrome ou Edge atualizado.','error');return;}
  try{const AudioContextType=window.AudioContext||window.webkitAudioContext;if(AudioContextType){audioContext ||= new AudioContextType();audioContext.resume();audioUnlocked=true;playTone(720,.07);}const supported=await BarcodeDetector.getSupportedFormats(),formats=['qr_code','ean_13','ean_8','upc_a','upc_e','code_128','code_39','itf','codabar','data_matrix','pdf417','aztec'].filter(format=>supported.includes(format));remoteCameraDetector=new BarcodeDetector(formats.length?{formats}:{});remoteCameraStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});const video=byId('remoteCameraVideo');video.srcObject=remoteCameraStream;await video.play();byId('remoteReaderCameraPanel').classList.remove('hidden');byId('remoteCameraButton').textContent='Desativar câmera';byId('remoteReaderStatus').textContent=`Câmera ativa · formatos disponíveis: ${formats.join(', ')||'automáticos'}. Aponte para o código.`;remoteCameraActive=true;remoteCameraLoop();}
  catch(error){stopRemoteCamera();byId('remoteReaderStatus').textContent='A câmera não abriu. Permita o acesso e tente novamente.';console.warn('Leitor remoto:',error);}
}
async function remoteCameraLoop(){
  if(!remoteCameraActive||!remoteCameraStream)return;
  try{const video=byId('remoteCameraVideo');if(video.readyState>=2){const results=await remoteCameraDetector.detect(video),code=results[0]?.rawValue?.trim()||'';if(code){remoteLastSeenAt=Date.now();if(code!==remoteLastCode){remoteLastCode=code;remoteLastSentAt=Date.now();sendRemoteReaderCode(code);}}else if(Date.now()-remoteLastSeenAt>1200)remoteLastCode='';}}
  catch(error){console.warn('Falha na leitura remota:',error);}
  if(remoteCameraActive)setTimeout(remoteCameraLoop,180);
}
function stopRemoteCamera(){remoteCameraActive=false;remoteCameraStream?.getTracks().forEach(track=>track.stop());remoteCameraStream=null;remoteCameraDetector=null;byId('remoteReaderCameraPanel')?.classList.add('hidden');if(byId('remoteCameraButton'))byId('remoteCameraButton').textContent='Ativar câmera traseira';}
function sendRemoteReaderCode(raw){
  const code=cleanCode(raw).trim();if(!code||code.length>80){byId('remoteReaderStatus').textContent='Código vazio ou longo demais.';return;}
  if(!remotePhoneConnected){byId('remoteReaderStatus').textContent='Sem conexão com o computador. Gere outro QR e conecte novamente.';return;}
  const endpoint=remotePhoneEndpoint(),ticket=INITIAL_PARAMS.get('t')||'';byId('remoteReaderLastScan').textContent=`Lido: ${code} · aguardando confirmação do computador…`;remoteBridgeCall(endpoint,'scan',{ticket,code}).then(()=>{byId('remoteReaderStatus').textContent='Código enviado. Aguardando confirmação da bipagem.';}).catch(error=>{byId('remoteReaderStatus').textContent=`Falha no envio: ${error.message||'gere outro QR.'}`;});
}
function sendRemoteManualCode(){sendRemoteReaderCode(byId('remoteManualCode').value);byId('remoteManualCode').value='';}
function setBacklogFilter(type,value){if(type==='action')byId('backlogActionFilter').value=value;else if(type==='reason'){byId('backlogReasonFilter').value=value;byId('backlogGroupBy').value='reason';}else byId('backlogRetentionFilter').value=value;renderBacklog();}
function resetBacklogFilters(){['backlogSearch','backlogDateFrom','backlogDateTo'].forEach(id=>byId(id).value='');['backlogDateBasis','backlogRetentionFilter','backlogShipperFilter','backlogCourierFilter','backlogReasonFilter','backlogActionFilter','backlogGroupBy'].forEach(id=>byId(id).value=id==='backlogDateBasis'?'last':id==='backlogGroupBy'?'retention':'all');renderBacklog();}
function focusBacklogScanner(){showScreen('backlog');setTimeout(()=>byId('backlogScanInput')?.focus({preventScroll:true}),30);}
function scanBacklogCode(code){code=cleanCode(code);if(!code)return;const item=currentBacklog().find(entry=>entry.order.id===code);
  if(!item){const known=store.orders[code];byId('backlogScanFeedback').textContent=known?`${code}: pedido existe, mas já está finalizado ou fora do backlog ativo.`:`${code}: código não encontrado na base ativa.`;byId('backlogScanFeedback').classList.add('error');byId('backlogCurrentItem').classList.add('hidden');playTone(260,.2);}
  else{selectBacklogOrder(code);const panel=byId('backlogCurrentItem');panel.classList.remove('hidden');panel.innerHTML=`<div><strong>${escapeHtml(item.order.id)} · ${escapeHtml(item.actionLabel)}</strong><small>Último bipe: ${escapeHtml(item.status)} · ${escapeHtml(item.retentionText)} sem movimento · ${item.reasons.length?escapeHtml(item.reasons.at(-1).reason):'sem motivo de falha registrado'}</small></div><button class="backlog-action-button" onclick="nextBacklogOrder('${safeAttr(item.order.id)}')">Próxima ocorrência →</button>`;byId('backlogScanFeedback').textContent=`Peça exibida · leia o JMS no sistema da transportadora. Última base ${item.order.lastBase||item.order.city||'não informada'} · ${item.responsible||'sem entregador informado'}.`;byId('backlogScanFeedback').classList.remove('error');playTone(920,.08);if(audioUnlocked&&store.settings.feedback==='voice')speak(`${item.actionLabel}. ${item.retentionText} sem movimentação.`);}
  byId('backlogScanInput').value='';setTimeout(()=>byId('backlogScanInput')?.focus({preventScroll:true}),30);
}
function backlogManualScan(){scanBacklogCode(byId('backlogScanInput').value);}
function exportBacklogCsv(){
  const items=getFilteredBacklog();if(!items.length){toast('Não há peças nesta seleção para exportar.');return;}const quote=value=>'"'+String(value??'').replace(/"/g,'""')+'"';const headers=['codigo','destinatario','cidade','embarcador','ultimo_bipe','ultima_operacao','dias_sem_movimentacao','chegada_base','data_prevista','entregador','tentativas_falhas','motivos','retorno_a_base','acao_sugerida'];
  const lines=[headers.map(quote).join(';'),...items.map(item=>[item.order.id,item.order.name,item.order.city,item.order.shipper,item.status,item.lastActivity?.toISOString()||'',item.days===null?'':item.days,item.baseArrival?.toISOString()||'',item.forecast?.toISOString()||'',item.responsible,item.failureCount,item.reasons.map(reason=>`${reason.attempt}ª: ${reason.reason}`).join(' | '),item.returnedToBase?'sim':'não',item.actionLabel].map(quote).join(';'))];downloadText(`fast-maia-backlog-${new Date().toISOString().slice(0,10)}.csv`,'\ufeff'+lines.join('\r\n'),'text/csv;charset=utf-8');
}
function makeQrSvg(text){
  const data=[...new TextEncoder().encode(String(text))];let version=1;const layouts=[[19,7],[34,10],[55,15],[80,20],[108,26]];while(version<=layouts.length&&data.length>(version===1?17:version===2?32:version===3?53:version===4?78:106))version++;if(version>5)return'<small>JMS longo demais para o QR offline</small>';
  const [dataCount,eccCount]=layouts[version-1],bits=[];function put(value,length){for(let i=length-1;i>=0;i--)bits.push((value>>>i)&1);}put(4,4);put(data.length,8);data.forEach(byte=>put(byte,8));for(let i=0;i<Math.min(4,dataCount*8-bits.length);i++)bits.push(0);while(bits.length%8)bits.push(0);const codewords=[];for(let i=0;i<bits.length;i+=8){let byte=0;for(let j=0;j<8;j++)byte=(byte<<1)|(bits[i+j]||0);codewords.push(byte);}let pad=0;while(codewords.length<dataCount)codewords.push(pad++%2?0x11:0xec);
  const exp=Array(512),log=Array(256);let x=1;for(let i=0;i<255;i++){exp[i]=x;log[x]=i;x<<=1;if(x&0x100)x^=0x11d;}for(let i=255;i<512;i++)exp[i]=exp[i-255];const mul=(a,b)=>!a||!b?0:exp[log[a]+log[b]];let generator=[1];for(let i=0;i<eccCount;i++){const next=Array(generator.length+1).fill(0);generator.forEach((coefficient,index)=>{next[index]^=coefficient;next[index+1]^=mul(coefficient,exp[i]);});generator=next;}const remainder=Array(eccCount).fill(0);for(const byte of codewords){const factor=byte^remainder.shift();remainder.push(0);for(let i=0;i<eccCount;i++)remainder[i]^=mul(generator[i+1],factor);}const stream=[...codewords,...remainder];
  const size=17+version*4,matrix=Array.from({length:size},()=>Array(size).fill(false)),reserved=Array.from({length:size},()=>Array(size).fill(false));function set(x,y,dark){if(x>=0&&x<size&&y>=0&&y<size){matrix[y][x]=!!dark;reserved[y][x]=true;}}function finder(cx,cy){for(let dy=-1;dy<=7;dy++)for(let dx=-1;dx<=7;dx++){const xx=cx+dx,yy=cy+dy;if(xx<0||xx>=size||yy<0||yy>=size)continue;const dark=dx>=0&&dx<=6&&dy>=0&&dy<=6&&(dx===0||dx===6||dy===0||dy===6||(dx>=2&&dx<=4&&dy>=2&&dy<=4));set(xx,yy,dark);}}
  finder(0,0);finder(size-7,0);finder(0,size-7);for(let i=8;i<size-8;i++){set(i,6,i%2===0);set(6,i,i%2===0);}if(version>=2){const c=size-7;for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)set(c+dx,c+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1);}
  const format=(1<<3),bch=format<<10;let rem=bch;for(let bit=14;bit>=10;bit--)if((rem>>>bit)&1)rem^=0x537<<(bit-10);const formatBits=((format<<10)|rem)^0x5412;for(let i=0;i<15;i++){const dark=((formatBits>>>i)&1)!==0;let fx,fy;if(i<6){fx=8;fy=i;}else if(i<8){fx=8;fy=i+1;}else if(i===8){fx=7;fy=8;}else{fx=14-i;fy=8;}set(fx,fy,dark);if(i<8)set(size-1-i,8,dark);else set(8,size-15+i,dark);}set(8,size-8,true);
  let bitIndex=0,up=true;for(let right=size-1;right>=1;right-=2){if(right===6)right=5;for(let vert=0;vert<size;vert++){const y=up?size-1-vert:vert;for(let j=0;j<2;j++){const xx=right-j;if(reserved[y][xx])continue;let dark=bitIndex<stream.length*8?((stream[Math.floor(bitIndex/8)]>>>(7-bitIndex%8))&1)!==0:false;bitIndex++;if((xx+y)%2===0)dark=!dark;matrix[y][xx]=dark;}}up=!up;}
  let path='';for(let y=0;y<size;y++)for(let xx=0;xx<size;xx++)if(matrix[y][xx])path+=`M${xx+4} ${y+4}h1v1h-1z`;const total=size+8;return`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="QR Code JMS ${escapeHtml(text)}"><rect width="${total}" height="${total}" fill="#fff"/><path d="${path}" fill="#09090b"/></svg>`;
}
function renderAll(){renderHeader();renderOverview();renderSession();renderLoadBoard();renderLocationBoard();renderRouteRules();renderCustomers();renderHistory();renderStorageInfo();renderBacklog();}
function renderHeader(){
  const orderCount=Object.keys(store.orders).length,hasBase=orderCount>0;byId('baseStatus').textContent=store.hasUserBase?`${orderCount} pedidos na base`:`Base de demonstração · ${orderCount} exemplos`;byId('baseDot').classList.toggle('online',hasBase);byId('baseCountPill').textContent=`${orderCount} pedidos`;
  const online=navigator.onLine;byId('networkDot').className=online?'online':'offline';byId('networkLabel').textContent=online?'Conectado':'Offline';byId('footerSync').textContent=online?'Dados locais disponíveis':'Offline · usando base local';
}
function renderOverview(){
  const today=store.events.filter(eventIsToday),arrivals=today.filter(e=>e.mode==='CHEGADA').length,departures=today.filter(e=>e.mode==='SAÍDA').length;
  byId('metricOrders').textContent=Object.keys(store.orders).length;byId('metricArrivals').textContent=arrivals;byId('metricDepartures').textContent=departures;byId('metricRoutes').textContent=store.routes.length;
  const groups=groupOrders('route').slice(0,4);byId('overviewRoutes').innerHTML=groups.length?groups.map(({label,orders,route})=>{
    const volumes=orders.reduce((n,o)=>n+volumeCount(o),0),cap=Number(route?.capacity)||0,pct=cap?Math.round(volumes/cap*100):Math.round(orders.length/Math.max(1,Object.keys(store.orders).length)*100),bar=Math.min(pct,100),color=route?.color||colorFor(label),status=cap?(pct>100?'Acima do limite':pct===100?'Capacidade completa':pct>=80?'Próximo do limite':'Dentro da capacidade'):`${pct}% da base`;
    return `<article class="overview-route" style="border-left-color:${safeColor(color)}"><div class="overview-route-top"><div><strong>${escapeHtml(label)}</strong><small>${orders.length} pedidos · ${volumes} volumes${route?.courier?' · '+escapeHtml(route.courier):''}</small></div><span class="overview-percent">${cap?`${pct}%`:`${orders.length}`}</span></div><div class="meter"><i class="${pct>100?'over':pct>=80&&cap?'warning':''}" style="width:${bar}%;background:${pct>100?'var(--red)':pct>=80&&cap?'var(--amber)':safeColor(color)}"></i></div><small>${status}</small></article>`;
  }).join(''):'<div class="empty-state">Nenhum pedido carregado.</div>';
}
function renderResult(order,code,ok,route,duplicate=false){
  const card=byId('resultCard');card.classList.toggle('waiting',!code);card.classList.toggle('not-found',!!code&&!ok);card.classList.toggle('found',ok);
  byId('resultCode').textContent=code?`JMS ${code}${duplicate?' · repetido':''}`:'';
  byId('resultStatus').textContent=!code?'AGUARDANDO LEITURA':ok?'PEDIDO ENCONTRADO':'NÃO ENCONTRADO';
  if(ok){byId('resultLabel').textContent=visualLabel(order,route);byId('resultSpeechPreview').textContent=speakText(order,route);byId('resultRoute').textContent=route?.name||fallbackGroup(order);byId('resultCourier').textContent=[order.city,order.neighborhood,order.street||order.address,route?.courier||order.courier].filter(Boolean).join(' · ')||order.cep||'Destino identificado';}
  else if(code){byId('resultLabel').textContent='Código não encontrado';byId('resultSpeechPreview').textContent='Confira o código ou atualize a base de pedidos.';byId('resultRoute').textContent='Verificar base';byId('resultCourier').textContent='Nenhuma correspondência para este JMS';}
  else{byId('resultLabel').textContent='Bipe um pacote';byId('resultSpeechPreview').textContent='O destino será anunciado em português.';byId('resultRoute').textContent='—';byId('resultCourier').textContent='Aguardando código JMS';}
}
function playTone(frequency=880,duration=.095){
  try{const AudioContextType=window.AudioContext||window.webkitAudioContext;if(!AudioContextType)return;audioContext ||= new AudioContextType();audioContext.resume();const osc=audioContext.createOscillator(),gain=audioContext.createGain();osc.type='sine';osc.frequency.value=frequency;gain.gain.setValueAtTime(.0001,audioContext.currentTime);gain.gain.exponentialRampToValueAtTime(.13,audioContext.currentTime+.012);gain.gain.exponentialRampToValueAtTime(.0001,audioContext.currentTime+duration);osc.connect(gain);gain.connect(audioContext.destination);osc.start();osc.stop(audioContext.currentTime+duration+.02);}catch(err){console.warn('Áudio indisponível.',err);}
}
function speak(text){
  if(!audioUnlocked||store.settings.feedback!=='voice'||!('speechSynthesis'in window))return;
  speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(text);utterance.lang='pt-BR';utterance.rate=Number(store.settings.rate)||1;
  const chosen=preferredBrazilianVoice();if(chosen)utterance.voice=chosen;speechSynthesis.speak(utterance);
}
function preferredBrazilianVoice(){
  if(!('speechSynthesis'in window))return null;
  const voices=speechSynthesis.getVoices(),selected=voices.find(voice=>voice.name===store.settings.voiceName);
  return selected||voices.find(voice=>/^google/i.test(voice.name)&&/pt[-_]BR/i.test(voice.lang))||voices.find(voice=>/pt[-_]BR/i.test(voice.lang))||voices.find(voice=>/^pt/i.test(voice.lang))||null;
}
async function unlockAudio(){
  try{audioContext ||= new AudioContext();await audioContext.resume();audioUnlocked=true;byId('audioUnlock').classList.add('unlocked');byId('audioUnlock').innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-volume"></use></svg><span>Áudio ativo</span>';playTone(720,.07);if('speechSynthesis'in window){speechSynthesis.cancel();const test=new SpeechSynthesisUtterance('Áudio ativado. FAST MAIA pronto.');test.lang='pt-BR';test.rate=Number(store.settings.rate)||1;const voice=preferredBrazilianVoice();if(voice)test.voice=voice;speechSynthesis.speak(test);}toast('Voz e áudio ativados neste aparelho.','success');}
  catch{toast('O navegador não conseguiu ativar o áudio.','error');}
}
function recordScan(code,source='manual'){
  code=cleanCode(code);if(!code)return;
  const now=Date.now(),previous=duplicateReads.get(code);if(store.settings.repeatGuard&&previous&&now-previous<DUPLICATE_WINDOW_MS)return;duplicateReads.set(code,now);
  processScan(code,source);
}
async function processScan(code,source){
  let order=store.orders[code]||Object.values(store.orders).find(item=>item.id===code);if(order)order=await resolveCep(order);
  const ok=!!order,route=ok?matchRoute(order):null,duplicate=store.events.some(e=>e.code===code&&e.mode===currentMode&&eventIsToday(e));
  renderResult(order,code,ok,route,duplicate);
  const event={code,mode:currentMode,ok,name:order?.name||'',label:ok?visualLabel(order,route):'',route:ok?route?.name||fallbackGroup(order):'',address:ok?order.address||[order.street,order.neighborhood,order.city,order.cep].filter(Boolean).join(', '):'',time:new Date().toISOString(),volume:order?.volume||'1'};
  store.events.unshift(event);if(store.events.length>1200)store.events.length=1200;persist();
  if(ok){if(store.settings.feedback!=='silent')playTone(920,.09);if(store.settings.feedback==='voice')speak(speakText(order,route));}
  else{if(store.settings.errorSound==='low')playTone(260,.22);if(store.settings.errorSound==='low'&&audioUnlocked)speak('Código não encontrado. Verifique a base.');}
  if(source!=='camera'){if(byId('scanInput').value.trim()===code)byId('scanInput').value='';setTimeout(refocusScanner,30);}
}
function manualScan(){recordScan(byId('scanInput').value,'manual');}
function focusScanner(){showScreen('reader');setTimeout(()=>byId('scanInput').focus({preventScroll:true}),25);}
function refocusScanner(){if(byId('screen-reader').classList.contains('active'))byId('scanInput').focus({preventScroll:true});}
byId('scanInput').addEventListener('keydown',event=>{
  if((event.key==='Enter'||event.key==='Tab')&&byId('scanInput').value.trim()){event.preventDefault();recordScan(byId('scanInput').value,'hid');}
});
byId('backlogScanInput').addEventListener('keydown',event=>{
  if((event.key==='Enter'||event.key==='Tab')&&byId('backlogScanInput').value.trim()){event.preventDefault();scanBacklogCode(byId('backlogScanInput').value);}
});
async function toggleCamera(){
  if(cameraStream){stopCamera();return;}
  if(!navigator.mediaDevices?.getUserMedia){toast('A câmera precisa de HTTPS ou localhost.','error');return;}
  if(!('BarcodeDetector'in window)){toast('Este navegador não oferece leitura nativa de código. Use leitor USB/Bluetooth ou Chrome/Edge atualizado.','error');return;}
  try{
    const supported=await BarcodeDetector.getSupportedFormats(),formats=['qr_code','ean_13','code_128','code_39'].filter(name=>supported.includes(name));if(!formats.length)throw new Error('Nenhum formato suportado.');
    cameraDetector=new BarcodeDetector({formats});cameraStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    const video=byId('cameraVideo');video.srcObject=cameraStream;await video.play();byId('cameraPanel').classList.remove('hidden');byId('cameraButton').classList.add('camera-on');byId('cameraButtonText').textContent='Desativar câmera';cameraLoopActive=true;cameraLoop();
  }catch(error){stopCamera();toast('Não foi possível abrir a câmera. Confira permissão, HTTPS e leitor óptico.','error');console.warn(error);}
}
async function cameraLoop(){
  if(!cameraLoopActive||!cameraStream)return;
  try{const detections=await cameraDetector.detect(byId('cameraVideo'));if(detections.length)recordScan(detections[0].rawValue,'camera');}
  catch(error){console.warn('Falha ao ler imagem da câmera.',error);}
  if(cameraLoopActive)requestAnimationFrame(cameraLoop);
}
function stopCamera(){
  cameraLoopActive=false;if(cameraStream)cameraStream.getTracks().forEach(track=>track.stop());cameraStream=null;cameraDetector=null;const video=byId('cameraVideo');if(video)video.srcObject=null;byId('cameraPanel').classList.add('hidden');byId('cameraButton')?.classList.remove('camera-on');if(byId('cameraButtonText'))byId('cameraButtonText').textContent='Ativar câmera';
}
function eventDestination(order){const route=matchRoute(order);return route?.name||fallbackGroup(order);}
function groupOrders(by){
  const groups=new Map();for(const order of Object.values(store.orders)){
    const route=matchRoute(order);let label='';
    if(by==='route')label=route?.name||fallbackGroup(order);
    else if(by==='address')label=order.address||[order.street,order.neighborhood,order.city,order.cep].filter(Boolean).join(', ')||'Endereço pendente';
    else if(by==='neighborhood')label=order.neighborhood||'Bairro pendente da consulta de CEP';
    else if(by==='street')label=order.street||(order.address?order.address.split(',')[0].trim():'')||'Rua pendente da consulta de CEP';
    else if(by==='courier')label=route?.courier||order.courier||'Sem entregador';
    if(!groups.has(label))groups.set(label,{label,orders:[],route:route||null});groups.get(label).orders.push(order);
  }
  return [...groups.values()].sort((a,b)=>b.orders.reduce((s,o)=>s+volumeCount(o),0)-a.orders.reduce((s,o)=>s+volumeCount(o),0));
}
function renderLoadBoard(){
  if(!byId('loadBoard'))return;const by=byId('groupBy').value,groups=groupOrders(by),total=Object.keys(store.orders).length,volumes=Object.values(store.orders).reduce((sum,o)=>sum+volumeCount(o),0);
  byId('loadOrders').textContent=total;byId('loadVolumes').textContent=volumes;byId('loadGroups').textContent=groups.length;
  byId('loadNote').textContent=by==='route'?'Barras mostram ocupação da capacidade definida em cada rota. Sem limite, mostram a participação no total de pedidos.':`Grupos separados por ${({address:'endereço',neighborhood:'bairro',courier:'entregador'})[by]}. Bairros/ruas podem depender da consulta por CEP.`;
  byId('loadBoard').innerHTML=groups.length?groups.map(group=>renderLoadCard(group,total,by==='route')).join(''):'<div class="empty-state">Importe uma base para visualizar a carga.</div>';
}
function renderLocationBoard(){
  if(!byId('locationBoard'))return;const by=byId('locationBy').value==='street'?'street':'neighborhood',groups=groupOrders(by),total=Object.keys(store.orders).length;
  byId('locationGroups').textContent=groups.length;byId('locationOrders').textContent=total;
  byId('locationBoard').innerHTML=groups.length?groups.map(group=>renderLoadCard(group,total,false)).join(''):'<div class="empty-state">Importe uma base para visualizar bairros e ruas.</div>';
}
function renderLoadCard(group,total,showCapacity){
  const count=group.orders.length,volumes=group.orders.reduce((sum,o)=>sum+volumeCount(o),0),capacity=showCapacity?Number(group.route?.capacity)||0:0,percent=capacity?Math.round(volumes/capacity*100):Math.round(count/Math.max(1,total)*100),bar=Math.min(100,percent),color=group.route?.color||colorFor(group.label),status=capacity?(percent>100?'Acima do limite':percent===100?'Capacidade completa':percent>=80?'Próximo do limite':'Dentro da capacidade'):`${percent}% da base`;
  const items=group.orders.slice().sort((a,b)=>String(a.name).localeCompare(String(b.name),'pt-BR'));
  return `<article class="load-card" style="border-left-color:${safeColor(color)}"><div class="load-head"><strong><i class="load-dot" style="background:${safeColor(color)}"></i>${escapeHtml(group.label)}</strong><div class="load-count"><b>${count}</b><small>pedidos · ${volumes} vol.</small></div></div><div class="meter"><i class="${percent>100?'over':percent>=80&&capacity?'warning':''}" style="width:${bar}%;${capacity?'background:var(--pink)':''}"></i></div><div class="load-meta"><span>${capacity?`${volumes} de ${capacity} volumes`:status}</span><strong>${capacity?`${percent}%`:status}</strong></div>${capacity?`<div class="load-meta"><span>${status}</span><span>Capacidade ${capacity}</span></div>`:''}<details><summary>Ver pacotes (${count})</summary><div class="load-items">${items.map(o=>`<div class="load-order"><b>${escapeHtml(o.id)}</b> · ${escapeHtml(o.name||'Destinatário não informado')}<br><small>${escapeHtml(o.address||[o.street,o.neighborhood,o.city,o.cep].filter(Boolean).join(', ')||'Endereço não informado')}</small></div>`).join('')}</div></details></article>`;
}
function showRouteTab(tab){
  const ids={load:'routeTabLoad',location:'routeTabLocation',rules:'routeTabRules',customers:'routeTabCustomers'};
  Object.entries(ids).forEach(([key,id])=>byId(id).classList.toggle('hidden',key!==tab));document.querySelectorAll('[data-route-tab]').forEach(btn=>btn.classList.toggle('active',btn.dataset.routeTab===tab));
  if(tab==='load')renderLoadBoard();if(tab==='location')renderLocationBoard();if(tab==='rules')renderRouteRules();if(tab==='customers')renderCustomers();
}
function openRouteForm(route=null){
  showScreen('routes');showRouteTab('rules');const form=byId('routeFormPanel');form.classList.remove('hidden');byId('routeFormTitle').textContent=route?'Editar rota':'Criar rota';byId('routeId').value=route?.id||'';byId('routeName').value=route?.name||'';byId('routeCriterion').value=route?.criterion||'neighborhood';byId('routeValues').value=(route?.values||[]).join(', ');byId('routeCourierInput').value=route?.courier||'';byId('routeCapacityInput').value=route?.capacity||'';byId('routeColorInput').value=route?.color||'#EC4899';byId('routeName').focus({preventScroll:true});
}
function closeRouteForm(){byId('routeFormPanel').classList.add('hidden');}
function saveRoute(){
  const id=byId('routeId').value,name=byId('routeName').value.trim(),criterion=byId('routeCriterion').value,values=byId('routeValues').value.split(',').map(x=>x.trim()).filter(Boolean),courier=byId('routeCourierInput').value.trim(),capacity=Number(byId('routeCapacityInput').value)||0,color=byId('routeColorInput').value;
  if(!name||!values.length){toast('Informe o nome da rota e um ou mais valores.','error');return;}
  const item={id:id||crypto.randomUUID?.()||String(Date.now()),name,criterion,values,courier,capacity,color};if(id){const at=store.routes.findIndex(r=>r.id===id);if(at>=0)store.routes[at]=item;}else store.routes.push(item);
  closeRouteForm();persist();toast('Rota salva.','success');
}
function renderRouteRules(){
  const labels={city:'Município',neighborhood:'Bairro',cep:'Prefixo de CEP',street:'Rua',customer:'Destinatário',address:'Endereço'};
  byId('routeRulesList').innerHTML=store.routes.length?store.routes.map((route,index)=>{const count=Object.values(store.orders).filter(order=>matchRoute(order)?.id===route.id).length;return `<article class="rule-card" style="border-left-color:${safeColor(route.color)}"><div><strong><i class="load-dot" style="background:${safeColor(route.color)}"></i>${escapeHtml(route.name)}</strong><small>${escapeHtml(labels[route.criterion]||route.criterion)}: ${escapeHtml((route.values||[]).join(', '))} · ${count} pedidos${route.capacity?` · limite ${route.capacity} volumes`:''}${route.courier?` · entregador ${escapeHtml(route.courier)}`:''}</small></div><div class="rule-actions"><button onclick="moveRoute(${index},-1)" aria-label="Mover para cima">↑</button><button onclick="moveRoute(${index},1)" aria-label="Mover para baixo">↓</button><button onclick="editRoute(${index})" aria-label="Editar rota">Editar</button><button class="delete-rule" onclick="deleteRoute('${safeAttr(route.id)}')" aria-label="Excluir rota">Excluir</button></div></article>`;}).join(''):'<div class="empty-state">Nenhuma rota configurada. Crie regras por bairro, cidade, rua, cliente ou CEP.</div>';
}
function editRoute(index){const route=store.routes[index];if(route)openRouteForm(route);}
function moveRoute(index,step){const next=index+step;if(next<0||next>=store.routes.length)return;[store.routes[index],store.routes[next]]=[store.routes[next],store.routes[index]];persist();}
function deleteRoute(id){store.routes=store.routes.filter(route=>route.id!==id);persist();toast('Rota removida.');}
function renderCustomers(){
  const groups=new Map();Object.values(store.orders).forEach(order=>{if(!order.name)return;const key=norm(order.name)+'|'+norm(order.address||order.street||order.cep);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(order);});
  const repeats=[...groups.values()].filter(list=>list.length>1).sort((a,b)=>b.length-a.length);
  byId('customerGroups').innerHTML=repeats.length?repeats.map(list=>`<article class="load-card"><div class="load-head"><strong>${escapeHtml(list[0].name)}</strong><div class="load-count"><b>${list.length}</b><small>pedidos</small></div></div><div class="load-meta"><span>${escapeHtml(list[0].address||[list[0].street,list[0].neighborhood,list[0].city,list[0].cep].filter(Boolean).join(', ')||'Endereço pendente')}</span></div><details><summary>Ver pedidos</summary><div class="load-items">${list.map(order=>`<div class="load-order"><b>${escapeHtml(order.id)}</b> · ${escapeHtml(order.content||'Conteúdo não informado')}</div>`).join('')}</div></details></article>`).join(''):'<div class="empty-state">Nenhum nome e endereço repetido na base.</div>';
}
function renderSession(){
  const today=store.events.filter(eventIsToday),arrivals=today.filter(e=>e.mode==='CHEGADA'),departures=today.filter(e=>e.mode==='SAÍDA'),unknown=today.filter(e=>!e.ok);
  byId('sessionArrivals').textContent=arrivals.length;byId('sessionDepartures').textContent=departures.length;byId('sessionUnknown').textContent=unknown.length;
  const recent=today.slice(0,8);byId('sessionList').innerHTML=recent.length?recent.map(event=>`<article class="session-item ${event.ok?'':'unknown'}"><i class="event-dot"></i><div><b>${escapeHtml(event.label||event.code)}</b><small>${escapeHtml(event.code)} · ${escapeHtml(event.name||'Pedido não encontrado')}</small></div><time>${new Date(event.time).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})}</time></article>`).join(''):'<div class="empty-state small-empty">Nenhuma leitura nesta sessão.</div>';
}
function setHistoryFilter(filter){currentFilter=filter;document.querySelectorAll('[data-filter]').forEach(button=>button.classList.toggle('active',button.dataset.filter===filter));renderHistory();}
function renderHistory(){
  const rows=store.events.filter(event=>currentFilter==='all'||(currentFilter==='unknown'?!event.ok:event.mode===currentFilter));byId('historyCount').textContent=`${rows.length} ${rows.length===1?'evento':'eventos'}`;
  byId('historyList').innerHTML=rows.length?rows.slice(0,500).map(event=>`<article class="history-row"><span class="history-time">${new Date(event.time).toLocaleString('pt-BR',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit'})}</span><span class="history-event"><span class="event-status ${event.ok?'valid':'invalid'}"><i></i>${event.ok?escapeHtml(event.mode):'Não encontrado'}</span></span><span class="history-code">${escapeHtml(event.code)}</span><span class="history-name">${escapeHtml(event.name||'—')}</span><span class="history-destination">${escapeHtml(event.label||event.route||'—')}<small>${event.ok?' · '+escapeHtml(event.address||''):''}</small></span></article>`).join(''):'<div class="empty-state">Nenhum evento para este filtro.</div>';
}
function exportHistoryCsv(){
  if(!store.events.length){toast('Não há leituras para exportar.');return;}
  const quote=value=>'"'+String(value??'').replace(/"/g,'""')+'"',headers=['codigo','nome','etiqueta','status','etapa','rota','endereco','data_hora'];
  const lines=[headers.map(quote).join(';'),...store.events.map(event=>[event.code,event.name,event.label,event.ok?'encontrado':'nao_encontrado',event.mode,event.route,event.address,new Date(event.time).toLocaleString('pt-BR')].map(quote).join(';'))];
  const url=URL.createObjectURL(new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'})),link=document.createElement('a');link.href=url;link.download=`fast-maia-historico-${new Date().toISOString().slice(0,10)}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function renderStorageInfo(){byId('storageInfo').textContent=`${Object.keys(store.orders).length} pedidos · ${Object.keys(store.cep).length} CEPs guardados · ${store.events.length} eventos no histórico deste navegador.`;}
function refreshVoiceOptions(){
  if(!('speechSynthesis'in window))return;const select=byId('voiceSelect'),voices=speechSynthesis.getVoices().filter(v=>/^pt(-|_)/i.test(v.lang)).sort((a,b)=>Number(/^google/i.test(b.name)&&/pt[-_]BR/i.test(b.lang))-Number(/^google/i.test(a.name)&&/pt[-_]BR/i.test(a.lang)));select.innerHTML='<option value="">Automática · prioriza Google pt-BR</option>'+voices.map(v=>`<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} · ${escapeHtml(v.lang)}</option>`).join('');select.value=store.settings.voiceName||'';
}
function updateRateLabel(){byId('voiceRateValue').textContent=`${Number(byId('voiceRate').value).toFixed(2)}×`;}
function saveSettings(){
  store.settings.feedback=byId('feedbackMode').value;store.settings.speakField=byId('speakField').value;store.settings.voiceName=byId('voiceSelect').value;store.settings.rate=Number(byId('voiceRate').value);store.settings.errorSound=byId('errorSound').value;store.settings.defaultGroup=byId('defaultGroup').value;store.settings.repeatGuard=byId('repeatGuard').checked;persist();toast('Ajustes salvos.','success');
}
function previewFeedback(){if(store.settings.feedback==='beep')playTone(920,.1);else if(store.settings.feedback==='voice'){audioUnlocked=true;speak('Rota Centro, módulo dois, nível um.');}}
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));}
function safeAttr(value){return String(value??'').replace(/[^A-Za-z0-9_-]/g,'');}
function safeColor(value){return /^#[0-9a-f]{6}$/i.test(String(value??''))?String(value):'#EC4899';}
function setNetworkState(){renderHeader();}
window.addEventListener('online',setNetworkState);window.addEventListener('offline',setNetworkState);
function importTemplateRows(){return DEMO_ROWS.map(row=>({...row}));}
function downloadTemplateCsv(){
  const content='codigo,nome,etiqueta,fala,Município de Destino,CEP destino,Nome do destinatário,Conteúdo do pacote,Bairro,Rua,Quantidade de volumes\nDEMO-001,Ana Souza,ROTA CENTRO · M02 · N1,"Centro, módulo dois, nível um",São Paulo,01302000,Ana Souza,Acessório eletrônico,Centro,Rua da Consolação,1\n';
  downloadText('modelo-fast-maia.csv','\ufeff'+content,'text/csv;charset=utf-8');
}
function downloadExampleXlsx(){const link=document.createElement('a');link.href='Modelo-FAST-MAIA.xlsx';link.download='Modelo-FAST-MAIA.xlsx';link.click();}
function downloadSharedModel(kind){const file=kind==='routes'?'modelo-rotas-compartilhadas.csv':'modelo-registro-bases.csv';const link=document.createElement('a');link.href=file;link.download=file;link.click();}
function downloadText(filename,text,type){const url=URL.createObjectURL(new Blob([text],{type})),link=document.createElement('a');link.href=url;link.download=filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1500);}
function catalogUrl(){return INITIAL_PARAMS.get('catalogo')||store.settings.catalogUrl||localGet('fastmaia-catalog-url');}
function isGoogleCsvUrl(value){try{const url=new URL(value);return url.protocol==='https:'&&['docs.google.com','docs.googleusercontent.com'].includes(url.hostname);}catch{return false;}}
function saveBaseCatalog(){
  const url=byId('baseCatalogUrl').value.trim();if(!isGoogleCsvUrl(url)){toast('Use o link HTTPS CSV publicado do Google Sheets.','error');return;}
  store.settings.catalogUrl=url;persist();loadBaseCatalog(true);
}
async function loadBaseCatalog(showMessage=false){
  const url=catalogUrl();if(!url)return;
  if(byId('baseCatalogUrl'))byId('baseCatalogUrl').value=url;
  if(!isGoogleCsvUrl(url)){if(byId('catalogStatus'))byId('catalogStatus').textContent='O catálogo precisa ser um CSV HTTPS publicado pelo Google Sheets.';return;}
  try{
    if(byId('catalogStatus'))byId('catalogStatus').textContent='Carregando catálogo compartilhado…';
    const response=await fetch(url,{cache:'no-store'});if(!response.ok)throw new Error('Google Sheets não respondeu.');
    const rows=parseCsv(await response.text());
    sharedBases=rows.map(row=>({id:readField(row,'id_base','id'),name:readField(row,'nome_base','base','nome'),appName:readField(row,'nome_aplicativo','app','nome_app')||'FAST MAIA',logo:readField(row,'logo_url','logo'),ordersUrl:readField(row,'url_pedidos_csv','pedidos_csv','url_csv_pedidos'),routesUrl:readField(row,'url_rotas_csv','rotas_csv','url_csv_rotas'),feedback:readField(row,'modo_retorno'),speakField:readField(row,'informacao_falada','informação_falada'),voiceName:readField(row,'voz_ptbr','voz'),rate:readField(row,'velocidade'),errorSound:readField(row,'retorno_nao_encontrado','som_nao_encontrado'),defaultGroup:readField(row,'agrupamento_padrao'),active:!['0','false','nao','não','inativo'].includes(norm(readField(row,'ativa','ativo','active')))})).filter(base=>base.id&&base.name&&base.ordersUrl&&base.active);
    const select=byId('sharedBaseSelect');if(select){select.innerHTML=sharedBases.length?sharedBases.map(base=>`<option value="${escapeHtml(base.id)}">${escapeHtml(base.name)}</option>`).join(''):'<option value="">Nenhuma base ativa no catálogo</option>';}
    if(!sharedBases.length){if(byId('catalogStatus'))byId('catalogStatus').textContent='Catálogo carregado, mas nenhuma linha ativa tem id, nome e URL de pedidos.';return;}
    const selectedId=ACTIVE_BASE_ID!=='local'?ACTIVE_BASE_ID:(select?.value||sharedBases[0].id);
    if(select&&sharedBases.some(base=>base.id===selectedId))select.value=selectedId;
    selectedSharedBase=sharedBases.find(base=>base.id===selectedId)||sharedBases[0];
    if(ACTIVE_BASE_ID==='local'){
      if(OPERATOR_MODE){openBase(selectedSharedBase.id,true);return;}
      if(byId('catalogStatus'))byId('catalogStatus').textContent=`Catálogo carregado · ${sharedBases.length} base(s) disponível(is). Escolha uma base para abrir sua administração ou bipagem.`;
      return;
    }
    applyBaseBrand(selectedSharedBase);applyBaseSettings(selectedSharedBase);populateControls();await syncSelectedBase(false);
    if(byId('catalogStatus'))byId('catalogStatus').textContent=`Catálogo atualizado · ${sharedBases.length} base(s) disponível(is) · ${selectedSharedBase.name}`;
    if(byId('operatorLinkStatus'))byId('operatorLinkStatus').textContent='Para a equipe, compartilhe o link “Abrir bipagem” com a base selecionada.';
    if(showMessage)toast(`Base ${selectedSharedBase.name} carregada.`, 'success');
  }catch(error){if(byId('catalogStatus'))byId('catalogStatus').textContent=error.message||'Falha ao carregar catálogo. Verifique publicação e CORS.';if(showMessage)toast('Não foi possível carregar o catálogo de bases.','error');}
}
async function syncSelectedBase(showMessage=false){
  if(!selectedSharedBase)return;
  const base=selectedSharedBase;if(!isGoogleCsvUrl(base.ordersUrl))throw new Error(`A URL de pedidos da base ${base.name} não é um CSV Google HTTPS.`);
  const response=await fetch(base.ordersUrl,{cache:'no-store'});if(!response.ok)throw new Error(`Falha ao buscar pedidos de ${base.name}.`);
  const rows=parseCsv(await response.text()),count=updateOrders(rows,true);store.settings.sheetUrl=base.ordersUrl;store.hasUserBase=true;
  store.routes=[];
  if(base.routesUrl&&isGoogleCsvUrl(base.routesUrl)){
    const routeResponse=await fetch(base.routesUrl,{cache:'no-store'});if(routeResponse.ok){const routeRows=parseCsv(await routeResponse.text());store.routes=routeRows.map((row,index)=>({id:readField(row,'id_rota','id')||`shared-${index}`,name:readField(row,'nome_rota','rota','nome'),criterion:readField(row,'criterio','critério')||'neighborhood',values:readField(row,'valores','valor').split(/[;,|]/).map(value=>value.trim()).filter(Boolean),courier:readField(row,'entregador','courier'),capacity:Number(readField(row,'capacidade_volumes','capacidade'))||0,color:/^#[0-9a-f]{6}$/i.test(readField(row,'cor','color'))?readField(row,'cor','color'):'#EC4899'})).filter(route=>route.name&&route.values.length);}
  }
  persist();if(showMessage)toast(`Base sincronizada: ${count} pedidos.`, 'success');
}
function applyBaseBrand(base){
  const appName=base.appName||'FAST MAIA';document.title=`${appName} · ${base.name}`;
  document.querySelectorAll('.brand strong,.mobile-brand strong').forEach(element=>element.textContent=appName);
  document.querySelectorAll('.brand small').forEach(element=>element.textContent=base.name.toLocaleUpperCase('pt-BR'));
  if(byId('mobileSubtitle'))byId('mobileSubtitle').textContent=base.name;
  document.querySelectorAll('.brand-mark').forEach(mark=>{
    const initial=(appName.trim()[0]||'F').toLocaleUpperCase('pt-BR');mark.textContent=initial;
    if(base.logo)try{const logo=new URL(base.logo);if(logo.protocol==='https:'){const image=document.createElement('img');image.src=logo.href;image.alt=base.name;mark.textContent='';mark.appendChild(image);}}catch{}
  });
}
function applyBaseSettings(base){
  const valid={feedback:['voice','beep','silent'],speakField:['label','neighborhood','street','customer','route'],errorSound:['low','silent'],defaultGroup:['city','neighborhood','street','customer','address']};
  for(const [key,allowed] of Object.entries(valid)){const value=base[key];if(value&&allowed.includes(value))store.settings[key]=value;}
  if(base.voiceName)store.settings.voiceName=base.voiceName;
  const rate=Number(base.rate);if(Number.isFinite(rate)&&rate>=.9&&rate<=1.3)store.settings.rate=rate;
}
function openBase(baseId,operator){
  const url=new URL(location.href);url.searchParams.set('base',baseId);url.searchParams.set('catalogo',catalogUrl());
  if(operator)url.searchParams.set('modo','operacao');else url.searchParams.delete('modo');
  url.pathname=url.pathname.replace(/(?:index|operacao)\.html$/,'')+(operator?'operacao.html':'index.html');location.href=url.href;
}
function openSelectedBase(operator){
  const id=byId('sharedBaseSelect')?.value;if(!id){toast('Carregue o catálogo e escolha uma base.','error');return;}
  openBase(id,operator);
}
function shareOperatorLink(){
  const id=byId('sharedBaseSelect')?.value;if(!id||!catalogUrl()){toast('Carregue o catálogo e escolha uma base.','error');return;}
  const url=new URL('operacao.html',location.href);url.searchParams.set('modo','operacao');url.searchParams.set('base',id);url.searchParams.set('catalogo',catalogUrl());
  if(navigator.clipboard?.writeText)navigator.clipboard.writeText(url.href).then(()=>toast('Link de bipagem copiado.','success')).catch(()=>{if(byId('operatorLinkStatus'))byId('operatorLinkStatus').textContent=url.href;});
  else if(byId('operatorLinkStatus'))byId('operatorLinkStatus').textContent=url.href;
}
async function syncSheet(manual=false){
  const url=byId('sheetUrl').value.trim()||store.settings.sheetUrl;if(!url){if(manual)toast('Cole a URL CSV publicada do Google Sheets.','error');return;}
  if(syncBusy)return;syncBusy=true;byId('syncStatus').textContent='Sincronizando planilha…';
  try{const response=await fetch(url,{cache:'no-store'});if(!response.ok)throw new Error('Falha ao buscar CSV');const rows=parseCsv(await response.text()),count=updateOrders(rows,true);store.settings.sheetUrl=url;store.hasUserBase=true;localStorage.setItem(STORE_KEY,JSON.stringify(store));byId('syncStatus').textContent=`Base sincronizada: ${count} pedidos · ${new Date().toLocaleTimeString('pt-BR')}`;toast(`Google Sheets atualizado: ${count} pedidos.`,'success');}
  catch(error){byId('syncStatus').textContent='Falha de rede/CORS. Confirme a publicação como CSV e tente novamente.';if(manual)toast('Não foi possível sincronizar a planilha.','error');}
  finally{syncBusy=false;}
}
function saveSheetSettings(){store.settings.sheetUrl=byId('sheetUrl').value.trim();store.settings.syncSeconds=Number(byId('syncEvery').value)||0;persist();startAutoSync();byId('syncStatus').textContent=store.settings.sheetUrl?'Conexão salva. A sincronização roda enquanto a página estiver aberta.':'Sem URL: importação local continua disponível.';toast(store.settings.sheetUrl?'Conexão salva.':'Frequência salva.','success');}
function startAutoSync(){clearInterval(syncTimer);if(store.settings.sheetUrl&&store.settings.syncSeconds>0)syncTimer=setInterval(()=>syncSheet(false),store.settings.syncSeconds*1000);}
function populateControls(){
  byId('sheetUrl').value=store.settings.sheetUrl||'';byId('syncEvery').value=String(store.settings.syncSeconds);byId('feedbackMode').value=store.settings.feedback;byId('speakField').value=store.settings.speakField;byId('voiceRate').value=store.settings.rate;byId('errorSound').value=store.settings.errorSound;byId('defaultGroup').value=store.settings.defaultGroup;byId('repeatGuard').checked=store.settings.repeatGuard;byId('remoteReaderEndpoint').value=remoteReaderEndpoint();byId('remoteEndpointStatus').textContent='Endereço preenchido. A conexão será verificada ao iniciar o pareamento.';updateRateLabel();refreshVoiceOptions();
}
function registerServiceWorker(){if('serviceWorker'in navigator&&/^https?:$/.test(location.protocol))navigator.serviceWorker.register('./sw.js').catch(error=>console.warn('Service Worker indisponível.',error));}
function boot(){
  if(OPERATOR_MODE)document.body.classList.add('operator-mode');
  if(REMOTE_READER_MODE){document.body.classList.add('remote-reader-mode');byId('remoteReaderScreen').classList.remove('hidden');}
  if(OPERATOR_MODE)document.querySelector('link[rel="manifest"]').href='manifest-operacao.webmanifest';
  try{if(INITIAL_PARAMS.get('catalogo'))localStorage.setItem('fastmaia-catalog-url',INITIAL_PARAMS.get('catalogo'));if(INITIAL_PARAMS.get('base'))localStorage.setItem('fastmaia-operator-base',INITIAL_PARAMS.get('base'));}catch{}
  populateControls();renderAll();setMode('CHEGADA');setNetworkState();startAutoSync();registerServiceWorker();
  if(byId('baseCatalogUrl')&&store.settings.catalogUrl)byId('baseCatalogUrl').value=store.settings.catalogUrl;
  loadBaseCatalog(false);setInterval(()=>{if(catalogUrl())loadBaseCatalog(false);},60000);
  if(OPERATOR_MODE)showScreen('reader');
  window.addEventListener('message',remoteBridgeMessage);
  if(REMOTE_READER_MODE)connectRemoteReaderPhone();
  if('speechSynthesis'in window)speechSynthesis.addEventListener?.('voiceschanged',refreshVoiceOptions);
  if(!REMOTE_READER_MODE)setTimeout(()=>byId('appSplash')?.classList.add('is-hidden'),650);
}
byId('remoteManualCode').addEventListener('keydown',event=>{if(event.key==='Enter'&&byId('remoteManualCode').value.trim()){event.preventDefault();sendRemoteManualCode();}});
window.addEventListener('pagehide',()=>{stopRemoteCamera();clearInterval(remotePhonePollTimer);clearInterval(remoteDesktopPollTimer);remoteBridgeFrame?.remove();});
boot();

