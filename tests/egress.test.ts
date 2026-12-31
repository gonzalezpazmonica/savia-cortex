import { setClock, under } from './support/clock.ts';
import { HANG_MS } from './support/hang.ts';
// SC-018: what decides which notes may leave for a language model, what shows it to the person before and what is
// left written after. Nothing here opens the network: the sender is a function of each test. Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { appendFileSync, chmodSync, copyFileSync, existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { deliver, type Delivery, type Package, prepareNotice, readReceipts, type Route } from '../src/egress.ts';
import { loadModelConfig } from '../src/egress_config.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
// One test changes the permissions of the withdrawal key: this file keeps a state directory of its own.
const state = mkdtempSync(join(tmpdir(), 'cortex-egress-state-'));
process.env.CORTEX_STATE_DIR = state;
process.on('exit', () => rmSync(state, {recursive: true, force: true}));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const scope = {principal: 'zz-principal-canary', namespace: 'zz-namespace-canary'};
const AT = '2026-12-20T09:00:00Z';
const PROJECT = 'Taller';
const CONFIG = {provider: 'orden', model: 'modelo-inventado-1', command: '/opt/modelo-inventado/bin/modelo',
  args: ['--una-respuesta', '--modelo', '{model}', ''], allowed_projects: [PROJECT], max_calls_per_pass: 10,
  max_calls_per_month: 1000, max_tokens_per_pass: 100_000, max_tokens_per_month: 1_000_000};
const LOCAL = {...CONFIG, provider: 'local', command: undefined, args: undefined, endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  context_tokens: 8192};

type Json = Record<string, any>;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-egress-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const database = join(dir, 'cortex.sqlite');
  const scopePath = join(dir, 'scope.json');
  const configPath = join(dir, 'model.json');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  const configure = (changes: Json = {}) => writeFileSync(configPath, JSON.stringify({...CONFIG, ...changes}), {mode: 0o600});
  configure();
  const main = <T>(use: (store: Store) => T, options: Json = {}): T => {
    const store = new Store(database, false, undefined, undefined, options);
    try { return use(store); } finally { store.close(); }
  };
  main(() => {});
  let count = 0;
  const save = (text: string, fields: Json = {project: PROJECT}) => main(store => (store.execute(scope, 'observe',
    {source_ref: 'fixture:zz-source-canary', observed_at: AT, text, idempotency_key: `zz-key-canary-${++count}`,
      ...fields}) as {record_id: string}).record_id);
  const revoke = (id: string) => main(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: 1, reason: 'zz-reason-canary', idempotency_key: `revoke-${id}`}));
  const where = {configPath, scopePath, database};
  const notice = (without: string[] = []) => prepareNotice({...where, without});
  const sent: Array<{pack: Package; route: Route}> = [];
  const send = (result: Delivery = {outcome: 'sent'}) => async (pack: Package, route: Route) => {
    sent.push({pack, route});
    return result;
  };
  const give = (yes: string, without: string[] = [], result?: Delivery) => deliver({...where, without, yes}, send(result));
  const receiptsPath = configPath + '.receipts.jsonl';
  const lines = () => existsSync(receiptsPath) ?
    readFileSync(receiptsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Json) : [];
  return {dir, database, scopePath, configPath, configure, main, save, revoke, where, notice, sent, send, give,
    receiptsPath, lines};
}

const texts = (notes: Array<{text: string}>) => notes.map(note => note.text);

// ---- C1: the configuration of each person

test('C1: without a file there is no provider and no allowed project', t => {
  const f = fixture(t);
  for (const path of [undefined, join(f.dir, 'absent.json')]) {
    const config = loadModelConfig(path);
    assert.equal(config.provider, 'none');
    assert.equal(config.model, null);
    assert.deepEqual(config.allowed_projects, []);
  }
});

