// SC-033: the documents that say what a read does and which commands and tools there are.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const read = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8');

test('no contract says that reading writes nothing without saying that a question is noted', () => {
  for (const path of ['docs/contracts/context-v0.md', 'docs/contracts/read-v1.md']) {
    const line = read(path).split('\n').find(one => one.includes('one snapshot'))!;
    assert.doesNotMatch(line, /It writes nothing/, path);
    assert.match(line, /state directory[^\n]*SC-033-unanswered-questions\.md/, path);
  }
});

test('the MCP contract has cortex_questions and the README has the command', () => {
  assert.match(read('docs/contracts/mcp-v0.md'), /## cortex_questions\n[\s\S]*--questions[\s\S]*untrusted_question/);
  assert.match(read('README.md'), /^\|[^\n]*`preguntas`[^\n]*`cortex_questions`[^\n]*\|$/m);
});
