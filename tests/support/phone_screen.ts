// A stand-in screen for src/phone_page/app.js: just enough DOM, storage and cookies to run the
// script the server sends against the real server and read back what it drew. It does not lay
// anything out; what a browser paints is checked by scripts/phone_browser_check.ts.
import { HANG_MS } from './hang.ts';
import { request as plain } from 'node:http';
import { request as secure } from 'node:https';
import { createContext, runInContext } from 'node:vm';

export class Element {
  children: Array<Element | string> = [];
  attributes: Record<string, string> = {};
  listeners: Record<string, Array<() => void>> = {};
  value = '';
  readonly tag: string;
  constructor(tag: string) { this.tag = tag; }
  setAttribute(name: string, value: string) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
  }
  addEventListener(type: string, listener: () => void) { (this.listeners[type] ??= []).push(listener); }
  append(...nodes: Array<Element | string>) { this.children.push(...nodes); }
  replaceChildren(...nodes: Array<Element | string>) { this.children = nodes; }
  focus() {}
  get textContent(): string {
    return this.children.map(child => typeof child === 'string' ? child : child.textContent).join('\n');
  }
  set textContent(value: string) { this.children = [value]; }
  all(tag: string): Element[] {
    return this.children.flatMap(child => typeof child === 'string' ? [] :
      [...(child.tag === tag ? [child] : []), ...child.all(tag)]);
  }
}

// What a browser keeps between visits, and the authority it trusts.
export type Browser = {ca?: string; stored: Map<string, unknown>; cookies: Map<string, string>};

// The few calls of IndexedDB the page makes, answered later as the real one does.
function storage(stored: Map<string, unknown>) {
  const later = <T>(result: T) => {
    const req: any = {};
    setImmediate(() => { req.result = result; req.onsuccess?.(); });
    return req;
  };
  const store = {
    get: (key: string) => later(stored.get(key)),
    put: (value: unknown, key: string) => { stored.set(key, value); return later(key); },
    delete: (key: string) => { stored.delete(key); return later(undefined); },
  };
  const db = {createObjectStore: () => store, transaction: () => ({objectStore: () => store})};
  return {open: () => {
    const req: any = {};
    setImmediate(() => { req.result = db; req.onupgradeneeded?.(); req.onsuccess?.(); });
    return req;
  }};
}

function exchange(origin: string, browser: Browser, path: string, method: string,
  headers: Record<string, string>, body?: string) {
  const {protocol, hostname, port, host} = new URL(origin);
  const cookie = [...browser.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  const send = protocol === 'https:' ? secure : plain;
  return new Promise<{status: number; text: string}>((resolve, reject) => {
    const req = send({hostname, port, path, method, agent: false, ca: browser.ca,
      ...(protocol === 'https:' ? {localAddress: hostname} : {}),
      headers: {host, ...(cookie ? {cookie} : {}), ...headers}}, res => {
      for (const set of res.headers['set-cookie'] ?? []) {
        const [name, value] = set.split(';')[0].split('=');
        browser.cookies.set(name, value);
      }
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({status: res.statusCode!, text}));
    });
    req.on('error', reject);
    req.end(body);
  });
}

export async function openScreen(origin: string, wrapFetch: (fetch: any) => any = fetch => fetch,
  browser: Browser = {stored: new Map(), cookies: new Map()}) {
  // What the server script itself asks for, sent as a browser on that origin would send it.
  const fetch = wrapFetch(async (path: string, options: {method?: string; body?: string; headers?: Record<string, string>} = {}) => {
    const method = options.method ?? 'GET';
    const {status, text} = await exchange(origin, browser, path, method,
      {...(method === 'GET' ? {} : {origin}), ...options.headers}, options.body);
    return {ok: status < 300, status, json: async () => JSON.parse(text)};
  });
  const source = (await exchange(origin, browser, '/app.js', 'GET', {})).text;
  const app = new Element('main');
  const status = new Element('div');
  const listeners: Record<string, Array<() => void>> = {};
  let clock = 0;
  const document = {
    hidden: false,
    getElementById: (id: string) => id === 'app' ? app : status,
    createElement: (tag: string) => new Element(tag),
    addEventListener: (type: string, listener: () => void) => { (listeners[type] ??= []).push(listener); },
  };
  runInContext(source, createContext({document, fetch, crypto, TextEncoder, btoa,
    location: {protocol: new URL(origin).protocol}, indexedDB: storage(browser.stored),
    performance: {now: () => clock}, scrollTo: () => {}}));

  const buttons = () => app.all('button');
  const labels = () => buttons().map(button => button.textContent.replaceAll('\n', ' '));
  const shows = async (text: string) => {
    for (const end = Date.now() + HANG_MS; Date.now() < end;) {
      if (app.textContent.includes(text)) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error(`screen never showed «${text}»; it shows:\n${app.textContent}`);
  };
  // `wait` is the time since the screen was drawn.
  const tap = (label: string, wait = 1000) => {
    const button = buttons().find(candidate => candidate.textContent.includes(label));
    if (!button) throw new Error(`no button «${label}» among ${JSON.stringify(labels())}`);
    clock += wait;
    for (const listener of button.listeners.click ?? []) listener();
  };
  const type = (name: string, value: string) => {
    const input = app.all('input').find(candidate => candidate.attributes.name === name);
    if (!input) throw new Error(`no field «${name}»`);
    input.value = value;
  };
  const comeBack = () => { for (const listener of listeners.visibilitychange ?? []) listener(); };
  return {app, status, labels, shows, tap, type, comeBack};
}
