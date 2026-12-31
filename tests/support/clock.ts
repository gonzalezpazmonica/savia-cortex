// The only way a test gives Cortex a clock: it takes the place of the clock of the test's own process. The product has
// no option, argument or variable for it.
import type { TestContext } from 'node:test';
import { ProposalStore, type ProposalOptions } from '../../src/proposal_store.ts';

const real = Date.now;
type Clock = () => number;
type Methods = Record<string, (...args: unknown[]) => unknown>;

// The clock may read the real one itself.
const reading = (clock: Clock, own: Clock): Clock => () => {
  Date.now = real;
  try { return clock(); } finally { Date.now = own; }
};

export function under<T>(clock: Clock, run: () => T): T {
  const before = Date.now;
  const fake: Clock = () => reading(clock, fake)();
  Date.now = fake;
  try { return run(); } finally { Date.now = before; }
}

// `make` and then every method of what it makes, and of what a method gives to be called later, run under the clock.
export function timed<T extends object>(clock: Clock | undefined, make: () => T): T {
  if (clock === undefined) return make();
  const made = under(clock, make);
  const proto = Object.getPrototypeOf(made);
  const names = new Set([...Object.keys(made), ...(proto === Object.prototype ? [] : Object.getOwnPropertyNames(proto))]);
  for (const name of names) {
    if (name === 'constructor') continue;
    const method = Object.getOwnPropertyDescriptor(proto === Object.prototype ? made : proto, name)?.value ??
      Object.getOwnPropertyDescriptor(made, name)?.value;
    if (typeof method !== 'function') continue;
    (made as unknown as Methods)[name] = (...args: unknown[]) => under(clock, () => {
      const result = (method as Methods[string]).apply(made, args);
      const plain = typeof result === 'object' && result !== null && Object.getPrototypeOf(result) === Object.prototype &&
        Object.values(result).some(value => typeof value === 'function');
      return plain ? timed(clock, () => result as object) : result;
    });
  }
  return made;
}

// For what waits or serves: the clock takes the place for the rest of the test. A second call changes the clock, and
// does not mock twice: two mocks of one method leave the first one behind.
const clocks = new WeakMap<TestContext, Clock>();
export function setClock(t: TestContext, clock: Clock) {
  if (!clocks.has(t)) {
    const fake: Clock = () => reading(clocks.get(t)!, fake)();
    t.mock.method(Date, 'now', fake);
  }
  clocks.set(t, clock);
}

export function proposalStore(path: string, {now, ...options}: ProposalOptions & {now?: Clock}): ProposalStore {
  return timed(now, () => new ProposalStore(path, options));
}
