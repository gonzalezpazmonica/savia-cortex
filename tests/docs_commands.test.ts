// Checks that the commands the public documentation asks readers to run still
// exist: npm scripts in package.json, script paths tracked in git, CLI
// subcommands accepted by src/cli.ts and Node.js versions consistent with
// package.json "engines". The documents are read only.
//
// Extraction uses only the explicit patterns below. Anything they do not match
// is not checked (for example `git ...`, `npm ci`, `printf`, bare words such as
// `revoke` in prose, or Node.js versions outside the version patterns).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));
const DOCS = ['README.md', 'CONTRIBUTING.md', 'docs/plans/reference-preview.md', 'docs/releases/v0.1.md'];
// Fenced blocks whose info string is one of these hold commands; others (mermaid, json…) are skipped.
const COMMAND_FENCES = new Set(['sh', 'bash', 'shell', 'text', 'console']);
// Placeholder prefix the docs use for absolute paths in client configuration.
const PLACEHOLDER_PREFIX = '/absolute/path/to/';

type Command = {doc: string; text: string};

function commandsOf(doc: string): Command[] {
  const source = readFileSync(join(root, doc), 'utf8');
  const found: string[] = [];
  let fence: string | undefined;
  let block: string[] = [];
  for (const line of source.split('\n')) {
    const marker = /^\s*```(.*)$/.exec(line);
    if (marker) {
      if (fence === undefined) {
        fence = marker[1].trim().toLowerCase();
        block = [];
      } else {
        if (COMMAND_FENCES.has(fence)) {
          // A line ending in `|` or `\` continues on the next one.
          found.push(...block.join('\n').replace(/\\\n|\|\s*\n/g, m => m.startsWith('|') ? '| ' : ' ').split('\n'));
        }
        fence = undefined;
      }
      continue;
    }
    if (fence !== undefined) block.push(line);
    else for (const span of line.matchAll(/`([^`\n]+)`/g)) found.push(span[1]);
  }
  return found
    .flatMap(text => text.split(/\s*(?:\|\||&&|\||;)\s*/))
    .map(text => text.trim())
    .filter(Boolean)
    .map(text => ({doc, text}));
}

type Found = {doc: string; text: string; value: string};

// Pattern list. Each entry is anchored at the start of a command segment.
function classify(commands: Command[]) {
  const scripts: Found[] = [];
  const paths: Found[] = [];
  const subcommands: Found[] = [];
  for (const command of commands) {
    const {text} = command;
    let match: RegExpExecArray | null;
    if (/^npm test(?:\s|$)/.test(text)) {
      scripts.push({...command, value: 'test'});
    } else if ((match = /^npm run(?:\s+--?[\w-]+)*\s+([\w:.-]+)(.*)$/.exec(text))) {
      scripts.push({...command, value: match[1]});
      // `npm run cortex -- <sub>`: the cortex script runs src/cli.ts.
      const sub = match[1] === 'cortex' ? /^\s+--\s+([\w-]+)/.exec(match[2]) : null;
      if (sub) subcommands.push({...command, value: sub[1]});
    } else if ((match = /^(?:python3|bash|sh)\s+([^\s-]\S*)/.exec(text))) {
      paths.push({...command, value: match[1]});
    } else if ((match = /^node(?:\s+--?[\w=-]+)*\s+([^\s-]\S*)(?:\s+(\S+))?/.exec(text))) {
      const path = match[1].startsWith(PLACEHOLDER_PREFIX) ? match[1].slice(PLACEHOLDER_PREFIX.length) : match[1];
      paths.push({...command, value: path});
      if (path === 'src/cli.ts' && match[2]) subcommands.push({...command, value: match[2]});
    }
  }
  return {scripts, paths, subcommands};
}

const commands = DOCS.flatMap(commandsOf);
const found = classify(commands);
const where = (item: Found) => `${item.doc}: \`${item.text}\``;

