import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {ProposalStore} from '../src/proposal_store.ts';
import {Store} from '../src/store.ts';
import {HANG_MS} from './support/hang.ts';

const root = new URL('..', import.meta.url).pathname;
const node = process.execPath;
const scope = {principal:'codex-fixture', namespace:'codex-correction'};
const stamp = '2026-12-28T10:00:00Z';
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-codex-correction-'));
  const db = join(dir,'main.sqlite'), queue = join(dir,'proposals.sqlite'), conf = join(dir,'scope.json');
  writeFileSync(conf, JSON.stringify(scope));
  const main = (fn:any) => {const s=new Store(db); try{return fn(s)} finally{s.close()}};
  const proposals = (fn:any) => {const s=new ProposalStore(queue,{mainPath:db}); try{return fn(s)} finally{s.close()}};
  const run = (args:string[], input?:unknown) => spawnSync(node,['--experimental-strip-types','--import','./tests/support/state_dir.ts','src/cli.ts',...args],{cwd:root,encoding:'utf8',timeout:HANG_MS,input:input===undefined?undefined:JSON.stringify(input),env:{...process.env,CORTEX_STATE_DIR:join(dir,'state')}});
  const seed = (text:string) => main((s:Store)=>s.execute(scope,'observe',{text,source_ref:'invented:fixture',observed_at:stamp,idempotency_key:'seed'}).record_id);
  const propose = (op:string,payload:any) => proposals((s:ProposalStore)=>s.create(scope,op,payload));
  const accept = (p:any) => run(['proposals','accept',conf,db,queue,p.proposal_id,'--hash',p.payload_hash,'--json']);
  return {dir,db,queue,conf,main,proposals,run,seed,propose,accept,close:()=>rmSync(dir,{recursive:true,force:true})};
}
const prov = {source_ref:'invented:fixture',observed_at:stamp};

test('corrección: una versión vigente; el texto previo solo aparece en history --with-text', t=>{
  const f=fixture(); t.after(f.close); const id=f.seed('nota vieja inventada');
  const p=f.propose('correct',{record_id:id,expected_version:1,text:'nota nueva inventada',reason:'ajuste inventado',provenance:prov,idempotency_key:'correct-1'});
  const accepted=f.accept(p); assert.equal(accepted.status,0);
  assert.equal(f.main((s:Store)=>s.execute(scope,'get',{record_id:id}).text),null);
  const currentId=JSON.parse(accepted.stdout).applied.record_id;
  assert.equal(f.main((s:Store)=>s.execute(scope,'get',{record_id:currentId}).text),'nota nueva inventada');
  for(const [op,arg] of [['search',{query:'vieja inventada'}],['find',{query:'vieja inventada'}]] as const) {
    const r=f.run([op,f.conf,f.db],arg); assert.doesNotMatch(r.stdout,/nota vieja inventada/);
  }
  for(const op of ['export','status']) {const r=f.run([op,f.conf,f.db],{}); assert.equal(r.status,0); assert.doesNotMatch(r.stdout,/nota vieja inventada/);}
  const hidden=f.run(['proposals','history',f.conf,f.db,f.queue,id,'--json']);
  assert.equal(hidden.status,0); assert.doesNotMatch(hidden.stdout,/nota vieja inventada/);
  const shown=f.run(['proposals','history',f.conf,f.db,f.queue,id,'--with-text','--json']);
  assert.equal(shown.status,0); assert.match(shown.stdout,/nota vieja inventada/);
});

test('una corrección con expected_version obsoleto termina con error y no sustituye la nota',t=>{
  const f=fixture();t.after(f.close);const id=f.seed('única nota inventada');
  const p=f.propose('correct',{record_id:id,expected_version:9,text:'otra nota inventada',reason:'prueba negativa',provenance:prov,idempotency_key:'stale'});
  const r=f.accept(p);assert.notEqual(r.status,0);assert.equal(f.main((s:Store)=>s.execute(scope,'get',{record_id:id}).text),'única nota inventada');
});

test('rechazar una propuesta ya aplicada no comunica que nada cambió',t=>{
  const f=fixture();t.after(f.close);const id=f.seed('origen inventado');
  const p=f.propose('correct',{record_id:id,expected_version:1,text:'destino inventado',reason:'prueba rechazo',provenance:prov,idempotency_key:'reject-after'});
  assert.equal(f.accept(p).status,0);
  const r=f.run(['proposals','reject',f.conf,f.db,f.queue,p.proposal_id,'--json']);
  assert.notEqual(r.status,0);
  assert.equal(f.main((s:Store)=>s.execute(scope,'get',{record_id:id}).text),null);
});

test('la cadena retirada no conserva texto claro en los archivos vecinos',t=>{
  const f=fixture();t.after(f.close);const id=f.seed('secreto de retiro inventado');
  const p=f.propose('revoke',{record_id:id,expected_version:1,reason:'retiro de prueba',provenance:prov,idempotency_key:'withdraw'});
  assert.equal(f.accept(p).status,0);
  const bytes=[f.db,f.queue,...readdirSync(f.dir).filter(x=>x.startsWith('main.sqlite-')).map(x=>join(f.dir,x))].map(x=>{try{return readFileSync(x)}catch{return Buffer.alloc(0)}});
  assert.ok(bytes.every(b=>!b.includes(Buffer.from('secreto de retiro inventado'))));
});
