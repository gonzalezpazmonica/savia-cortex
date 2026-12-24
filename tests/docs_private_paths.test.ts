import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function files(path: string): string[] {
  if (!statSync(join(root, path)).isDirectory()) return [path];
  return readdirSync(join(root, path)).flatMap(name => files(join(path, name)));
}

// This is a public repository: no directory of a private instance and no home path of a machine.
test('the documents name no private instance directory and no machine home path', () => {
  const found = ['docs', 'README.md', 'CHANGELOG.md', 'ROADMAP.md', 'CONTRIBUTING.md'].flatMap(files)
    .filter(path => /(^|[^\w-])\.savia(?![\w-])|\/home\/(?!runner\b)[a-z][\w-]*\//m.test(readFileSync(join(root, path), 'utf8')));
  assert.deepEqual(found, []);
});