test('C1: an unknown key, a wrong value or a file others can read is refused without repeating its content', t => {
  const f = fixture(t);
  const secret = 'zz-content-canary';
  const refused = (value: unknown, mode = 0o600, code = 'EGRESS_CONFIG_INVALID') => {
    writeFileSync(f.configPath, typeof value === 'string' ? value : JSON.stringify(value));
    chmodSync(f.configPath, mode);
    assert.throws(() => loadModelConfig(f.configPath), (error: Json) => {
      assert.equal(error.code, code);
      assert.doesNotMatch(`${error.message} ${error.detail} ${String(error.cause)} ${JSON.stringify(error)}`, /zz-content/);
      return true;
    });
  };
  refused({...CONFIG, [secret]: 1});
  refused({...CONFIG, api_key: secret});
  refused(`{"provider": ${secret}`);
  refused({...CONFIG, provider: secret});
  // No key is named either: these two keys, and the provider with a key, are gone.
  refused({...CONFIG, key_env: 'ZZ_CONTENT'});
  refused({...CONFIG, key_file: '/x/' + secret});
  refused({...CONFIG, provider: 'anthropic'});
  refused({...LOCAL, endpoint: `https://user:${secret}@127.0.0.1/`});
  refused({...LOCAL, endpoint: `https://127.0.0.1/?key=${secret}`});
  for (const protocol of ['http', 'https']) refused({...LOCAL, endpoint: `${protocol}://${secret}.example.invalid/`});
  refused({...LOCAL, endpoint: `http://127.0.0.1.${secret}.example.invalid/`});
  refused({...LOCAL, context_tokens: undefined});
  refused({...LOCAL, command: '/x/' + secret});
  refused({...CONFIG, endpoint: LOCAL.endpoint});
  for (const command of [undefined, secret, `./${secret}`, `/x/${secret}\n`]) refused({...CONFIG, command});
  for (const args of [undefined, `--key ${secret}`, [secret, 1], [`${secret}\u0000`], Array(65).fill(secret)]) refused({...CONFIG, args});
  refused({...CONFIG, max_calls_per_pass: undefined});
  refused({...CONFIG, max_calls_per_month: -1});
  for (const deadline_seconds of [0, 3601, secret]) refused({...CONFIG, deadline_seconds});
  refused({...CONFIG, model: undefined, note: secret});
  refused({...CONFIG, max_tokens_per_month: undefined});
  refused({...CONFIG, allowed_projects: secret});
  refused({principal: secret, namespace: 'alpha'});
  for (const mode of [0o640, 0o604, 0o620]) refused({...CONFIG, model: secret}, mode, 'EGRESS_CONFIG_OPEN_TO_OTHERS');
  chmodSync(f.configPath, 0o600);
  writeFileSync(f.configPath, JSON.stringify(LOCAL));
  assert.equal(loadModelConfig(f.configPath).provider, 'local');
});

test('C1: no name of a model is written in src/', () => {
  const src = join(root, 'src');
  for (const name of readdirSync(src, {recursive: true, encoding: 'utf8'})) {
    if (!/\.(ts|js|html)$/.test(name)) continue;
    assert.doesNotMatch(readFileSync(join(src, name), 'utf8'),
      /claude-[a-z0-9]|\b(sonnet|opus|haiku)\b|\bgpt-\d|qwen|gemma\d|llama[-:]?\d|mistral/i, name);
  }
});

test('C1: with no provider nothing can leave', async t => {
  const f = fixture(t);
  f.save('nota del taller');
  rmSync(f.configPath);
  assert.deepEqual(f.notice().notes, []);
  await assert.rejects(f.give(f.notice().fingerprint), {code: 'EGRESS_NOT_CONFIGURED'});
  assert.equal(f.sent.length, 0);
});

// ---- C2: only current notes of allowed projects

test('C2: only current notes of the allowed projects, by their exact name', t => {
  const f = fixture(t);
  f.save('vigente del taller');
  f.save('sin proyecto', {});
  f.save('de otro proyecto', {project: 'Huerta'});
  f.save('casi el mismo nombre', {project: 'taller'});
  f.save('con un espacio de más', {project: 'Taller '});
  f.revoke(f.save('retirada del taller'));
  const old = f.save('versión antigua del taller');
  f.main(store => store.acceptProposal(scope, 'correction-1', {operation: 'correct', record_id: old, expected_version: 1,
    text: 'versión nueva del taller', change_reason: 'cambió',
    provenance: {source_ref: 'fixture:zz-source-canary', observed_at: AT}}, () => {}));
  assert.deepEqual(texts(f.notice().notes), ['vigente del taller', 'versión nueva del taller']);
});

test('C2: a note derived from a withdrawn one does not enter, also before the withdrawal is settled', t => {
  const f = fixture(t);
  const source = f.save('fuente del taller');
  const derived = f.save('resumen de la fuente');
  const reason = f.save('motivo, fuera de los proyectos', {});
  f.main(store => store.execute(scope, 'claim_add', {statement: 'afirmación', idempotency_key: 'claim',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]}));
  assert.throws(() => f.main(store => store.execute(scope, 'withdraw',
    {reason_record_id: reason, record_ids: [source], idempotency_key: 'w'}),
  {traversalBound: 0, afterWithdrawalRecorded: () => { throw new Error('cut'); }}), /cut/);
  assert.deepEqual(f.notice().notes, []);
});

test('C2: a note the withdrawal ledger names does not enter, although an older database still holds it', t => {
  const f = fixture(t);
  f.save('la que queda');
  const gone = f.save('la que se retira');
  const older = join(f.dir, 'older.sqlite');
  copyFileSync(f.database, older);
  f.revoke(gone);
  copyFileSync(older, f.database);
  assert.deepEqual(texts(f.notice().notes), ['la que queda']);
});

