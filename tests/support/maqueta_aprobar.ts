import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Ejecuta el guion de la maqueta con un DOM mínimo, sin navegador ni dependencias.
const PAGE = new URL('../../research/prototypes/aprobar-recuerdos/index.html', import.meta.url);

export class Node_ {
  tag: string;
  kids: (Node_ | string)[] = [];
  attrs: Record<string, string> = {};
  value = '';
  click: () => void = () => {};
  constructor(tag: string) { this.tag = tag; }
  setAttribute(k: string, v: unknown) { this.attrs[k] = String(v); }
  addEventListener(type: string, fn: () => void) { if (type === 'click') this.click = fn; }
  append(...kids: (Node_ | string)[]) { this.kids.push(...kids); }
  replaceChildren(...kids: (Node_ | string)[]) { this.kids = kids; }
  focus() {}
  set textContent(v: string) { this.kids = [v]; }
  get textContent(): string { return this.kids.map((k) => typeof k === 'string' ? k : k.textContent).join(''); }
  all(tag: string): Node_[] {
    return this.kids.flatMap((k) => typeof k === 'string' ? [] : [...(k.tag === tag ? [k] : []), ...k.all(tag)]);
  }
}

// Carga la página con un estado ya guardado y devuelve lo que pinta.
export function load(saved?: object): Node_ {
  const source = /<script>([\s\S]*?)<\/script>/.exec(readFileSync(PAGE, 'utf8'))![1]!;
  const app = new Node_('main');
  const sayBox = new Node_('div');
  runInNewContext(source, {
    document: {
      hidden: false,
      createElement: (tag: string) => new Node_(tag),
      getElementById: (id: string) => id === 'app' ? app : sayBox,
      addEventListener() {},
    },
    window: { scrollTo() {} },
    addEventListener() {},
    localStorage: { getItem: () => saved ? JSON.stringify(saved) : null, setItem() {} },
    performance: { now: () => 0 },
    atob,
    TextDecoder,
  });
  return app;
}

export const WRONG = [4, 9, 14, 18, 23, 27];

export function finished(yes: (n: number) => boolean, attempt = 1) {
  return {
    attempt, screen: 'done',
    answers: Array.from({ length: 30 }, (_, i) => yes(i + 1)),
    ms: new Array(30).fill(5000), undos: 0, stops: 0, away: 0, returns: 0,
  };
}

// El veredicto tal como se ve en la caja «Resultado» y tal como se copia.
export function result(saved: object) {
  const app = load(saved);
  const onScreen = app.all('section')[0]!.textContent;
  const copied = app.all('textarea')[0]!.value;
  return { onScreen, copied };
}
