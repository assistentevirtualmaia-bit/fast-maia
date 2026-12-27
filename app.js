/* FAST MAIA — triagem last mile, execução local/offline e interface web. */
'use strict';

const INITIAL_PARAMS = new URLSearchParams(location.search);
const ACTIVE_BASE_ID = INITIAL_PARAMS.get('base') || (INITIAL_PARAMS.get('modo')==='operacao'?localGet('fastmaia-operator-base'):'') || 'local';
const STORE_KEY = ACTIVE_BASE_ID === 'local' ? 'fastmaia-pwa-v1' : `fastmaia-pwa-v1:${encodeURIComponent(ACTIVE_BASE_ID)}`;
const LEGACY_KEY = 'fastmaia-v1';
const OPERATOR_MODE = new URLSearchParams(location.search).get('modo') === 'operacao';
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

function loadStore(){
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if(saved){
      return {orders:saved.orders||{},routes:saved.routes||[],events:saved.events||[],cep:saved.cep||{},settings:{...DEFAULT_SETTINGS,...(saved.settings||{})},hasUserBase:saved.hasUserBase!==false};
    }
    const old = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
    if(old){
      const orders = {};
      Object.values(old.orders||{}).forEach(o=>{if(o?.id)orders[String(o.id)]={...o,label:o.label||o.route||o.city||'',speech:o.speech||o.neighborhood||o.city||''}});
      const events = (old.events||[]).map(e=>({code:e.code,mode:e.mode||'CHEGADA',ok:e.ok!==false,name:e.o?.name||'',label:e.o?e.o.label||e.o.street||e.o.city:'',route:e.o?e.o.route||e.o.city:'',address:e.o?e.o.address||e.o.street||'':'',time:e.time||new Date().toISOString(),volume:e.o?.volume||'1'}));
      const routes=(old.routes||[]).map(route=>({...route,criterion:route.criterion||({city:'city',bairro:'neighborhood',rua:'street',cliente:'customer',endereco:'address'}[route.by]||'neighborhood'),color:route.color||'#EC4899'}));
      const oldSpeak=old.settings?.speak,voiceMap={bairro:'neighborhood',rua:'street',cliente:'customer',rota:'route'};
      return {orders,routes,events,cep:old.cep||{},settings:{...DEFAULT_SETTINGS,...(old.settings||{}),speakField:old.settings?.speakField||voiceMap[oldSpeak]||'label',syncSeconds:old.settings?.syncSeconds??60},hasUserBase:true};
    }
  } catch(err){ console.warn('Base local anterior não pôde ser lida.',err); }
  const orders={};DEMO_ROWS.forEach(r=>{const o=mapRow(r);orders[o.id]=o});
  return {orders,routes:[],events:[],cep:{},settings:{...DEFAULT_SETTINGS},hasUserBase:false};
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
  const title={triage:'Triagem last mile',reader:'Câmera e leitor',routes:'Rotas e carga',base:'Base de pedidos',history:'Histórico da sessão',settings:'Administração'}[name]||'FAST MAIA';
  if(byId('mobileSubtitle'))byId('mobileSubtitle').textContent=title;
  window.scrollTo({top:0,behavior:'smooth'});
  if(name==='reader')setTimeout(()=>byId('scanInput').focus({preventScroll:true}),100);
  if(name==='routes'){renderLoadBoard();renderLocationBoard();}
  if(name==='settings')refreshVoiceOptions();
}
function setMode(mode){currentMode=mode;byId('arrivalMode').classList.toggle('selected',mode==='CHEGADA');byId('departureMode').classList.toggle('selected',mode==='SAÍDA');}
function toast(message,type='info'){
  const el=document.createElement('div');el.className=`toast ${type}`;el.textContent=message;byId('toastStack').appendChild(el);setTimeout(()=>el.remove(),3600);
}
function norm(value){return String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim()}
function cleanCode(value){return String(value??'').trim().replace(/\r|\n/g,'')}
function readField(row,...aliases){
  const keys=Object.keys(row);for(const alias of aliases){const key=keys.find(k=>norm(k)===norm(alias));if(key!==undefined&&row[key]!==undefined&&row[key]!==null&&String(row[key]).trim()!=='')return String(row[key]).trim();}return '';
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
  const volume=readField(raw,'Quantidade de volumes','volumes','volume');
  return {id:String(id),name,content,city,cep,neighborhood,street,address,label,speech,courier,volume,raw};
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
  try{byId('fileStatus').textContent='Lendo arquivo…';const rows=await readFileRows(file),count=updateOrders(rows,true);byId('fileStatus').textContent=`${count} pedidos importados de ${file.name}.`;toast(`Base atualizada: ${count} pedidos.`,'success');}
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
function renderAll(){renderHeader();renderOverview();renderSession();renderLoadBoard();renderLocationBoard();renderRouteRules();renderCustomers();renderHistory();renderStorageInfo();}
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
  try{audioContext ||= new AudioContext();audioContext.resume();const osc=audioContext.createOscillator(),gain=audioContext.createGain();osc.type='sine';osc.frequency.value=frequency;gain.gain.setValueAtTime(.0001,audioContext.currentTime);gain.gain.exponentialRampToValueAtTime(.13,audioContext.currentTime+.012);gain.gain.exponentialRampToValueAtTime(.0001,audioContext.currentTime+duration);osc.connect(gain);gain.connect(audioContext.destination);osc.start();osc.stop(audioContext.currentTime+duration+.02);}catch(err){console.warn('Áudio indisponível.',err);}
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
  byId('sheetUrl').value=store.settings.sheetUrl||'';byId('syncEvery').value=String(store.settings.syncSeconds);byId('feedbackMode').value=store.settings.feedback;byId('speakField').value=store.settings.speakField;byId('voiceRate').value=store.settings.rate;byId('errorSound').value=store.settings.errorSound;byId('defaultGroup').value=store.settings.defaultGroup;byId('repeatGuard').checked=store.settings.repeatGuard;updateRateLabel();refreshVoiceOptions();
}
function registerServiceWorker(){if('serviceWorker'in navigator&&/^https?:$/.test(location.protocol))navigator.serviceWorker.register('./sw.js').catch(error=>console.warn('Service Worker indisponível.',error));}
function boot(){
  if(OPERATOR_MODE)document.body.classList.add('operator-mode');
  if(OPERATOR_MODE)document.querySelector('link[rel="manifest"]').href='manifest-operacao.webmanifest';
  try{if(INITIAL_PARAMS.get('catalogo'))localStorage.setItem('fastmaia-catalog-url',INITIAL_PARAMS.get('catalogo'));if(INITIAL_PARAMS.get('base'))localStorage.setItem('fastmaia-operator-base',INITIAL_PARAMS.get('base'));}catch{}
  populateControls();renderAll();setMode('CHEGADA');setNetworkState();startAutoSync();registerServiceWorker();
  if(byId('baseCatalogUrl')&&store.settings.catalogUrl)byId('baseCatalogUrl').value=store.settings.catalogUrl;
  loadBaseCatalog(false);setInterval(()=>{if(catalogUrl())loadBaseCatalog(false);},60000);
  if(OPERATOR_MODE)showScreen('reader');
  if('speechSynthesis'in window)speechSynthesis.addEventListener?.('voiceschanged',refreshVoiceOptions);
  setTimeout(()=>byId('appSplash')?.classList.add('is-hidden'),650);
}
boot();