test('C2: with a damaged withdrawal ledger nothing leaves', t => {
  const f = fixture(t);
  f.save('la que queda');
  f.revoke(f.save('la que se retira'));
  appendFileSync(f.database + '.withdrawn', '{"namespace":"');
  assert.throws(() => f.notice(), {code: 'UNAVAILABLE'});
});

test('C2: a note withdrawn between the notice and the delivery stops the whole delivery', async t => {
  const f = fixture(t);
  f.save('primera');
  const second = f.save('segunda');
  const before = f.notice();
  f.revoke(second);
  await assert.rejects(f.give(before.fingerprint), {code: 'EGRESS_NOTICE_CHANGED'});
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.lines(), []);
  await f.give(f.notice().fingerprint);
  assert.deepEqual(texts(f.sent[0].pack.notes), ['primera']);
});

// ---- C3: what the package carries

test('C3: the package carries no source, author or internal identifier, only a number of its own', async t => {
  const f = fixture(t);
  const ids = [f.save('primera', {project: PROJECT, kind: 'zz-kind-canary'}), f.save('segunda')];
  f.revoke(f.save('zz-withdrawn-canary'));
  f.save('zz-other-canary', {project: 'zz-project-canary'});
  await f.give(f.notice().fingerprint);
  const {pack} = f.sent[0];
  assert.deepEqual(pack, {schema_version: 1, notes: [{n: 1, text: 'primera'}, {n: 2, text: 'segunda'}]});
  const whole = JSON.stringify(pack);
  assert.doesNotMatch(whole, /zz-/);
  for (const id of ids) assert.equal(whole.includes(id), false);
});

test('C3: a current note whose text was withdrawn before does not leave either', t => {
  const f = fixture(t);
  const first = f.save('La llave del cobertizo está bajo la maceta');
  f.revoke(first);
  f.save('la llave  del cobertizo está bajo la MACETA', {project: PROJECT, despite_withdrawal: [first]});
  f.save('la que queda');
  assert.deepEqual(texts(f.notice().notes), ['la que queda']);
});

test('C3: when it cannot be checked against what was withdrawn, nothing leaves', t => {
  const f = fixture(t);
  f.revoke(f.save('retirada'));
  f.save('la que queda');
  const key = join(process.env.CORTEX_STATE_DIR!, 'withdrawal.key');
  chmodSync(key, 0o644);
  t.after(() => chmodSync(key, 0o600));
  assert.throws(() => f.notice(), {code: 'UNAVAILABLE'});
});

// ---- C4: the notice and the yes

test('C4: the notice says where to, which model, which projects, how much and gives the whole list', async t => {
  const f = fixture(t);
  const long = 'x'.repeat(5000);
  const first = f.save(long);
  const second = f.save('segunda');
  for (let i = 0; i < 45; i++) f.save(`nota ${i}`);
  const notice = f.notice();
  assert.equal(notice.provider, 'orden');
  assert.equal(notice.destination, CONFIG.command);
  assert.deepEqual(notice.args, CONFIG.args);
  assert.equal(notice.calls, 1);
  assert.equal(notice.model, CONFIG.model);
  assert.deepEqual(notice.projects, [PROJECT]);
  assert.equal(notice.notes.length, 47);
  assert.ok(notice.estimated_tokens >= 5000 / 4);
  assert.equal(notice.notes[0].text, long);

  const fewer = f.notice([first]);
  assert.equal(fewer.notes.length, 46);
  assert.equal(fewer.notes[0].record_id, second);
  assert.notEqual(fewer.fingerprint, notice.fingerprint);
  assert.throws(() => f.notice(['not-a-note']), {code: 'EGRESS_UNKNOWN_NOTE'});
  await f.give(fewer.fingerprint, [first]);
  assert.equal(f.sent[0].pack.notes.length, 46);
  assert.equal(f.sent[0].pack.notes[0].text, 'segunda');
});

test('C4: a yes does not hold once a note, the destination, the model or a cap changed; without a yes, no package', async t => {
  const f = fixture(t);
  f.save('primera');
  const {fingerprint} = f.notice();
  const stale = async () => assert.rejects(f.give(fingerprint), {code: 'EGRESS_NOTICE_CHANGED'});
  await assert.rejects(f.give(''), {code: 'EGRESS_NOTICE_CHANGED'});
  for (const changes of [{command: '/opt/otro/modelo'}, LOCAL, {model: 'modelo-inventado-2'},
    {max_tokens_per_pass: 99_999}, {max_tokens_per_month: 999_999}, {max_calls_per_pass: 9}, {max_calls_per_month: 999},
    {args: ['--otra-cosa']}, {deadline_seconds: 5},
    {allowed_projects: [PROJECT, 'Huerta']}]) {
    f.configure(changes);
    await stale();
  }
  f.configure();
  f.save('segunda');
  await stale();
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.lines(), []);
});

