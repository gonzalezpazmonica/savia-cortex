// Drives SC-012 in a real headless Chromium at phone size, with touch taps, and reads each screen
// back from the accessibility tree: scenes 1 and 2 on the plain demo, then pairing, deciding and
// revoking over HTTPS on a second loopback address (127.0.0.2), so nothing is opened on the network.
// Not part of `npm test`: it needs a Chromium that the project does not install. No dependencies.
//
//   node --experimental-strip-types scripts/phone_browser_check.ts <chrome binary> <output directory>
import { HANG_MS } from '../tests/support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startPairedPhone, startPhone } from '../src/phone.ts';
import { loopbackAsPrivate } from '../tests/support/loopback.ts';
import { PhoneState } from '../src/phone_state.ts';

const [binary, out] = process.argv.slice(2);
if (!binary || !out) {
  process.stderr.write('Usage: phone_browser_check.ts <chrome binary> <output directory>\n');
  process.exit(2);
}
mkdirSync(out, {recursive: true});
type Chrome = {socket: WebSocket; close: () => Promise<void>};

async function launch(flags: string[] = []): Promise<Chrome> {
  const profile = mkdtempSync(join(resolve(out), 'profile-'));
  // --no-sandbox as Playwright does by default: the browser only ever loads our own pages on loopback.
  const chrome = spawn(binary, ['--headless', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-background-networking', '--no-proxy-server', ...flags, 'about:blank'],
  {stdio: ['ignore', 'ignore', 'pipe']});
  let said = '';
  chrome.stderr!.on('data', chunk => { said = (said + chunk).slice(-4000); });
  const gone = new Promise(done => chrome.once('exit', done));
  const close = async () => {
    chrome.kill();
    await gone;
    // Its child processes may still be writing into the profile after it has gone: try again, so that
    // the cleanup, run in a `finally`, does not fail the check or hide the error that did.
    for (let attempt = 0; ; attempt++) {
      try {
        return rmSync(profile, {recursive: true, force: true});
      } catch (error) {
        if (attempt === 50) throw error;
        await sleep(100);
      }
    }
  };
  const file = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200; i++) {
    if (existsSync(file)) {
      const [port] = readFileSync(file, 'utf8').split('\n');
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as
        Array<{type: string; webSocketDebuggerUrl: string}>;
      const page = pages.find(candidate => candidate.type === 'page');
      if (page) {
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((done, reject) => { socket.onopen = done; socket.onerror = reject; });
        return {socket, close: async () => { socket.close(); await close(); }};
      }
    }
    await sleep(50);
  }
  await close();
  throw new Error(`Chromium did not start: ${said}`);
}

const report: string[] = [];
const problems: string[] = [];

