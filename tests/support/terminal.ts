// A command run at a terminal that the process of the test plays: what it writes goes to `out` and `err`, and what it
// asks is answered by `ask`; without it there is no terminal. The commands take no answer from their caller.
import { syncBuiltinESMExports } from 'node:module';
import readline from 'node:readline/promises';

export type Terminal = {out: (text: string) => void; err: (text: string) => void; ask?: (question: string) => Promise<string>};

export async function playing(terminal: Terminal, command: () => Promise<unknown>): Promise<void> {
  const streams = [[process.stdout, terminal.out], [process.stderr, terminal.err]] as const;
  const writes = streams.map(([stream]) => stream.write);
  const ttys = [process.stdin.isTTY, process.stdout.isTTY];
  const {createInterface} = readline;
  streams.forEach(([stream, say], at) => {
    // What the runner of the tests writes is not text.
    stream.write = ((chunk: unknown, ...rest: []) => {
      if (typeof chunk !== 'string') return writes[at].call(stream, chunk as Uint8Array, ...rest);
      say(chunk);
      return true;
    }) as typeof stream.write;
  });
  process.stdin.isTTY = process.stdout.isTTY = terminal.ask !== undefined;
  readline.createInterface = (() => ({question: terminal.ask, close() {}})) as unknown as typeof createInterface;
  syncBuiltinESMExports();
  try {
    await command();
  } finally {
    streams.forEach(([stream], at) => { stream.write = writes[at]; });
    [process.stdin.isTTY, process.stdout.isTTY] = ttys;
    readline.createInterface = createInterface;
    syncBuiltinESMExports();
  }
}