test('C4: with nothing to send there is no delivery', async t => {
  const f = fixture(t);
  await assert.rejects(f.give(f.notice().fingerprint), {code: 'EGRESS_NOTHING_TO_SEND'});
  assert.equal(f.sent.length, 0);
});

// ---- C5: the receipt

test('C5: the receipt is written before and after, beside the configuration, for its owner only', async t => {
  const f = fixture(t);
  const text = 'zz-text-canary: el riego es los martes';
  const id = f.save(text);
  f.configure({args: ['zz-argument-canary']});
  const {fingerprint} = f.notice();
  let during: Json[] = [];
  const done = await deliver({...f.where, without: [], yes: fingerprint}, async () => {
    during = f.lines();
    return {outcome: 'sent', usage: {input_tokens: 40, output_tokens: 2}, reply: 'ok'};
  });
  assert.equal(done.reply, 'ok');
  assert.equal(during.length, 1);
  assert.equal(during[0].event, 'going');
  const [going, ended] = f.lines();
  assert.deepEqual(going.record_ids, [id]);
  assert.equal(going.destination, CONFIG.command);
  assert.equal(going.model, CONFIG.model);
  assert.equal(going.provider, 'orden');
  assert.equal(going.calls, 1);
  assert.ok(Date.parse(going.at) > 0);
  assert.equal(ended.id, going.id);
  assert.equal(ended.outcome, 'sent');
  assert.deepEqual(ended.usage, {input_tokens: 40, output_tokens: 2});
  assert.equal(statSync(f.receiptsPath).mode & 0o777, 0o600);
  const written = readFileSync(f.receiptsPath, 'utf8');
  assert.doesNotMatch(written, /zz-|riego/);
  for (const value of [text, fingerprint]) {
    assert.equal(written.includes(createHash('sha256').update(value).digest('hex')), false);
    assert.equal(written.includes(value), false);
  }
});

test('C5: a delivery that fails or cannot be told apart is said so, and its error is not repeated', async t => {
  const f = fixture(t);
  f.save('primera');
  await f.give(f.notice().fingerprint, [], {outcome: 'failed'});
  await assert.rejects(deliver({...f.where, without: [], yes: f.notice().fingerprint}, async () => { throw new Error('zz-error-canary'); }),
    (error: Json) => error.code === 'EGRESS_OUTCOME_UNKNOWN' && !/zz-/.test(`${error.message} ${error.detail}`));
  await f.give(f.notice().fingerprint, [], {outcome: 'sent', usage: {input_tokens: -1, output_tokens: 1}});
  assert.deepEqual(f.lines().filter(line => line.event === 'ended').map(line => [line.outcome, line.usage]),
    [['failed', 'UNKNOWN'], ['unknown', 'UNKNOWN'], ['sent', 'UNKNOWN']]);
  assert.doesNotMatch(readFileSync(f.receiptsPath, 'utf8'), /zz-/);
});

test('C5: a cut between the two leaves the first', t => {
  const f = fixture(t);
  f.save('primera');
  const script = join(f.dir, 'cut.mjs');
  writeFileSync(script, `
    const {deliver, prepareNotice} = await import(${JSON.stringify(join(root, 'src/egress.ts'))});
    const where = ${JSON.stringify(f.where)};
    const yes = prepareNotice({...where, without: []}).fingerprint;
    await deliver({...where, without: [], yes}, async () => process.exit(7));
  `);
  const run = spawnSync(process.execPath, [...FLAGS, script], {encoding: 'utf8', timeout: HANG_MS});
  assert.equal(run.status, 7, run.stderr);
  assert.deepEqual(f.lines().map(line => line.event), ['going']);
  const [receipt] = readReceipts(f.configPath);
  assert.equal(receipt.outcome, 'unknown');
  assert.equal(receipt.usage, 'UNKNOWN');
});

// ---- C6: the caps

test('C6: a delivery over the cap of a pass does not leave', async t => {
  const f = fixture(t);
  f.save('x'.repeat(3000));
  f.configure({max_tokens_per_pass: 100});
  await assert.rejects(f.give(f.notice().fingerprint), {code: 'EGRESS_CAP_EXCEEDED'});
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.lines(), []);
});

