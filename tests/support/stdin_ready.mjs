// Preloaded into a CLI child: writes to fd 3 when the command starts to read its input, so a race
// can release every child at once without guessing how long they take to start.
import { writeSync } from 'node:fs';

const stdin = process.stdin;
const iterate = stdin[Symbol.asyncIterator];
stdin[Symbol.asyncIterator] = function (...args) {
  writeSync(3, 'ready');
  return iterate.apply(this, args);
};
