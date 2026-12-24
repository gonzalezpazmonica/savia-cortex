// A stand-in screen for src/phone_page/app.js: just enough DOM to run the script the server sends
// against the real server and read back what it drew. It does not lay anything out; what a browser
// paints is checked by scripts/phone_browser_check.ts.
import { request } from 'node:http';
import { createContext, runInContext } from 'node:vm';

export class Element {
  children: Array<Element | string> = [];
  attributes: Record<string, string> = {};
  listeners: Record<string, Array<() => void>> = {};
  readonly tag: string;
  constructor(tag: string) { this.tag = tag; }
  setAttribute(name: string, value: string) { this.attributes[name] = String(value); }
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

// What the server script itself asks for, sent as a browser on that origin would send it.
function browserFetch(origin: string) {
  const {hostname, port, host} = new URL(origin);
  return (path: string, options: {method?: string; body?: string; headers?: Record<string, string>} = {}) =>
    new Promise((resolve, reject) => {
      const method = options.method ?? 'GET';
      const req = request({hostname, port, path, method, agent: false,
        headers: {host, ...(method === 'GET' ? {} : {origin}), ...options.headers}}, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({ok: res.statusCode! < 300, status: res.statusCode, json: async () => JSON.parse(body)});
        });
      });
      req.on('error', reject);
      req.end(options.body);
    });
}

export async function openScreen(origin: string, wrapFetch: (fetch: any) => any = fetch => fetch) {
  const fetch = wrapFetch(browserFetch(origin));
  const source = await (await new Promise<{text: string}>((resolve, reject) => {
    const {hostname, port, host} = new URL(origin);
    request({hostname, port, path: '/app.js', headers: {host}, agent: false}, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({text}));
    }).on('error', reject).end();
  })).text;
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
  runInContext(source, createContext({document, fetch, crypto, TextEncoder,
    performance: {now: () => clock}, scrollTo: () => {}}));

  const buttons = () => app.all('button');
  const labels = () => buttons().map(button => button.textContent.replaceAll('\n', ' '));
  const shows = async (text: string) => {
    for (let i = 0; i < 400; i++) {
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
  const comeBack = () => { for (const listener of listeners.visibilitychange ?? []) listener(); };
  return {app, status, labels, shows, tap, comeBack};
}