test('C6: the month adds the receipts: declared use, and what was estimated when it is not known', async t => {
  const f = fixture(t);
  f.save('x'.repeat(3000));
  const estimated = f.notice().estimated_tokens;
  const cap = (max_tokens_per_month: number) => {
    f.configure({max_tokens_per_month});
    return f.notice().fingerprint;
  };
  await f.give(cap(estimated), [], {outcome: 'failed'});
  await assert.rejects(f.give(cap(2 * estimated - 1)), {code: 'EGRESS_CAP_EXCEEDED'});
  await f.give(cap(2 * estimated), [], {outcome: 'sent', usage: {input_tokens: 5000, output_tokens: 1000}});
  await assert.rejects(f.give(cap(estimated + 6000 + estimated - 1)), {code: 'EGRESS_CAP_EXCEEDED'});
  await f.give(cap(estimated + 6000 + estimated));
  assert.equal(f.sent.length, 3);
  // Another month starts again.
  const later = () => new Date('2099-01-01T00:00:00Z');
  setClock(t, () => later().getTime());
  await deliver({...f.where, without: [], yes: cap(estimated)}, f.send());
  assert.equal(f.sent.length, 4);
});

test('C6: when the receipts cannot be read, nothing leaves', async t => {
  const f = fixture(t);
  f.save('primera');
  const yes = f.notice().fingerprint;
  await f.give(yes);
  const good = readFileSync(f.receiptsPath, 'utf8');
  const blocked = async () => {
    await assert.rejects(f.give(yes), {code: 'EGRESS_RECEIPTS_UNREADABLE'});
    assert.equal(f.sent.length, 1);
  };
  for (const tail of ['{"event":"going"', 'not json\n', '{"event":"ended","id":"none","at":"x","outcome":"sent","usage":"UNKNOWN"}\n']) {
    writeFileSync(f.receiptsPath, good + tail);
    await blocked();
  }
  writeFileSync(f.receiptsPath, good);
  chmodSync(f.receiptsPath, 0o644);
  await blocked();
});

test('C6: a delivery that another one is writing about waits for no one and sends nothing', async t => {
  const f = fixture(t);
  f.save('primera');
  writeFileSync(f.receiptsPath + '.lock', '');
  await assert.rejects(f.give(f.notice().fingerprint), {code: 'EGRESS_BUSY'});
  assert.equal(f.sent.length, 0);
});

// ---- C7: the program and the network

test('C7: the sender gets the program, its arguments as a list and the model, and nothing of a key', async t => {
  const f = fixture(t);
  f.save('primera');
  await f.give(f.notice().fingerprint);
  assert.deepEqual(f.sent[0].route, {provider: 'orden', model: CONFIG.model, deadline_ms: 120_000, command: CONFIG.command,
    args: ['--una-respuesta', '--modelo', CONFIG.model, '']});
  f.configure({...LOCAL, deadline_seconds: 7});
  await f.give(f.notice().fingerprint);
  assert.deepEqual(f.sent[1].route, {provider: 'local', model: CONFIG.model, deadline_ms: 7000, endpoint: LOCAL.endpoint,
    context_tokens: 8192});
});

test('C7: with the network denied every command of today and `cortex salida` work the same', t => {
  const f = fixture(t);
  const marker = join(f.dir, 'network-used');
  const deny = join(f.dir, 'deny.mjs');
  writeFileSync(deny, `
    import dgram from 'node:dgram';
    import dns from 'node:dns';
    import net from 'node:net';
    import { appendFileSync } from 'node:fs';
    const no = () => { appendFileSync(${JSON.stringify(marker)}, 'x'); throw new Error('network denied'); };
    net.Socket.prototype.connect = no;
    net.Server.prototype.listen = no;
    dgram.Socket.prototype.send = no;
    dns.lookup = no;
    dns.promises.lookup = no;
    globalThis.fetch = no;
  `);
  const target = join(f.dir, 'target.sqlite');
  const run = (args: string[], input?: unknown, env: Json = {}) => {
    const done = spawnSync(process.execPath, [...FLAGS, '--import', deny, 'src/cli.ts', ...args], {cwd: root, encoding: 'utf8',
      input: input === undefined ? '' : JSON.stringify(input), timeout: HANG_MS,
      env: {...process.env, CORTEX_MODEL_CONFIG: f.configPath, ...env}});
    assert.equal(done.status, 0, `${args[0]} ${args[1]}: ${done.stderr}`);
    return done.stdout;
  };
  const files = [f.scopePath, f.database];
  const saved = JSON.parse(run(['observe', ...files], {source_ref: 's', observed_at: AT, text: 'nota del taller',
    project: PROJECT, idempotency_key: 'a'}));
  run(['batch', ...files], {schema_version: 1, observe: [{source_ref: 's', observed_at: AT, text: 'otra nota',
    idempotency_key: 'b'}]});
  run(['search', ...files], {query: 'nota', limit: 5});
  run(['find', ...files], {query: 'nota', limit: 5});
  run(['read', ...files], {schema_version: 1, steps: [{op: 'list', limit: 5}]});
  run(['status', ...files], {});
  const withdrawn = JSON.parse(run(['revoke', ...files], {record_id: saved.record_id, expected_version: 1, reason: 'r',
    idempotency_key: 'c'}));
  const bundle = JSON.parse(run(['export', ...files], {}));
  copyFileSync(f.database + '.withdrawn', target + '.withdrawn');
  run(['restore', f.scopePath, target], bundle, {CORTEX_WITHDRAWAL_WATERMARK: withdrawn.watermark});
  const queue = join(f.dir, 'queue.sqlite');
  new ProposalStore(queue, {mainPath: f.database}).close();
  run(['proposals', 'list', ...files, queue]);
  assert.match(run(['salida', 'aviso', ...files]), /No sale ninguna nota/);
  f.save('para salir');
  const shown = run(['salida', 'aviso', ...files]);
  for (const part of ['1 nota', PROJECT, CONFIG.model, CONFIG.command, '1 llamada', 'para salir', 'tokens']) {
    assert.ok(shown.includes(part), part);
  }
  const data = JSON.parse(run(['salida', 'aviso', ...files, '--json']));
  assert.equal(data.notes.length, 1);
  assert.match(run(['salida', 'aviso', ...files, '--without', data.notes[0].record_id]), /No sale ninguna nota/);
  run(['salida', 'recibos']);
  assert.equal(existsSync(marker), false);
});

