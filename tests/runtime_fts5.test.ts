import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

// The store needs FTS5 from the SQLite that ships inside node:sqlite.
// Official Node.js 22.14.0 and 22.15.1 builds lack it ("no such module: fts5");
// 22.16.0 is the first release in the supported line that has it (nodejs/node#57621,
// verified with the official 22.15.1 and 22.16.0 binaries on 2026-12-08, see ADR-003).
// The trigram tokenizer backs case-insensitive substring search per namespace.

const ROWS: Array<[number, string]> = [
  [1, 'synthetic alpha note about the harbour lighthouse'],
  [2, 'synthetic beta note about the mountain refuge'],
  [3, 'synthetic gamma note about the river ferry'],
];

function matchIds(db: DatabaseSync, table: string, query: string): number[] {
  return db.prepare(`SELECT rowid AS id FROM ${table} WHERE ${table} MATCH ? ORDER BY rowid`)
    .all(query)
    .map(row => Number(row.id));
}

test('node:sqlite provides FTS5 with the unicode61 tokenizer', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE VIRTUAL TABLE notes_words USING fts5(body, tokenize = 'unicode61')");
    const insert = db.prepare('INSERT INTO notes_words(rowid, body) VALUES (?, ?)');
    for (const [id, body] of ROWS) insert.run(id, body);
    assert.deepEqual(matchIds(db, 'notes_words', 'LIGHTHOUSE'), [1]);
    assert.deepEqual(matchIds(db, 'notes_words', 'synthetic AND ferry'), [3]);
  } finally {
    db.close();
  }
});

test('node:sqlite provides FTS5 with the case-insensitive trigram tokenizer', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE VIRTUAL TABLE notes_trigram USING fts5(body, tokenize = 'trigram case_sensitive 0')");
    const insert = db.prepare('INSERT INTO notes_trigram(rowid, body) VALUES (?, ?)');
    for (const [id, body] of ROWS) insert.run(id, body);
    // Substring inside a word, in a different case.
    assert.deepEqual(matchIds(db, 'notes_trigram', '"UNTAIN REF"'), [2]);
    assert.deepEqual(matchIds(db, 'notes_trigram', '"thetic"'), [1, 2, 3]);
  } finally {
    db.close();
  }
});
