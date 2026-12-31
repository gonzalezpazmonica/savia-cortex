// Run under the preload of `npm test`: starts a child in each way the tests start a server and writes,
// to the file named first, where each child would keep its state.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { stateDir } from '../../src/marks.ts';

const out = process.argv[2];
// The directory itself: the default one of the home of a test is a link to that of the test.
const real = (dir: string): string => existsSync(dir) ? realpathSync(dir) : dir;
const report = `import {existsSync, realpathSync, writeFileSync} from 'node:fs';
const real = ${real.toString()};
import {stateDir} from ${JSON.stringify(new URL('../../src/marks.ts', import.meta.url).href)};
writeFileSync(process.argv[1], JSON.stringify({state: real(stateDir()), deadline: process.env.CORTEX_MCP_DEADLINE_MS ?? null, xdg: process.env.XDG_STATE_HOME ?? null, options: process.env.NODE_OPTIONS ?? null}));`;
const args = (name: string) =>
  ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--input-type=module', '-e', report, `${out}.${name}`];

async function overSdk(name: string, env?: Record<string, string>) {
  const transport = new StdioClientTransport({command: process.execPath, args: args(name), env, stderr: 'inherit'});
  const closed = new Promise<void>(resolve => { transport.onclose = () => resolve(); });
  await transport.start();
  await closed;
}

await overSdk('sdkBare');
await overSdk('sdkOwnEnv', {CORTEX_DIAGNOSE: '1'});
spawnSync(process.execPath, args('inherited'), {stdio: 'inherit'});
// What a third-party client hands its server: the home and the path, nothing of ours.
spawnSync(process.execPath, args('homeAndPath'), {stdio: 'inherit', env: {HOME: process.env.HOME!, PATH: process.env.PATH!}});
const children = Object.fromEntries(['sdkBare', 'sdkOwnEnv', 'inherited', 'homeAndPath']
  .map(name => [name, JSON.parse(readFileSync(`${out}.${name}`, 'utf8'))]));
writeFileSync(out, JSON.stringify({own: real(stateDir()), children}));