test('C7: `cortex salida` shows hidden characters of a note escaped and says when there is no model', t => {
  const f = fixture(t);
  f.save('limpia\u001b[2J\u202e sucia\nSegunda línea');
  const run = (args: string[], config: string | undefined = f.configPath) => spawnSync(process.execPath,
    [...FLAGS, 'src/cli.ts', 'salida', ...args], {cwd: root, encoding: 'utf8', timeout: HANG_MS,
      env: {...process.env, ...(config === undefined ? {} : {CORTEX_MODEL_CONFIG: config})}});
  const shown = run(['aviso', f.scopePath, f.database]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.doesNotMatch(shown.stdout, /[\u001b\u202e]/);
  assert.match(shown.stdout, /\n {2}\| Segunda línea/);
  const data = run(['aviso', f.scopePath, f.database, '--json']).stdout;
  assert.doesNotMatch(data, /\u202e/);
  assert.equal(JSON.parse(data).notes[0].text, 'limpia\u001b[2J\u202e sucia\nSegunda línea');
  const none = run(['aviso', f.scopePath, f.database], join(f.dir, 'absent.json'));
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /No hay ningún modelo configurado/);
  assert.equal(run(['enviar', f.scopePath, f.database]).status, 2);
});

test('C7: the parts of the gate open no network and read no environment key', () => {
  for (const name of ['egress_config.ts', 'egress.ts', 'egress_cli.ts']) {
    const source = readFileSync(join(root, 'src', name), 'utf8');
    assert.doesNotMatch(source, /node:(net|http|https|http2|dgram|dns|tls|child_process)|\bfetch\(|WebSocket/, name);
    assert.doesNotMatch(source, /process\.env(\[|\.(?!CORTEX_MODEL_CONFIG\b))/, name);
  }
});

// ---- Review r1: what changes while the delivery is being made

// Another writer that does not wait long: true when its withdrawal was committed, false when the database was held.
function writerOf(t: TestContext, database: string) {
  const writer = new Store(database, false, undefined, 200);
  t.after(() => writer.close());
  return (id: string) => {
    try {
      writer.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'r', idempotency_key: `late-${id}`});
      return true;
    } catch (error) {
      assert.match(String((error as Json).detail), /^DATABASE_BUSY/);
      return false;
    }
  };
}

// Runs `act` once, when the text is compared with what was withdrawn: in the middle of the walk over the notes.
function whenCompared(t: TestContext, text: string, act: () => void) {
  const real = String.prototype.normalize;
  let done = false;
  String.prototype.normalize = function (this: string, form?: string) {
    if (!done && String(this) === text) {
      done = true;
      act();
    }
    return real.call(this, form);
  };
  t.after(() => { String.prototype.normalize = real; });
  return () => done;
}

// More than a page of notes, and one withdrawn before so that every text is compared.
function manyNotes(f: ReturnType<typeof fixture>) {
  f.revoke(f.save('retirada de antes'));
  return Array.from({length: 30}, (_, i) => f.save(`nota ${i}`));
}

test('C2: a withdrawal committed in the middle of the walk does not leave', async t => {
  const f = fixture(t);
  const [first] = manyNotes(f);
  const revoke = writerOf(t, f.database);
  const yes = f.notice().fingerprint;
  let confirmed = false;
  const reached = whenCompared(t, 'nota 24', () => { confirmed = revoke(first); });
  await f.give(yes).catch((error: Json) => assert.equal(error.code, 'EGRESS_NOTICE_CHANGED'));
  assert.ok(reached());
  assert.ok(!(confirmed && f.sent.some(({pack}) => texts(pack.notes).includes('nota 0'))), 'a withdrawn note left');
});