test('documented npm scripts exist in package.json', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {};
  for (const item of found.scripts) {
    assert.ok(Object.hasOwn(scripts, item.value), `${where(item)} names missing npm script "${item.value}"`);
  }
  assert.ok(found.scripts.some(item => item.value === 'test'), 'expected the docs to cite `npm test`');
  assert.ok(found.scripts.some(item => item.value === 'cortex'), 'expected the docs to cite `npm run cortex`');
});

test('documented script paths are tracked in git', () => {
  const run = spawnSync('git', ['ls-files', '-z'], {cwd: root, encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  const tracked = new Set(run.stdout.split('\0').filter(Boolean));
  for (const item of found.paths) {
    assert.ok(tracked.has(item.value), `${where(item)} runs untracked path "${item.value}"`);
  }
  for (const expected of ['scripts/validate_repo.py', 'scripts/pr_plan.py', 'scripts/test_offline.sh', 'src/mcp.ts']) {
    assert.ok(found.paths.some(item => item.value === expected), `expected the docs to cite ${expected}`);
  }
});

test('documented CLI subcommands are accepted by src/cli.ts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-docs-commands-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'docs'}));
  // Empty stdin: an accepted subcommand fails parsing input (exit 1) before opening the
  // database; an unknown one prints usage (exit 2).
  const accepts = (sub: string) => {
    const run = spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts',
      sub, scope, join(dir, 'unused.sqlite')
    ], {cwd: root, encoding: 'utf8', input: ''});
    assert.ifError(run.error);
    return run.status !== 2 && !run.stderr.startsWith('Usage:');
  };
  assert.equal(accepts('not-a-documented-subcommand'), false, 'oracle must reject an unknown subcommand');
  for (const sub of new Set(found.subcommands.map(item => item.value))) {
    const item = found.subcommands.find(entry => entry.value === sub)!;
    assert.ok(accepts(sub), `${where(item)} runs subcommand "${sub}" that src/cli.ts rejects`);
  }
  for (const expected of ['observe', 'search']) {
    assert.ok(found.subcommands.some(item => item.value === expected), `expected the docs to run \`${expected}\``);
  }
});

type Version = [number, number, number];
const parse = (text: string) => text.split('.').map(Number) as Version;
const compare = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

test('cited Node.js versions do not contradict package.json engines', () => {
  const engine = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines?.node;
  const floorMatch = /^>=\s*(\d+\.\d+\.\d+)$/.exec(engine ?? '');
  assert.ok(floorMatch, `engines.node "${engine}" is not of the only supported form ">=X.Y.Z"`);
  const floor = parse(floorMatch[1]);
  const V = String.raw`(\d+\.\d+\.\d+)`;
  // Pattern list: [regex, relation the cited version must have with the floor].
  const patterns: Array<[RegExp, 'meets' | 'equals' | 'below']> = [
    [new RegExp(String.raw`\bUse Node\.js ${V}`, 'g'), 'meets'],
    [new RegExp(String.raw`\bObserved locally[^.]*? with Node\.js ${V}`, 'g'), 'meets'],
    [new RegExp(String.raw`\bfloor is Node\.js ${V}`, 'g'), 'equals'],
    // Table rows of the form `| 22.16.0 | Passes |` or `| 22.14.0 | Fails |`.
    [new RegExp(String.raw`^\|\s*${V}[^|]*\|\s*Passes\s*\|`, 'gm'), 'meets'],
    [new RegExp(String.raw`^\|\s*${V}[^|]*\|\s*Fails\s*\|`, 'gm'), 'below'],
  ];
  let checked = 0;
  for (const doc of DOCS) {
    const text = readFileSync(join(root, doc), 'utf8');
    for (const [pattern, relation] of patterns) {
      for (const match of text.matchAll(pattern)) {
        checked++;
        const delta = compare(parse(match[1]), floor);
        const ok = relation === 'meets' ? delta >= 0 : relation === 'equals' ? delta === 0 : delta < 0;
        assert.ok(ok, `${doc}: Node.js ${match[1]} (${relation} floor) contradicts engines "${engine}"`);
      }
    }
  }
  assert.ok(checked >= 2, 'expected the docs to cite the tested Node.js version');
});
