import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';

const root = join(import.meta.dirname, '..');

// The minimum Node of engines.node binds positional arguments only to a bare `?`: with `?1` it fails with
// «column index out of range», which later versions do not. A value used twice goes by name (`:ns`).
test('no SQL of the program numbers its parameters, which the minimum Node cannot bind', () => {
  const found = ['src', 'scripts'].flatMap(folder => readdirSync(join(root, folder), {recursive: true, encoding: 'utf8'})
    .filter(file => file.endsWith('.ts'))
    .flatMap(file => readFileSync(join(root, folder, file), 'utf8').split('\n')
      .flatMap((line, at) => /\?[0-9]/.test(line) ? [`${folder}/${file}:${at + 1}`] : [])));
  assert.deepEqual(found, []);
});