test('C2: a withdrawal committed in the middle of the walk is not shown by the notice', t => {
  const f = fixture(t);
  const [first] = manyNotes(f);
  const revoke = writerOf(t, f.database);
  let confirmed = false;
  const reached = whenCompared(t, 'nota 24', () => { confirmed = revoke(first); });
  const notice = f.notice();
  assert.ok(reached());
  assert.ok(!(confirmed && texts(notice.notes).includes('nota 0')), 'a withdrawn note is in the notice');
});

test('C2: a withdrawal committed after the walk and before the handover does not leave', async t => {
  const f = fixture(t);
  const [first] = manyNotes(f);
  const revoke = writerOf(t, f.database);
  const yes = f.notice().fingerprint;
  let confirmed: boolean | undefined;
  const now = () => {
    confirmed ??= revoke(first);
    return new Date();
  };
  setClock(t, () => now().getTime());
  await deliver({...f.where, without: [], yes}, f.send())
    .catch((error: Json) => assert.equal(error.code, 'EGRESS_NOTICE_CHANGED'));
  assert.notEqual(confirmed, undefined);
  assert.ok(!(confirmed && f.sent.some(({pack}) => texts(pack.notes).includes('nota 0'))), 'a withdrawn note left');
});

test('C4: a configuration or an identity that changes after the walk stops the delivery', async t => {
  const f = fixture(t);
  f.save('primera');
  const yes = f.notice().fingerprint;
  const during = (change: () => void, code: string) => assert.rejects(under(() => { change(); return Date.now(); },
    () => deliver({...f.where, without: [], yes}, f.send())), {code});
  await during(() => f.configure({allowed_projects: []}), 'EGRESS_NOTICE_CHANGED');
  f.configure();
  await during(() => writeFileSync(f.scopePath, JSON.stringify({...scope, expires_at: '2000-01-01T00:00:00Z'})),
    'IDENTITY_EXPIRED');
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.lines(), []);
});

// ---- Review r1: the rest

test('C3: the key of the withdrawal marks is read once for all the notes, not once for each', t => {
  const f = fixture(t);
  manyNotes(f);
  const real = fs.openSync;
  let opened = 0;
  fs.openSync = ((path: string, ...rest: [number]) => {
    if (String(path).endsWith('withdrawal.key')) opened++;
    return real(path, ...rest);
  }) as typeof fs.openSync;
  syncBuiltinESMExports();
  t.after(() => { fs.openSync = real; syncBuiltinESMExports(); });
  assert.equal(f.notice().notes.length, 30);
  assert.equal(opened, 1);
});

test('C6: by a link to the configuration the month adds the same receipts', async t => {
  const f = fixture(t);
  f.save('x'.repeat(3000));
  f.configure({max_tokens_per_month: f.notice().estimated_tokens});
  const yes = f.notice().fingerprint;
  const link = join(f.dir, 'link.json');
  symlinkSync(f.configPath, link);
  const byLink = () => deliver({...f.where, configPath: link, without: [], yes}, f.send());
  // First by the link: what it spends is written where the file itself is read.
  await byLink();
  for (const again of [() => f.give(f.notice().fingerprint),
    () => deliver({...f.where, configPath: link, without: [], yes: f.notice().fingerprint}, f.send())]) await assert.rejects(again(), {code: 'EGRESS_CAP_EXCEEDED'});
  assert.equal(f.sent.length, 1);
  assert.equal(readReceipts(link).length, 1);
  assert.equal(f.lines().length, 2);
});

test('C6: a configuration with a second name by a hard link is refused', t => {
  const f = fixture(t);
  linkSync(f.configPath, join(f.dir, 'other.json'));
  assert.throws(() => loadModelConfig(f.configPath), {code: 'EGRESS_CONFIG_INVALID'});
});

test('C5: when the second receipt cannot be written the reply is still given, and it is said', async t => {
  const f = fixture(t);
  f.save('primera');
  const yes = f.notice().fingerprint;
  const done = await deliver({...f.where, without: [], yes}, async () => {
    chmodSync(f.receiptsPath, 0o400);
    return {outcome: 'sent' as const, reply: 'ok'};
  });
  assert.equal(done.reply, 'ok');
  assert.equal(done.outcome, 'sent');
  assert.equal(done.receipt_incomplete, true);
  chmodSync(f.receiptsPath, 0o600);
  await assert.rejects(deliver({...f.where, without: [], yes: f.notice().fingerprint}, async () => {
    chmodSync(f.receiptsPath, 0o400);
    throw new Error('broken off');
  }), {code: 'EGRESS_OUTCOME_UNKNOWN'});
});

