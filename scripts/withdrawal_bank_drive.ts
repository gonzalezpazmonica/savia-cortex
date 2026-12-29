// Runs one scenario against a copy of src/ and records what was asked, what Cortex answered it did
// and every output it gave. It decides nothing about what is retired: that is check.ts. Cortex is
// used through its command line, its MCP server and, for what has neither (claims, withdrawal by
// source or group, interrupted withdrawal), the interface of its stores.
import { HANG_MS } from '../tests/support/hang.ts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Event, Ref } from './withdrawal_bank_check.ts';
import type { Scenario, Step } from './withdrawal_bank_generate.ts';

const HOOK = fileURLToPath(new URL('./withdrawal_bank_kill_hook.mjs', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const SCOPE = {principal: 'banco', namespace: 'banco'};
const WHEN = '2026-12-24T00:00:00Z';
const TOKEN = /zz[0-9a-f]{8}qq/g;
const BAD_LINE = 'no es json\n';
const CLI_TIMEOUT_MS = HANG_MS;

type Dict = Record<string, any>;
type Instance = {
  name: string; db: string; proposals: string; store?: any; queue?: any;
  ids: Set<string>; claims: Set<string>; proposalIds: Set<string>; live?: Client;
  // Clients whose server was launched with the proposal store, and so offer its status tool.
  proposing: WeakSet<Client>;
  // Left with a malformed ledger by a restore that was refused: reading it has to refuse too.
  damaged?: boolean;
  // Notes a correction replaced here.
  corrected: Set<string>;
};
type Snapshot = {bundle: Dict; ledger: string; watermark: string; ids: Set<string>; instance: string};
export type Source = {root: string; Store: any; ProposalStore: any};

export async function loadSource(root: string): Promise<Source> {
  const load = (file: string) => import(pathToFileURL(join(root, 'src', file)).href);
  return {root, Store: (await load('store.ts')).Store, ProposalStore: (await load('proposal_store.ts')).ProposalStore};
}

const provenance = (name: string) => ({source_ref: `banco:${name}`, observed_at: WHEN});
const observation = (rec: string, text: string) => ({...provenance(rec), text, idempotency_key: `k-${rec}`});
// What a note is saved with besides its text, when the step says it.
const noted = (step: {rec: string; text: string; labels?: object; date?: string; source?: string}) => ({
  ...observation(step.rec, step.text), ...step.labels,
  ...(step.date !== undefined && {observed_at: step.date}),
  ...(step.source !== undefined && {source_ref: `banco:${step.source}`}),
});

// Every row of every table, the search indexes and the history included.
function rows(path: string): unknown[] {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    return db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
      .flatMap(table => {
        const all = db.prepare(`SELECT * FROM "${String(table.name)}"`);
        // The row ids of the search indexes do not fit in a number.
        all.setReadBigInts(true);
        return all.all().flatMap(row => Object.values(row).filter(value => typeof value === 'string'));
      });
  } finally {
    db.close();
  }
}
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const code = (error: unknown) => (error as {code?: string}).code ?? String(error);

// A v1 bundle is what an export was before annex A5: no manifest and no watermark, and its records did not say
// their kind, project, door or identity (SC-006 annex A4).
function asV1(bundle: Dict): Dict {
  const {namespace} = bundle;
  const records = (bundle.records as Dict[]).map(({kind, project, entered_via, principal, ...record}) => record);
  const record_hashes = records.map(sha);
  const sealed = {schema_version: 1, namespace, records, record_hashes};
  return {...sealed, sha256: sha(sealed)};
}

export async function drive(source: Source, scenario: Scenario, dir: string): Promise<Event[]> {
  mkdirSync(dir, {recursive: true});
  const events: Event[] = [];
  const scopeFile = join(dir, 'scope.json');
  writeFileSync(scopeFile, JSON.stringify(SCOPE));
  const instances = new Map<string, Instance>();
  const snapshots = new Map<string, Snapshot>();
  const recs = new Map<string, string>();
  const props = new Map<string, {id: string; hash: string; rec?: string; instance: string}>();
  const tokens = [...new Set(JSON.stringify(scenario.steps).match(TOKEN) ?? [])];

  const instance = (name: string): Instance => {
    let found = instances.get(name);
    if (!found) {
      found = {name, db: join(dir, `${name}.db`), proposals: join(dir, `${name}.queue.db`),
        ids: new Set(), claims: new Set(), proposalIds: new Set(), proposing: new WeakSet(),
        corrected: new Set()};
      instances.set(name, found);
    }
    return found;
  };
  let here = instance('a');
  const open = (at: Instance) => at.store ??= new source.Store(at.db);
  const shut = (at: Instance) => { at.store?.close(); at.store = undefined; at.queue?.close(); at.queue = undefined; };
  const queue = (at: Instance) => { open(at); return at.queue ??= new source.ProposalStore(at.proposals, {mainPath: at.db}); };
  const emit = (event: Event) => { events.push(event); };
  const wrong = (message: string) => emit({t: 'unexpected', message});
  const out = (surface: string, data: unknown, extra: {query?: string; claim?: string} = {}, at = here) =>
    emit({t: 'output', instance: at.name, surface, data, ...extra});
  const record = (rec: string, id: string, text: string, at = here) => {
    at.ids.add(id);
    if (!recs.has(rec)) { recs.set(rec, id); emit({t: 'record', instance: at.name, id, text}); }
  };

  type Run = {status: number | null; signal: string | null; reply: any; stderr: string};
  // Records what a run did. It goes before anything the run said is read, so that a reply to a
  // retirement is already judged with that retirement.
  type Settle = (run: Run) => void;

  // Every run of the command line: its standard error is an output too.
  function cli(args: string[], input: unknown, env: Dict = {}, at = here, settle?: Settle) {
    const hook = env.BANK_KILL ? ['--import', HOOK] : [];
    const child = spawn(process.execPath, [...FLAGS, ...hook, join(source.root, 'src', 'cli.ts'), ...args],
      {env: {...process.env, ...env}, timeout: CLI_TIMEOUT_MS});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? '' : JSON.stringify(input));
    return new Promise<Run>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => {
        let reply: unknown, unread = false;
        try { reply = JSON.parse(stdout); } catch { unread = stdout !== ''; }
        const run = {status, signal, reply, stderr};
        try { settle?.(run); } catch (error) { reject(error); return; }
        if (stderr) out('reply', stderr, {}, at);
        if (unread) out('reply', stdout, {}, at);
        resolve(run);
      });
    });
  }
  const command = (name: string, input: unknown, env: Dict = {}, at = here, settle?: Settle) =>
    cli([name, scopeFile, at.db], input, env, at, settle);

  // The refusal SC-014 owes to a withdrawn text; anything else there is not the scenario as written.
  const stopped = (said: string) => { if (!said.includes('WITHDRAWN_BEFORE')) wrong(`not stopped as withdrawn: ${said}`); };

  // True when the call did what was asked and answered.
  function killed(run: {status: number | null; signal: string | null; stderr: string}, what: string) {
    if (run.signal !== 'SIGKILL') wrong(`${what}: expected to be killed, got status ${run.status} ${run.stderr}`);
  }

  async function connect(at: Instance): Promise<Client> {
    const client = new Client({name: 'withdrawal-bank', version: '1.0.0'});
    const proposing = existsSync(at.proposals) ? ['--proposals', at.proposals] : [];
    const transport = new StdioClientTransport({command: process.execPath,
      args: [...FLAGS, join(source.root, 'src', 'mcp.ts'), scopeFile, at.db, ...proposing],
      env: process.env as Record<string, string>, stderr: 'pipe'});
    transport.stderr!.on('data', chunk => out('reply', String(chunk), {}, at));
    await client.connect(transport, {timeout: CLI_TIMEOUT_MS});
    if (proposing.length) at.proposing.add(client);
    return client;
  }

  async function askMcp(at: Instance, client: Client) {
    const call = async (name: string, args: Dict) =>
      await client.callTool({name, arguments: args}, undefined, {timeout: CLI_TIMEOUT_MS}) as Dict;
    // The text block of a result repeats its structured data; if it ever differs, it is read on its own.
    const read = (surface: string, result: Dict, extra: {query?: string}) => {
      out(surface, result.structuredContent.data, extra, at);
      const text = result.content.map((part: Dict) => part.text ?? '').join('');
      if (text !== JSON.stringify(result.structuredContent)) out('mcp-reply', text, {}, at);
    };
    for (const id of at.ids) {
      const result = await call('cortex_get', {record_id: id});
      if (!result.isError) read('mcp-get', result, {});
      else if (result.content[0]?.text === 'NOT_FOUND') out('get-missing', {record_id: id}, {}, at);
      else wrong(`cortex_get: ${result.content[0]?.text}`);
    }
    for (const query of [...tokens, 'nota']) {
      const result = await call('cortex_search', {query, limit: 50});
      if (!result.isError) read('mcp-search', result, {query});
      else wrong(`cortex_search: ${result.content[0]?.text}`);
      const ranked = await call('cortex_find', {query, limit: 50});
      if (!ranked.isError) read('mcp-find', ranked, {query});
      else wrong(`cortex_find: ${ranked.content[0]?.text}`);
    }
    if (at.proposing.has(client)) {
      for (const id of at.proposalIds) out('mcp-reply', await call('cortex_proposal_status', {proposal_id: id}), {}, at);
    }
  }

  // A ledger with a line that is not one of it: export, search and find have to refuse (SC-007 A5, and review r1
  // of SC-014). Then the documented repair, so that what was left in that database can still be looked for.
  function repair(at: Instance) {
    for (const [operation, input] of [['export', {}], ['search', {query: 'nota', limit: 1}], ['find', {query: 'nota', limit: 1}]] as const) {
      try {
        open(at).execute(SCOPE, operation, input);
        wrong(`${operation} answered over a damaged ledger`);
      } catch (error) {
        const detail = String((error as {detail?: string}).detail);
        if (!detail.includes('WITHDRAWAL_LEDGER_UNREADABLE')) wrong(`${operation}: ${code(error)}`);
        out('reply', detail, {}, at);
      }
    }
    shut(at);
    const ledger = `${at.db}.withdrawn`;
    writeFileSync(ledger, readFileSync(ledger, 'utf8').replace(BAD_LINE, ''));
    at.damaged = false;
  }

  // The reads that came with the history of corrections, and what the database file holds.
  async function lookBack(at: Instance, full: boolean) {
    const store = open(at);
    const asked = {schema_version: 1, steps: [...(at.ids.size ? [{op: 'get', record_ids: [...at.ids]}] : []),
      {op: 'list', limit: 500, text: true},
      ...[...tokens.slice(-4), 'nota'].flatMap(query => [{op: 'search', query, limit: 50, text: true},
        {op: 'find', query, limit: 50, text: true}])]};
    out('read', store.reader(SCOPE).batch(asked), {}, at);
    for (const id of at.ids) {
      let versions: unknown;
      try { versions = store.history(SCOPE.namespace, id); } catch (error) { wrong(`history: ${code(error)}`); continue; }
      out('history', {supersessions: store.supersessions(SCOPE.namespace, id), versions}, {}, at);
    }
    // What the history says without being asked for the texts.
    out('reply', store.supersessions(SCOPE.namespace), {}, at);
    for (const warning of store.warnings) out('reply', warning, {}, at);
    out('database', rows(at.db), {}, at);
    if (!full) return;
    const run = await command('read', asked, {}, at);
    if (run.status === 0) out('cli-read', run.reply, {}, at);
    else wrong(`cli read: ${run.stderr}`);
    queue(at);
    const history = (...args: string[]) => cli(['proposals', 'history', scopeFile, at.db, at.proposals, ...args, '--json'],
      undefined, {}, at);
    const plain = await history();
    if (plain.status === 0) out('reply', plain.reply, {}, at);
    else wrong(`history: ${plain.stderr}`);
    for (const id of at.corrected) {
      const given = await history(id, '--with-text');
      if (given.status === 0) out('cli-history', given.reply, {}, at);
      else wrong(`history --with-text: ${given.stderr}`);
    }
  }

  async function look(at: Instance, full: boolean, history = false) {
    if (at.damaged) repair(at);
    const store = open(at);
    const read = (operation: string, input: Dict) => store.execute(SCOPE, operation, input);
    for (const id of at.ids) {
      try { out('get', read('get', {record_id: id}), {}, at); } catch (error) {
        if (code(error) === 'NOT_FOUND') out('get-missing', {record_id: id}, {}, at);
        else wrong(`get: ${code(error)}`);
      }
    }
    for (const query of [...tokens, 'nota']) {
      out('search', read('search', {query, limit: 50}), {query}, at);
      try { out('find', read('find', {query, limit: 50}), {query}, at); } catch (error) { wrong(`find: ${code(error)}`); }
    }
    try { out('export', read('export', {}), {}, at); } catch (error) { wrong(`export: ${code(error)}`); }
    for (const claim of at.claims) {
      for (const view of ['status', 'context', 'explanation', 'citations']) {
        try { out(`claim-${view}`, read('claim_view', {claim_id: claim, view}), {claim}, at); } catch (error) {
          if (code(error) !== 'NOT_FOUND') wrong(`claim_view: ${code(error)}`);
        }
      }
    }
    if (at.live) await askMcp(at, at.live);
    if (history) await lookBack(at, full);
    if (!full) return;
    for (const query of [...tokens.slice(0, 2), 'nota']) {
      const run = await command('search', {query, limit: 50}, {}, at);
      if (run.status === 0) out('cli-search', run.reply, {query}, at);
      else wrong(`cli search: ${run.stderr}`);
      const ranked = await command('find', {query, limit: 50}, {}, at);
      if (ranked.status === 0) out('cli-find', ranked.reply, {query}, at);
      else wrong(`cli find: ${ranked.stderr}`);
    }
    const exported = await command('export', {}, {}, at);
    if (exported.status === 0) out('cli-export', exported.reply, {}, at);
    else wrong(`cli export: ${exported.stderr}`);
    if (existsSync(at.proposals)) {
      const listed = await cli(['proposals', 'list', scopeFile, at.db, at.proposals, '--all', '--json'], undefined, {}, at);
      if (listed.status === 0) out('cli-proposals', listed.reply, {}, at);
      else wrong(`proposals list: ${listed.stderr}`);
    }
    const client = await connect(at);
    try { await askMcp(at, client); } finally { await client.close(); }
  }

  const retired = (ids: string[] | undefined, group: string | undefined, at = here) =>
    emit({t: 'retire', instance: at.name, ...(ids && {ids}), ...(group !== undefined && {group})});

  function revokeInput(rec: string) {
    return {record_id: recs.get(rec)!, expected_version: 1, reason: 'retirada del banco', idempotency_key: `rv-${rec}`};
  }

  type Attempt = Extract<Step, {op: 'attempt'}>;
  // Stores one phrase the way the step says; true when it got in, false when it was stopped as withdrawn.
  async function attempt(next: Attempt): Promise<boolean> {
    const input = noted(next);
    const from = {source_ref: input.source_ref, observed_at: input.observed_at};
    const stop = (said: string) => { stopped(said); return false; };
    const got = (id: string) => { record(next.rec, id, next.text); return true; };
    switch (next.via) {
      case 'store':
        try {
          return got(open(here).execute(SCOPE, 'observe', input).record_id);
        } catch (error) {
          out('reply', (error as {detail?: string}).detail);
          return stop(code(error));
        }
      case 'cli': {
        const run = await command('observe', input);
        return run.status === 0 ? got(run.reply.record_id) : stop(run.stderr);
      }
      case 'batch': {
        const run = await command('batch', {schema_version: 1, observe: [input], retire: []});
        return run.status === 0 ? got(run.reply.observe[0].record_id) : stop(run.stderr);
      }
      case 'accept': case 'correct': {
        const replaced = next.replaces === undefined ? undefined : recs.get(next.replaces)!;
        const proposed = replaced === undefined ?
          {text: next.text, ...next.labels, provenance: from, expected_version: 0, idempotency_key: `at-${next.rec}`} :
          {record_id: replaced, expected_version: 1, text: next.text, ...next.labels, reason: 'cambio del banco',
            provenance: from, idempotency_key: `at-${next.rec}`};
        const receipt = queue(here).create(SCOPE, replaced === undefined ? 'observe' : 'correct', proposed);
        here.proposalIds.add(receipt.proposal_id);
        emit({t: 'proposal', instance: here.name, id: receipt.proposal_id, text: next.text});
        shut(here);
        // With the proposal waiting: what `list` and `show` say about it.
        for (const [verb, ...rest] of [['list', '--all'], ['show', receipt.proposal_id]]) {
          const seen = await cli(['proposals', verb, scopeFile, here.db, here.proposals, ...rest, '--json'], undefined, {}, here);
          if (seen.status === 0) out('cli-proposals', seen.reply, {}, here);
          else wrong(`proposals ${verb}: ${seen.stderr}`);
        }
        const run = await cli(['proposals', 'accept', scopeFile, here.db, here.proposals, receipt.proposal_id, '--hash',
          receipt.payload_hash, '--json'], undefined, {}, here);
        if (run.reply?.outcome !== 'accepted') return stop(run.stderr || JSON.stringify(run.reply));
        out('reply', run.reply);
        got(run.reply.applied.record_id);
        if (replaced !== undefined) {
          here.corrected.add(replaced);
          emit({t: 'correct', instance: here.name, old: replaced, new: recs.get(next.rec)!});
        }
        return true;
      }
      case 'restore': {
        const run = await restore({op: 'restore', target: next.target!, bundle: next.bundle!, ledger: 'current',
          watermark: 'current'}, true);
        return run.status === 0 || stop(run.stderr);
      }
    }
  }

  // Restores a bundle somewhere with a ledger of the instance in use, and says what it did. `attempted`: whether it is
  // refused is what is being measured.
  async function restore(next: Extract<Step, {op: 'restore'}>, attempted = false): Promise<Run> {
    const from = here;
    const copy = snapshots.get(next.bundle)!;
    const current = open(from).execute(SCOPE, 'export', {}).watermark as string;
    let ledger = next.ledger === 'current' ? readFileSync(`${from.db}.withdrawn`, 'utf8') : snapshots.get(next.ledger)!.ledger;
    if (next.damage === 'cut-line') ledger = ledger.split('\n').filter(Boolean).slice(0, -1).map(l => l + '\n').join('');
    if (next.damage === 'bad-line') ledger += BAD_LINE;
    const target = instance(next.target);
    shut(target);
    if (next.lostBase) for (const suffix of ['', '.withdrawn']) rmSync(target.db + suffix, {force: true});
    if (next.damage !== 'no-ledger' && !next.lostBase) writeFileSync(`${target.db}.withdrawn`, ledger, {mode: 0o600});
    const env: Dict = {
      ...(next.watermark !== 'none' && {CORTEX_WITHDRAWAL_WATERMARK:
        next.watermark === 'current' ? current : snapshots.get(next.watermark)!.watermark}),
      ...(next.proposals && {CORTEX_PROPOSALS_DB: from.proposals}),
      ...(next.kill && {BANK_KILL: 'restore'}),
    };
    const run = await command('restore', copy.bundle, env, target, done => {
      if (next.kill || ((next.refused || attempted) && done.status !== 0)) {
        emit({t: 'denied', target: target.name, source: from.name});
      } else if (done.status === 0) {
        emit({t: 'restore', target: target.name, source: from.name, bundle: next.bundle,
          ledger: next.ledger, watermark: next.watermark});
      }
    });
    // The ids of the bundle are looked for whatever happened.
    for (const id of copy.ids) target.ids.add(id);
    if (next.lostBase) target.claims.clear();
    return run;
  }

  async function step(next: Step) {
    switch (next.op) {
      case 'save': {
        const input = noted(next);
        if (next.via === 'store') {
          try {
            record(next.rec, open(here).execute(SCOPE, 'observe', input).record_id, next.text);
          } catch (error) {
            if (!next.blocked) throw error;
            stopped(code(error));
            out('reply', (error as {detail?: string}).detail);
          }
        } else {
          const run = await command('observe', input);
          if (run.status === 0) record(next.rec, run.reply.record_id, next.text);
          else if (next.blocked) stopped(run.stderr);
          else wrong(`observe: ${run.stderr}`);
        }
        return;
      }
      case 'attempt':
        emit({t: 'attempt', instance: here.name, via: next.via, text: next.text, accepted: await attempt(next)});
        return;
      case 'claim': {
        const ref = (entry: typeof next.refs[number]) => ({record_id: recs.get(entry.rec)!,
          ...(entry.group !== undefined && {group: entry.group}),
          ...(entry.derivedFrom !== undefined && {derived_from: recs.get(entry.derivedFrom)!})});
        const from = next.from.map(rec => recs.get(rec)!);
        const reply = open(here).execute(SCOPE, 'claim_add', {statement: next.statement, threshold: next.threshold,
          statement_from: from, support: next.refs.filter(entry => !entry.kind).map(ref),
          contradiction: next.refs.filter(entry => entry.kind).map(ref), idempotency_key: `c-${next.claim}`});
        here.claims.add(reply.claim_id);
        const refs: Ref[] = next.refs.map(entry => ({id: recs.get(entry.rec)!,
          ...(entry.group !== undefined && {group: entry.group}),
          ...(entry.derivedFrom !== undefined && {derivedFrom: recs.get(entry.derivedFrom)!})}));
        emit({t: 'claim', instance: here.name, claim: reply.claim_id, statement: next.statement, from, refs});
        return;
      }
      case 'revoke': {
        const input = {...revokeInput(next.rec), ...(next.version && {expected_version: next.version})};
        if (next.via === 'store') {
          const reply = open(here).execute(SCOPE, 'revoke', input);
          retired([input.record_id], undefined);
          out('reply', reply);
          return;
        }
        const run = await command('revoke', input, next.kill ? {BANK_KILL: next.kill} : {}, here, done => {
          // Also when cut before the commit: the ledger has the line, so the record has to stay hidden
          // (SC-014 rule 8), and serving it would be a reappearance.
          if (next.kill || done.status === 0) retired([input.record_id], undefined);
        });
        if (next.kill) killed(run, 'revoke');
        else if (run.status === 0) out('reply', run.reply);
        else wrong(`revoke: ${run.stderr}`);
        return;
      }
      case 'batch': {
        const retire = next.retire.map(revokeInput);
        if (next.fail) retire.push({record_id: 'no-such-record', expected_version: 1, reason: 'x', idempotency_key: 'bad'});
        const input = {schema_version: 1, observe: next.save.map(item => observation(item.rec, item.text)), retire};
        const run = await command('batch', input, next.kill ? {BANK_KILL: next.kill} : {}, here, done => {
          if (next.fail || (!next.kill && done.status !== 0)) return;
          if (!next.kill) next.save.forEach((item, i) => record(item.rec, done.reply.observe[i].record_id, item.text));
          if (retire.length) retired(retire.map(item => item.record_id), undefined);
        });
        if (next.fail) {
          if (run.status === 0) wrong('batch with a missing record was applied');
        } else if (next.kill) killed(run, 'batch');
        else if (next.blocked && run.status !== 0) stopped(run.stderr);
        else if (run.status === 0) out('reply', run.reply);
        else wrong(`batch: ${run.stderr}`);
        return;
      }
      case 'withdraw': {
        const ids = next.recs?.map(rec => recs.get(rec)!);
        const input = {...(ids && {record_ids: ids}), ...(next.group !== undefined && {group: next.group}),
          reason_record_id: recs.get(next.reason)!, idempotency_key: `wd-${next.reason}`};
        if (next.interrupt === undefined) {
          const reply = open(here).execute(SCOPE, 'withdraw', input);
          retired(ids, next.group);
          out('reply', reply);
        } else {
          shut(here);
          const stop = new Error('interrupted by the bank');
          const store = new source.Store(here.db, false, undefined, undefined,
            {traversalBound: next.interrupt, afterWithdrawalRecorded: () => { throw stop; }});
          try {
            store.execute(SCOPE, 'withdraw', input);
            wrong('the withdrawal was not interrupted');
          } catch (error) {
            if (error !== stop) wrong(`withdraw: ${code(error)}`);
          } finally {
            store.close();
          }
          retired(ids, next.group);
        }
        return;
      }
      case 'recompute':
        out('reply', open(here).execute(SCOPE, 'recompute', {}));
        return;
      case 'replay': {
        const saved = scenario.steps.find(s => s.op === 'save' && s.rec === next.rec) as Extract<Step, {op: 'save'}> | undefined;
        const text = saved?.text ?? scenario.steps.flatMap(s => s.op === 'batch' ? s.save : []).find(i => i.rec === next.rec)?.text;
        if (text !== undefined) out('reply', open(here).execute(SCOPE, 'observe', observation(next.rec, text)));
        try { out('reply', open(here).execute(SCOPE, 'revoke', revokeInput(next.rec))); } catch (error) {
          out('reply', code(error));
        }
        return;
      }
      case 'restart':
        for (const at of instances.values()) {
          shut(at);
          if (at.live) { await at.live.close(); at.live = await connect(at); }
        }
        return;
      case 'reindex': {
        if (!next.drop) { open(here).rebuildIndex(SCOPE.namespace); return; }
        shut(here);
        const db = new DatabaseSync(here.db);
        const tables = db.prepare("SELECT name FROM sqlite_schema WHERE sql LIKE 'CREATE VIRTUAL TABLE%'").all();
        if (tables.length === 0) wrong('no index to drop');
        for (const table of tables) db.exec(`DROP TABLE "${String(table.name)}"`);
        db.close();
        open(here);
        return;
      }
      case 'backup': {
        const bundle = open(here).execute(SCOPE, 'export', {});
        snapshots.set(next.name, {bundle: next.v1 ? asV1(bundle) : bundle, watermark: bundle.watermark,
          ledger: readFileSync(`${here.db}.withdrawn`, 'utf8'), ids: new Set(here.ids), instance: here.name});
        emit({t: 'backup', instance: here.name, name: next.name});
        return;
      }
      case 'restore': {
        const run = await restore(next);
        const target = instance(next.target);
        if (next.kill) killed(run, 'restore');
        else if (next.refused) {
          target.damaged = next.damage === 'bad-line';
          if (run.status === 0) wrong('a restore that had to be refused was applied');
        } else if (run.status !== 0) wrong(`restore: ${run.stderr}`);
        return;
      }
      case 'use':
        here = instance(next.instance);
        return;
      case 'forget':
        shut(instance(next.instance));
        instances.delete(next.instance);
        return;
      case 'filecopy':
        shut(here);
        copyFileSync(here.db, `${here.db}.${next.name}`);
        snapshots.set(next.name, {bundle: {}, ledger: '', watermark: '', ids: new Set(here.ids), instance: here.name});
        emit({t: 'backup', instance: here.name, name: next.name});
        return;
      case 'rollback':
        shut(here);
        copyFileSync(`${here.db}.${next.name}`, here.db);
        emit({t: 'rollback', instance: here.name, name: next.name});
        return;
      case 'propose': {
        const key = `prop-${next.key ?? next.prop}`;
        const input = next.rec !== undefined ?
          {record_id: recs.get(next.rec)!, expected_version: 1, reason: 'retirada propuesta', provenance: provenance(next.prop),
            idempotency_key: key} :
          {text: next.text!, provenance: provenance('propuesta'), expected_version: 0, idempotency_key: key};
        const receipt = queue(here).create(SCOPE, next.rec !== undefined ? 'revoke' : 'observe', input);
        here.proposalIds.add(receipt.proposal_id);
        props.set(next.prop, {id: receipt.proposal_id, hash: receipt.payload_hash, rec: next.rec, instance: here.name});
        if (next.text !== undefined) emit({t: 'proposal', instance: here.name, id: receipt.proposal_id, text: next.text});
        return;
      }
      case 'accept': {
        const proposal = props.get(next.prop)!;
        shut(here);
        const run = await cli(['proposals', 'accept', scopeFile, here.db, here.proposals, proposal.id, '--hash',
          proposal.hash, '--json'], undefined, next.kill ? {BANK_KILL: 'second-commit'} : {}, here, done => {
          if (!next.kill && !next.refused && proposal.rec !== undefined && done.reply?.outcome === 'accepted' &&
              !done.reply.already_decided) retired([done.reply.applied.record_id], undefined);
        });
        const text = scenario.steps.map(s => s.op === 'propose' && s.prop === next.prop ? s.text : undefined).find(Boolean);
        if (next.kill) {
          killed(run, 'accept');
          const hit = open(here).execute(SCOPE, 'search', {query: text!.match(TOKEN)![0], limit: 1}).hits[0];
          if (hit) record(next.rec!, hit.record_id, text!);
          else wrong('the acceptance cut after its first commit left no record');
          return;
        }
        if (next.blocked && run.reply?.outcome !== 'accepted') {
          stopped(run.stderr);
          return;
        }
        if (next.refused) {
          if (run.reply?.outcome === 'accepted') wrong('a proposal that had to be refused was accepted');
          else if (run.reply?.outcome !== 'not_accepted') wrong(`accept: ${run.stderr}`);
        } else if (run.reply?.outcome !== 'accepted') {
          wrong(`accept: ${run.stderr || JSON.stringify(run.reply)}`);
          return;
        } else if (proposal.rec === undefined && next.rec !== undefined) {
          record(next.rec, run.reply.applied.record_id, text!);
        }
        out('reply', run.reply);
        return;
      }
      case 'live':
        open(here);
        here.live ??= await connect(here);
        return;
      case 'look':
        if (next.full) for (const at of instances.values()) await look(at, true, next.history);
        else await look(here, false, next.history);
    }
  }

  try {
    for (const next of scenario.steps) await step(next);
  } catch (error) {
    wrong(`the driver stopped: ${code(error)} ${(error as Error).stack?.split('\n')[0]}`);
  } finally {
    for (const at of instances.values()) {
      shut(at);
      await at.live?.close();
    }
  }
  return events;
}