// One tab seen through the debugging protocol, set up as a phone.
async function phoneTab(scheme: 'light' | 'dark', socket: WebSocket, expected: RegExp[] = []) {
  let id = 0;
  const answers: Array<{request: string; status: number}> = [];
  const asked = new Map<string, string>();
  const waiting = new Map<number, (message: any) => void>();
  socket.onmessage = event => {
    const message = JSON.parse(String(event.data));
    if (message.id) waiting.get(message.id)?.(message);
    // The status of every answer, also of those the browser then hides from the page that asked.
    else if (message.method === 'Network.requestWillBeSent') asked.set(message.params.requestId, message.params.request.url);
    else if (message.method === 'Network.responseReceivedExtraInfo') {
      answers.push({request: message.params.requestId, status: message.params.statusCode});
    }
    else if (message.method === 'Runtime.exceptionThrown') problems.push(JSON.stringify(message.params.exceptionDetails));
    else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error' &&
      !expected.some(pattern => pattern.test(message.params.entry.text))) problems.push(message.params.entry.text);
  };
  const cdp = (method: string, params: object = {}) => new Promise<any>((done, reject) => {
    waiting.set(++id, message => message.error ? reject(new Error(`${method}: ${message.error.message}`)) : done(message.result));
    socket.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async (expression: string) =>
    (await cdp('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true})).result.value;

  for (const domain of ['Page', 'Runtime', 'Log', 'Accessibility', 'Network']) await cdp(`${domain}.enable`);
  await cdp('Page.setFontSizes', {fontSizes: {standard: 16}});
  await cdp('Emulation.setDeviceMetricsOverride', {width: 360, height: 740, deviceScaleFactor: 2, mobile: true});
  await cdp('Emulation.setTouchEmulationEnabled', {enabled: true});
  await cdp('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: scheme}]});
  {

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
    // A finger on the field, then the text as the keyboard would give it, replacing what was there.
    const type = async (field: string, text: string) => {
      await evaluate(`(() => { const input = document.querySelector('input[name=${field}]'); input.focus(); input.select(); })()`);
      await cdp('Input.insertText', {text});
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

    // Looked up when read: the browser may report the answer before the address it asked for.
    const answered = () => answers.map(answer => ({url: asked.get(answer.request) ?? '', status: answer.status}));
    return {cdp, evaluate, shows, tap, type, screen, answered};
  }
}

async function demo(scheme: 'light' | 'dark', socket: WebSocket) {
  const {cdp, shows, tap, screen} = await phoneTab(scheme, socket);
  const server = await startPhone({port: 0});
  try {
    await cdp('Page.navigate', {url: server.origin});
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

const listening = (port: number) => readFileSync('/proc/net/tcp', 'utf8').split('\n')
  .map(line => line.trim().split(/\s+/)).filter(row => row[3] === '0A' && row[1].endsWith(
    `:${port.toString(16).toUpperCase().padStart(4, '0')}`)).map(row => row[1].split(':')[0]);
const established = (port: number) => readFileSync('/proc/net/tcp', 'utf8').split('\n')
  .map(line => line.trim().split(/\s+/)).filter(row => row[3] === '01' && row[1].endsWith(
    `:${port.toString(16).toUpperCase().padStart(4, '0')}`)).length;
const refused = (port: number) => new Promise<boolean>(done => {
  const socket = connect(port, '127.0.0.1', () => { socket.destroy(); done(false); });
  socket.on('error', () => done(true));
});

// SHA-256 of the public key: how Chromium is told to accept one test certificate and no other.
const pin = (certificate: string) => createHash('sha256')
  .update(new X509Certificate(certificate).publicKey.export({type: 'spki', format: 'der'})).digest('base64');

function certificate(dir: string, host: string) {
  const script = fileURLToPath(new URL('phone_certificate.sh', import.meta.url));
  const run = spawnSync('sh', [script, dir, host], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  return readFileSync(join(dir, 'server.crt'), 'utf8');
}

async function paired(scheme: 'light' | 'dark') {
  const tmp = mkdtempSync(join(resolve(out), 'paired-'));
  const dir = join(tmp, 'phone'), foreignDir = join(tmp, 'foreign');
  const cert = certificate(dir, '127.0.0.2'), foreignCert = certificate(foreignDir, '127.0.0.3');
  writeFileSync(join(dir, 'phone.json'), JSON.stringify({address: '127.0.0.2', interface: 'lo', port: 0,
    clients: ['127.0.0.0/8'], cert: 'server.crt', key: 'server.key'}));
  const state = new PhoneState(dir);
  const code = state.createCode();
  const server = await (loopbackAsPrivate(), startPairedPhone(dir));
  // Pages of another site: one tries what it can against ours, one request at a time, and another
  // frames it. Apart and in turn, so that the browser stays under the connection limit of its address.
  const foreign = createServer({cert: foreignCert, key: readFileSync(join(foreignDir, 'server.key'))}, (req, res) => {
    res.writeHead(200, {'content-type': 'text/html'});
    if (req.url === '/marco') return res.end(`<!doctype html><title>marco</title><iframe src="${server.origin}/"></iframe>`);
    res.end(`<!doctype html><title>ajena</title><p>Otra página</p><script>
      (async () => {
        for (const path of ['/api/pair', '/api/nonce', '/api/session', '/api/decide', '/api/demo/next'])
          await fetch('${server.origin}' + path, {method: 'POST', mode: 'no-cors', credentials: 'include', body: '{}'})
            .catch(() => {});
        await fetch('${server.origin}/api/pending', {credentials: 'include'}).then(r => r.text())
          .then(t => document.title = 'leyó ' + t, () => document.title = 'no pudo leer');
      })();
    </script>`);
  });
  await new Promise<void>(done => foreign.listen(0, '127.0.0.3', done));
  const foreignOrigin = `https://127.0.0.3:${(foreign.address() as {port: number}).port}`;
  let browser: Chrome | undefined;
  try {
    assert.deepEqual(listening(server.port), ['0200007F'], 'it listens on 127.0.0.2 and nowhere else');
    assert.ok(await refused(server.port), '127.0.0.1 answers');

    // A browser that does not trust the certificate does not get to the page.
    const stranger = await launch();
    try {
      const tab = await phoneTab(scheme, stranger.socket, [/ERR_CERT/]);
      const {errorText} = await tab.cdp('Page.navigate', {url: server.origin});
      assert.match(errorText, /ERR_CERT_AUTHORITY_INVALID/);
    } finally {
      await stranger.close();
    }

    browser = await launch([`--ignore-certificate-errors-spki-list=${pin(cert)},${pin(foreignCert)}`]);
    // Chromium logs the answers the page expects (no session yet, a wrong code, a revoked phone).
    const {cdp, evaluate, shows, tap, type, screen, answered} = await phoneTab(scheme, browser.socket,
      [/status of 40[13]/, /frame-ancestors/, /CORS policy/, /ERR_FAILED/, /ERR_BLOCKED_BY_RESPONSE/]);
    await cdp('Page.navigate', {url: server.origin});
    await shows('Emparejar este móvil');
    assert.equal(await evaluate('window.isSecureContext'), true);
    assert.equal(await evaluate(`fetch('/api/pending').then(r => r.status)`), 401, 'unpaired');
    await screen('p1-emparejar');
    await type('code', code.startsWith('A') ? 'BBBB-BBBB' : 'AAAA-AAAA');
    await tap('Emparejar');
    await shows('Ese código no sirve');
    await screen('p2-codigo-mal');
    await type('code', code.toLowerCase());
    await type('name', 'Móvil de prueba');
    await tap('Emparejar');
    await shows('Falta confirmarlo');
    const [device] = state.devices();
    await shows(device.fingerprint);
    await screen('p3-falta-confirmar');
    state.confirm(device.fingerprint);
    await tap('Ya lo he confirmado');
    await shows('1 por revisar');
    await tap('La reunión');
    await shows('Lo propone');
    await tap('Guardar');
    await shows('¿Guardar esto en tu memoria?');
    await tap('Sí, guardar');
    await shows('Guardado');
    await screen('p4-guardado');
    assert.deepEqual(state.history().map(row => [row.outcome, row.device_id]), [['saved', device.id]]);

    // Closing and reopening keeps the key; no script can read it out, nor the session cookie.
    // Emptied first: the screen being left says the same, and must not pass for the reopened one.
    await evaluate(`document.getElementById('app').textContent = ''`);
    await cdp('Page.navigate', {url: server.origin});
    await shows('No queda nada por revisar');
    assert.equal(await evaluate('document.cookie'), '');
    assert.equal(await evaluate(`new Promise(done => { const open = indexedDB.open('memoria'); open.onsuccess = () => {
      const get = open.result.transaction('device').objectStore('device').get('device');
      get.onsuccess = () => crypto.subtle.exportKey('pkcs8', get.result.privateKey)
        .then(() => done('exported'), () => done('refused'));
    }; })`), 'refused');

    await tap('Poner otra propuesta');
    await shows('Ana es alérgica');
    // Leaves the page shown and waits until none of its connections is open: the browser keeps them
    // after navigating away, and they would count against the limit together with the next page's.
    const leave = async () => {
      await cdp('Page.navigate', {url: 'about:blank'});
      const deadline = Date.now() + HANG_MS;
      while (established(server.port) && Date.now() < deadline) await sleep(50);
      assert.equal(established(server.port), 0, 'connections of the page left are still open');
    };
    await leave();
    let before = answered().length;
    await cdp('Page.navigate', {url: foreignOrigin});
    // Wait for what the page concludes. While it loads it has no title yet, so a title that is not
    // the first one does not mean it has finished.
    const concluded = (title?: string) => title === 'no pudo leer' || !!title?.startsWith('leyó ');
    let title, deadline = Date.now() + HANG_MS;
    while (!concluded(title = await evaluate('document.title')) && Date.now() < deadline) await sleep(50);
    assert.equal(title, 'no pudo leer');
    // Every one of its requests has to be answered, and refused.
    const paths = ['pair', 'nonce', 'session', 'decide', 'demo/next', 'pending'].map(name => `${server.origin}/api/${name}`);
    const tries = () => answered().slice(before).filter(answer => paths.includes(answer.url));
    deadline = Date.now() + HANG_MS;
    while (!paths.every(path => tries().some(answer => answer.url === path)) && Date.now() < deadline) await sleep(50);
    const tried = tries();
    assert.deepEqual([...new Set(tried.map(answer => answer.url))].sort(), [...paths].sort());
    assert.ok(tried.every(answer => answer.status === 403), JSON.stringify(tried.map(a => a.status)));
    assert.equal(state.history().length, 1, 'the foreign page decided something');

    await leave();
    before = answered().length;
    await cdp('Page.navigate', {url: `${foreignOrigin}/marco`});
    const framed = () => answered().slice(before).filter(answer => answer.url === `${server.origin}/`);
    deadline = Date.now() + HANG_MS;
    while (!framed().length && Date.now() < deadline) await sleep(50);
    assert.deepEqual(framed().map(answer => answer.status), [403], 'the framed page');

    await leave();
    await cdp('Page.navigate', {url: server.origin});
    await shows('1 por revisar');
    await tap('Ana es alérgica');
    await shows('Lo propone');
    await tap('Descartar');
    await shows('¿Descartar?');
    state.revoke(device.id);
    await tap('Sí, descartar');
    await shows('ya no está autorizado');
    await screen('p5-revocado');
    assert.equal(state.history().length, 1, 'a revoked phone decided something');
  } finally {
    await browser?.close();
    foreign.close();
    foreign.closeAllConnections();
    await server.close();
    state.close();
    rmSync(tmp, {recursive: true, force: true});
  }
}

for (const scheme of ['light', 'dark'] as const) {
  const browser = await launch();
  try {
    await demo(scheme, browser.socket);
  } finally {
    await browser.close();
  }
  await paired(scheme);
}
assert.deepEqual(problems, [], 'errors in the browser console');
writeFileSync(join(out, 'accessibility-tree.txt'), report.join('\n') + '\n');
process.stdout.write(`Scenes 1 and 2, and pairing over HTTPS on 127.0.0.2, passed in light and dark. ` +
  `Pictures and accessibility tree in ${out}\n`);
