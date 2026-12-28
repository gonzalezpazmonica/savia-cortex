// A sentence that was rewritten by hand keeps both starts: «If, if a note…». Prose of the documents, code apart.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const docs = fileURLToPath(new URL('../docs', import.meta.url));

test('no document repeats a short word of its prose', () => {
  const found: string[] = [];
  for (const name of readdirSync(docs, {recursive: true, encoding: 'utf8'}).filter(name => name.endsWith('.md'))) {
    const prose = readFileSync(join(docs, name), 'utf8').replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '`x`');
    for (const [twice] of prose.matchAll(/(?<![\p{L}\p{N}-])(if|the|an|of|to|is|that|and|or|de|la|el|que),?[ \n]+\1(?![\p{L}\p{N}-])/giu)) {
      // A word in capitals is the name of an operator: «joined by AND and …».
      if (!/^\p{Lu}{2}/u.test(twice)) found.push(`${name}: ${twice}`);
    }
  }
  assert.deepEqual(found, []);
});