test('C5: a lock that cannot be let go after the handover does not hide the reply', async t => {
  const f = fixture(t);
  f.save('primera');
  const done = await deliver({...f.where, without: [], yes: f.notice().fingerprint}, async () => {
    rmSync(f.receiptsPath + '.lock');
    return {outcome: 'sent' as const, reply: 'ok'};
  });
  assert.equal(done.reply, 'ok');
  assert.deepEqual(f.lines().map(line => line.event), ['going', 'ended']);
});

test('C1: a provider needs no access key: no part of Cortex asks for one', t => {
  const f = fixture(t);
  assert.equal(loadModelConfig(f.configPath).provider, 'orden');
  for (const name of readdirSync(join(root, 'src')).filter(name => /^(egress|model)/.test(name))) {
    assert.doesNotMatch(readFileSync(join(root, 'src', name), 'utf8'), /key_env|key_file|api.?key/i, name);
  }
});

// ---- SC-022: calls are counted as well as size

test('C6: the calls of a pass and of a month have their own caps', async t => {
  const f = fixture(t);
  f.save('primera');
  const pass = (calls: number) => ({...f.where, without: [], plan: {calls, overhead_bytes: 300}});
  const single = f.notice();
  const six = prepareNotice(pass(6));
  assert.equal(six.calls, 6);
  assert.equal(six.estimated_tokens % 6, 0);
  assert.ok(six.estimated_tokens >= 6 * (single.estimated_tokens + 99));
  assert.notEqual(six.fingerprint, single.fingerprint);
  // The yes to one call is not a yes to six.
  await assert.rejects(deliver({...pass(6), yes: single.fingerprint}, f.send()), {code: 'EGRESS_NOTICE_CHANGED'});
  for (const done of [6, -1, 0.5]) await assert.rejects(deliver({...pass(6), yes: six.fingerprint, done}, f.send()), {code: 'INVALID_INPUT'});
  f.configure({max_calls_per_pass: 5});
  await assert.rejects(deliver({...pass(6), yes: prepareNotice(pass(6)).fingerprint}, f.send()),
    (error: Json) => error.code === 'EGRESS_CAP_EXCEEDED' && /^max_calls_per_pass/.test(error.detail));
  f.configure({max_calls_per_month: 7});
  await f.give(f.notice().fingerprint);
  const {fingerprint} = prepareNotice(pass(6));
  for (let done = 0; done < 6; done++) await deliver({...pass(6), yes: fingerprint, done}, f.send());
  assert.equal(f.sent.length, 7);
  await assert.rejects(f.give(f.notice().fingerprint),
    (error: Json) => error.code === 'EGRESS_CAP_EXCEEDED' && /^max_calls_per_month/.test(error.detail));
});

// ---- Review r1 of SC-022: what the two guarantees of the way out rest on

test('C2: a database in WAL, where a read does not hold back a withdrawal, lets nothing leave', async t => {
  const f = fixture(t);
  f.save('primera');
  const yes = f.notice().fingerprint;
  const other = new DatabaseSync(f.database);
  assert.equal(other.prepare('PRAGMA journal_mode = WAL').get()!.journal_mode, 'wal');
  other.close();
  const inWal = (error: Json) => error.code === 'UNAVAILABLE' && /^DATABASE_IN_WAL/.test(error.detail);
  assert.throws(() => f.notice(), inWal);
  await assert.rejects(f.give(yes), inWal);
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.lines(), []);
});

test('C4: a yes is good for one delivery, or for each call of its plan once and in order', async t => {
  const f = fixture(t);
  f.save('primera');
  const used = {code: 'EGRESS_NOTICE_CHANGED'};
  const yes = f.notice().fingerprint;
  await f.give(yes);
  await assert.rejects(f.give(yes), used);
  // Another notice of the same notes is another yes.
  assert.notEqual(f.notice().fingerprint, yes);

  const where = {...f.where, without: [], plan: {calls: 3, overhead_bytes: 100}};
  const pass = prepareNotice(where).fingerprint;
  const call = (done: number) => deliver({...where, yes: pass, done}, f.send());
  await assert.rejects(call(1), used);
  await call(0);
  await assert.rejects(call(0), used);
  await assert.rejects(call(2), used);
  await call(1);
  await assert.rejects(call(1), used);
  await call(2);
  for (const done of [0, 1, 2]) await assert.rejects(call(done), used);
  assert.equal(f.sent.length, 4);

  // A call claimed with what other deliveries wrote is not of this pass either.
  const old = prepareNotice(where).fingerprint;
  await deliver({...where, yes: old}, f.send());
  // One other delivery, and a claim of two calls made: the count fits and only the order of the calls tells.
  await f.give(f.notice().fingerprint);
  await assert.rejects(deliver({...where, yes: old, done: 2}, f.send()), used);
  assert.equal(f.sent.length, 6);
});
