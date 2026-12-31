// A bundle and a snapshot are full of identifiers and digests, random at each run. A test that says that a text is not
// in one of them has to look for something that hexadecimal cannot hold, or it fails now and then with nothing wrong.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const HEX = /^[0-9a-f-]{1,12}$/i;
const chancy = (source: string) => [...source.matchAll(/doesNotMatch\(JSON\.stringify\(.*\), \/([^/\n]+)\/\w*[,)]/g)]
  .filter(([, pattern]) => pattern.split('|').some(part => HEX.test(part))).map(([call]) => call);

test('no test looks in random hexadecimal for something that it can hold by chance', () => {
  assert.equal(chancy('assert.doesNotMatch(JSON.stringify(copy()), /garage|0042/);').length, 1);
  assert.equal(chancy('assert.doesNotMatch(JSON.stringify(copy()), /garage|k0042/);').length, 0);
  const found = readdirSync(import.meta.dirname).filter(name => name.endsWith('.test.ts') && name !== 'random_match.test.ts')
    .flatMap(name => chancy(readFileSync(join(import.meta.dirname, name), 'utf8')).map(call => `${name}: ${call}`));
  assert.deepEqual(found, []);
});
