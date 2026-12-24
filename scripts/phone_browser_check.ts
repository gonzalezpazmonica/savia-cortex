// Drives scenes 1 and 2 of SC-012 in a real headless Chromium at phone size, with touch taps, in
// light and dark, and reads each screen back from the accessibility tree. Not part of `npm test`:
// it needs a Chromium that the project does not install. No dependencies.
//
//   node --experimental-strip-types scripts/phone_browser_check.ts <chrome binary> <output directory>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startPhone } from '../src/phone.ts';

const [binary, out] = process.argv.slice(2);
if (!binary || !out) {
  process.stderr.write('Usage: phone_browser_check.ts <chrome binary> <output directory>\n');
  process.exit(2);
}
mkdirSync(out, {recursive: true});
const profile = mkdtempSync(join(resolve(out), 'profile-'));
// --no-sandbox as Playwright does by default: the browser only ever loads our own page on loopback.
const chrome = spawn(binary, ['--headless', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-background-networking', 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
let chromeSaid = '';
chrome.stderr!.on('data', chunk => { chromeSaid = (chromeSaid + chunk).slice(-4000); });
const gone = new Promise(done => chrome.once('exit', done));

async function target(): Promise<string> {
  const file = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200; i++) {
    if (existsSync(file)) {
      const [port] = readFileSync(file, 'utf8').split('\n');
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as
        Array<{type: string; webSocketDebuggerUrl: string}>;
      const page = pages.find(candidate => candidate.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    }
    await sleep(50);
  }
  throw new Error(`Chromium did not start: ${chromeSaid}`);
}

const report: string[] = [];
const problems: string[] = [];

async function run(scheme: 'light' | 'dark', socket: WebSocket) {
  let id = 0;
  const waiting = new Map<number, (message: any) => void>();
  socket.onmessage = event => {
    const message = JSON.parse(String(event.data));
    if (message.id) waiting.get(message.id)?.(message);
    else if (message.method === 'Runtime.exceptionThrown') problems.push(JSON.stringify(message.params.exceptionDetails));
    else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') problems.push(message.params.entry.text);
  };
  const cdp = (method: string, params: object = {}) => new Promise<any>((done, reject) => {
    waiting.set(++id, message => message.error ? reject(new Error(`${method}: ${message.error.message}`)) : done(message.result));
    socket.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async (expression: string) =>
    (await cdp('Runtime.evaluate', {expression, returnByValue: true})).result.value;

  const server = await startPhone({port: 0});
  try {
    for (const domain of ['Page', 'Runtime', 'Log', 'Accessibility']) await cdp(`${domain}.enable`);
    await cdp('Page.setFontSizes', {fontSizes: {standard: 16}});
    await cdp('Emulation.setDeviceMetricsOverride', {width: 360, height: 740, deviceScaleFactor: 2, mobile: true});
    await cdp('Emulation.setTouchEmulationEnabled', {enabled: true});
    await cdp('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: scheme}]});
    await cdp('Page.navigate', {url: server.origin});

    const shows = async (text: string) => {
      for (let i = 0; i < 200; i++) {
        if (await evaluate(`document.getElementById('app')?.innerText.includes(${JSON.stringify(text)})`)) return;
        await sleep(25);
      }
      throw new Error(`screen never showed «${text}»`);
    };
    // A finger on the middle of the button, scrolled into view: a covered button would not react.
    const tap = async (label: string) => {
      await sleep(500);
      const point = await evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(label)}));
        if (!button) return null;
        button.scrollIntoView({block: 'nearest'});
        const box = button.getBoundingClientRect();
        return {x: box.x + box.width / 2, y: box.y + box.height / 2};
      })()`);
      if (!point) throw new Error(`no button «${label}»`);
      await cdp('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [point]});
      await cdp('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    };
    // Checks what is painted, saves a picture and writes what a screen reader would be given.
    const screen = async (name: string) => {
      const seen = await evaluate(`(() => {
        const luminance = color => color.match(/[\\d.]+/g).slice(0, 3).map(v => v / 255)
          .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
          .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const background = node => {
          for (; node; node = node.parentElement) {
            const color = getComputedStyle(node).backgroundColor;
            if (color !== 'rgba(0, 0, 0, 0)') return color;
          }
          return 'rgb(255, 255, 255)';
        };
        const texts = [...document.querySelectorAll('body p, h1, h2, button')].filter(n => n.textContent.trim() && !n.closest('noscript'));
        const ratios = texts.map(n => {
          const a = luminance(getComputedStyle(n).color), b = luminance(background(n));
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
        return {
          sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          heights: [...document.querySelectorAll('button')].map(b => Math.round(b.getBoundingClientRect().height)),
          contrast: Math.min(...ratios),
          focus: document.activeElement.textContent,
          said: document.getElementById('say').textContent,
        };
      })()`);
      assert.equal(seen.sideways, false, `${name}: scrolls sideways`);
      assert.ok(seen.heights.every((h: number) => h >= 48), `${name}: target under 48 px ${seen.heights}`);
      assert.ok(seen.contrast >= 4.5, `${name}: contrast ${seen.contrast}`);
      const {nodes} = await cdp('Accessibility.getFullAXTree');
      const spoken = nodes.filter((n: any) => !n.ignored && ['heading', 'button', 'StaticText', 'status'].includes(n.role.value))
        .map((n: any) => `${n.role.value}: ${n.name?.value ?? ''}`);
      assert.ok(nodes.filter((n: any) => !n.ignored && n.role.value === 'button').every((n: any) => n.name?.value),
        `${name}: unlabeled button`);
      report.push(`## ${scheme} ${name} (min contrast ${seen.contrast.toFixed(1)}, focus «${seen.focus}», ` +
        `announced «${seen.said}»)`, ...spoken, '');
      const {data} = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: true});
      writeFileSync(join(out, `${scheme}-${name}.png`), Buffer.from(data, 'base64'));
    };

    await shows('1 por revisar');
    await screen('01-lista');
    await tap('La reunión');
    await shows('Lo propone');
    await screen('02-huerto');
    await tap('Guardar');
    await shows('¿Guardar esto en tu memoria?');
    await screen('03-confirmar-guardar');
    await tap('Sí, guardar');
    await shows('Guardado');
    await screen('04-guardado');
    await tap('Poner otra propuesta');
    await shows('Ana es alérgica');
    await tap('Ana es alérgica');
    await shows('Lo propone');
    await screen('05-nueces');
    await tap('Descartar');
    await shows('¿Descartar?');
    await screen('06-confirmar-descartar');
    await tap('Sí, descartar');
    await shows('Descartado');
    await screen('07-descartado');

    // Text at twice the size: nothing scrolls sideways and every button still answers to a finger.
    await cdp('Page.setFontSizes', {fontSizes: {standard: 32}});
    await tap('Poner otra propuesta');
    await shows('huerto');
    await screen('08-200-lista');
    await tap('La reunión');
    await shows('Lo propone');
    await screen('09-200-huerto');
    await tap('Guardar');
    await shows('¿Guardar esto');
    await screen('10-200-confirmar');
  } finally {
    await server.close();
  }
}

try {
  const url = await target();
  for (const scheme of ['light', 'dark'] as const) {
    const socket = new WebSocket(url);
    await new Promise((done, reject) => { socket.onopen = done; socket.onerror = reject; });
    await run(scheme, socket);
    socket.close();
  }
  assert.deepEqual(problems, [], 'errors in the browser console');
  writeFileSync(join(out, 'accessibility-tree.txt'), report.join('\n') + '\n');
  process.stdout.write(`Scenes 1 and 2 passed in light and dark. Pictures and accessibility tree in ${out}\n`);
} finally {
  chrome.kill();
  await gone;
  rmSync(profile, {recursive: true, force: true, maxRetries: 5});
}
