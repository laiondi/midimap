import assert from 'node:assert/strict';
import jpeg from 'npm:jpeg-js@0.4.4';
// @deno-types="npm:@types/pngjs@6.0.5"
import { PNG } from 'npm:pngjs@7.0.0';
import { Buffer } from 'node:buffer';

// Se importa el punto de entrada real sin abrir un servidor durante las pruebas.
const serve = Deno.serve;
Deno.serve = (() => ({})) as unknown as typeof Deno.serve;
let handle: (request: Request) => Promise<Response>;
try { handle = (await import('../supabase/functions/subir-foto/index.ts')).handleImageRequest; }
finally { Deno.serve = serve; }
const uid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const jpg = new Uint8Array(jpeg.encode({ width:2,height:2,data:new Uint8Array([20,80,200,255,20,80,200,255,20,80,200,255,20,80,200,255]) },85).data);
const image = new PNG({width:2,height:2,colorType:6});
image.data = Buffer.from([20,80,200,0,20,80,200,128,20,80,200,255,20,80,200,255]);
const png = new Uint8Array(PNG.sync.write(image,{colorType:6,inputColorType:6}));
const categories = ['sexual','violence','violence/graphic','self-harm'];
function provider(score=0.001) {
  return { results:[{ flagged:score>0.2,categories:Object.fromEntries(categories.map(k=>[k,score>0.2])),category_scores:Object.fromEntries(categories.map(k=>[k,score])),category_applied_input_types:Object.fromEntries(categories.map(k=>[k,['image']])) }] };
}
type Settings={target?:string;body?:Uint8Array;type?:string;key?:string|null;status?:number;payload?:unknown;denyAds?:boolean;invalidToken?:boolean;action?:string;bucket?:string;};
async function run(settings:Settings={}) {
  const vars=['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_PUBLISHABLE_KEYS','SUPABASE_SECRET_KEYS','OPENAI_API_KEY'];
  const before=new Map(vars.map(k=>[k,Deno.env.get(k)]));
  Deno.env.set('SUPABASE_URL','https://qa.supabase.co');Deno.env.set('SUPABASE_ANON_KEY','sb_publishable_prueba');Deno.env.set('SUPABASE_SERVICE_ROLE_KEY','sb_secret_prueba');
  Deno.env.delete('SUPABASE_PUBLISHABLE_KEYS');Deno.env.delete('SUPABASE_SECRET_KEYS');
  if(settings.key===null)Deno.env.delete('OPENAI_API_KEY');else Deno.env.set('OPENAI_API_KEY',settings.key||'clave-de-prueba');
  const original=globalThis.fetch, originalWarn=console.warn;
  const calls:Array<{name:string;data?:any}>=[], logs:string[]=[];
  let uploaded:Uint8Array|undefined;
  const target=settings.target||'ficha';
  const bucket=settings.bucket||(target==='patrocinio'?'fotos-patrocinios':'fotos-fichas');
  const reservation={id,bucket,ruta:`${uid}/${id}.${target==='patrocinio'?'png':'jpg'}`,version:1};
  const json=(data:unknown,status=200)=>Response.json(data,{status});
  console.warn=(...args:unknown[])=>{logs.push(args.map(String).join(' '));};
  globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const req=new Request(input,init), url=new URL(req.url);
    if(url.origin==='https://api.openai.com') {
      assert.equal(url.pathname,'/v1/moderations');
      assert.equal(req.headers.get('Authorization'),'Bearer '+(settings.key||'clave-de-prueba').trim());
      const data=await req.json();calls.push({name:'openai',data});
      assert.equal(data.model,'omni-moderation-latest');assert.equal(data.input[0].type,'image_url');assert.match(data.input[0].image_url.url,/^data:image\/jpeg;base64,/);
      return json(settings.payload??provider(),settings.status||200);
    }
    assert.equal(url.origin,'https://qa.supabase.co','Ninguna prueba puede llamar a un servicio real');
    if(url.pathname==='/auth/v1/user') {calls.push({name:'auth'});return settings.invalidToken?json({msg:'Sesión inválida'},401):json({id:uid,email:'qa@example.test',aud:'authenticated',created_at:new Date().toISOString(),user_metadata:{}});}
    if(url.pathname.includes('/rest/v1/rpc/')) {
      const name=url.pathname.split('/').at(-1)!;const data=await req.json();calls.push({name,data});
      if(name==='reservar_imagen_moderada') {
        if(settings.denyAds&&data.p_destino==='patrocinio')return json({code:'42501',message:'La publicidad requiere Gestión con segundo factor.'},403);
        return json(reservation);
      }
      if(name==='preparar_reanalisis_imagen')return json(reservation);
      if(name==='registrar_publicidad_verificada') {assert.equal(bucket,'fotos-patrocinios');assert.match(data.p_sha256,/^[a-f0-9]{64}$/);return json({...reservation,estado:'aprobada'});}
      if(name==='registrar_analisis_imagen')return json({...reservation,estado:data.p_estado,version:2});
      throw Error('RPC inesperado: '+name);
    }
    if(url.pathname.startsWith('/storage/v1/object/')) {
      if(req.method==='GET'){calls.push({name:'download'});return new Response(new Uint8Array(settings.body||jpg),{headers:{'Content-Type':'image/jpeg'}});}
      uploaded=new Uint8Array(await req.arrayBuffer());calls.push({name:'upload',data:{bucket,upsert:req.headers.get('x-upsert')}});return json({Key:bucket+'/'+reservation.ruta,Id:id});
    }
    throw Error('Ruta inesperada de prueba: '+url.pathname);
  }) as typeof fetch;
  try {
    const request=settings.action?new Request('https://qa.test/subir-foto',{method:'POST',headers:{Authorization:'Bearer usuario-de-prueba','Content-Type':'application/json'},body:JSON.stringify({id,version:1,accion:settings.action})}):new Request('https://qa.test/subir-foto',{method:'POST',headers:{Authorization:'Bearer usuario-de-prueba','Content-Type':settings.type||(target==='patrocinio'?'image/png':'image/jpeg'),'x-midi-imagen':target,...(target==='patrocinio'?{}:{'x-midi-consentimiento':'imagenes-2026-12-01'})},body:new Uint8Array(settings.body||(target==='patrocinio'?png:jpg))});
    const response=await handle(request),data=await response.json();
    return {status:response.status,data,calls,logs,uploaded};
  } finally {globalThis.fetch=original;console.warn=originalWarn;for(const key of vars){const old=before.get(key);if(old===undefined)Deno.env.delete(key);else Deno.env.set(key,old);}}
}
Deno.test('publicidad de Gestión: lista sin IA ni consentimiento, conservando la transparencia del PNG',async()=>{
  const r=await run({target:'patrocinio',key:null});assert.equal(r.status,201);assert.equal(r.data.estado,'aprobada');
  assert.ok(!r.calls.some(c=>c.name==='openai'||c.name==='registrar_analisis_imagen'));assert.ok(r.calls.some(c=>c.name==='registrar_publicidad_verificada'));
  const decoded=PNG.sync.read(Buffer.from(r.uploaded!));assert.equal(decoded.data[3],0);assert.equal(decoded.data[7],128);
});
Deno.test('simular destino publicidad no permite a un usuario esquivar la autorización',async()=>{
  const r=await run({target:'patrocinio',denyAds:true});assert.equal(r.status,403);assert.ok(!r.calls.some(c=>['upload','openai','registrar_publicidad_verificada'].includes(c.name)));
});
Deno.test('una sesión inválida se rechaza antes de reservar o guardar',async()=>{
  const r=await run({invalidToken:true});assert.equal(r.status,401);assert.ok(!r.calls.some(c=>c.name==='upload'||c.name==='reservar_imagen_moderada'));
});
Deno.test('publicidad: un archivo falso sigue rechazado y no se habilita',async()=>{
  const r=await run({target:'patrocinio',body:new TextEncoder().encode('<svg>archivo falso</svg>')});assert.equal(r.status,422);
  assert.ok(!r.calls.some(c=>['upload','openai','registrar_publicidad_verificada'].includes(c.name)));assert.equal(r.calls.find(c=>c.name==='registrar_analisis_imagen')?.data.p_estado,'fallida');
});
Deno.test('foto y publicación de usuario: siguen pasando por OpenAI',async()=>{
  for(const target of ['ficha','muro']){const r=await run({target,key:'  clave-de-prueba  '});assert.equal(r.status,201);assert.equal(r.data.estado,'sin_alertas');assert.equal(r.calls.filter(c=>c.name==='openai').length,1);assert.ok(!r.calls.some(c=>c.name==='registrar_publicidad_verificada'));}
});
Deno.test('imagen de usuario con contenido marcado: sigue bloqueada',async()=>{
  const r=await run({payload:provider(.95)});assert.equal(r.status,422);assert.equal(r.data.estado,'bloqueada');assert.equal(r.calls.find(c=>c.name==='registrar_analisis_imagen')?.data.p_estado,'bloqueada');
});
Deno.test('un fallo de clave o límites deja la imagen privada con el motivo preciso',async()=>{
  for(const [status,payload,reason] of [[401,{},'clave_analisis_invalida'],[403,{},'analisis_sin_permiso'],[429,{error:{code:'insufficient_quota'}},'cuota_analisis_agotada'],[429,{},'limite_analisis'],[503,{},'analisis_no_disponible']] as const){
    const r=await run({status,payload});assert.equal(r.status,202);assert.equal(r.data.estado,'pendiente_analisis');assert.deepEqual(r.data.motivos,[reason]);
    assert.equal(r.calls.find(c=>c.name==='registrar_analisis_imagen')?.data.p_estado,'pendiente_analisis');assert.ok(!r.logs.join().includes('clave-de-prueba'));
  }
});
Deno.test('sin clave y con respuesta incompleta se mantiene el cierre seguro',async()=>{
  const missing=await run({key:null});assert.equal(missing.data.estado,'pendiente_analisis');assert.deepEqual(missing.data.motivos,['servicio_no_configurado']);
  const invalid=await run({payload:{results:[{flagged:false}]}});assert.equal(invalid.data.estado,'pendiente_analisis');assert.deepEqual(invalid.data.motivos,['respuesta_analisis_invalida']);
});
Deno.test('recuperar publicidad valida el archivo y evita IA; reanalizar una foto de usuario sigue usando IA',async()=>{
  const ad=await run({target:'patrocinio',action:'reanalizar',body:png,key:null});assert.equal(ad.status,201);assert.equal(ad.data.estado,'aprobada');assert.ok(!ad.calls.some(c=>c.name==='openai'));assert.equal(ad.calls.find(c=>c.name==='upload')?.data.upsert,'true');
  const user=await run({target:'ficha',action:'reanalizar'});assert.equal(user.status,201);assert.ok(user.calls.some(c=>c.name==='openai'));assert.ok(!user.calls.some(c=>c.name==='registrar_publicidad_verificada'));
});
