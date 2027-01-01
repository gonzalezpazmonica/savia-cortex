// What SC-032 to SC-035 keep as text, field by field: the one list. A field of `words` holds what a person or their
// assistant wrote, and nothing that says a withdrawn text leaves Cortex from it. The others hold what the program writes
// itself or checks against a closed form. A new column or payload field is declared here, or tests/union_four.test.ts
// fails; one of `words` is filled there with a withdrawn text and looked for in every way out. The copy and the restore
// (src/bundle_set.ts), the proposals that wait (src/proposals_cli.ts) and the questions (src/questions.ts) go by it.
//
// 'pairs': the scope of SC-036, words of a closed form that no sentence fits. Each word that is a withdrawn text is hidden
// where it is told or copied (`unsaid`, src/validity.ts); tests/validity_withdrawn.test.ts looks for one in every way out.
// `words` says what a copy and a restore do with a value that says something withdrawn: leave out its row ('drop') or
// keep the row with a fixed word in its place (`instead`). 'held': no copy carries it, and whoever reads it holds it back.
export type Holds = 'id' | 'time' | 'day' | 'closed' | 'derived' | 'identity' | 'pairs' | {words: 'drop' | 'held' | {instead: string}};

const DROP = {words: 'drop'} as const, HELD = {words: 'held'} as const;

// Every column but `namespace` of each table, in the database, in the tray of proposals and in the file of the questions.
export const COLUMNS: Record<string, Record<string, Holds>> = {
  // A thing keeps its row, which its names and notes are joined to: its class gives way to the plain one.
  entities: {id: 'id', class: {words: {instead: 'cosa'}}, merged_into: 'id', recorded_at: 'time'},
  entity_names: {entity_id: 'id', folded: 'derived', name: DROP, recorded_at: 'time'},
  entity_exclusions: {entity_id: 'id', record_id: 'id', recorded_at: 'time'},
  note_reviews: {record_id: 'id', position: 'closed', answer: 'closed', kind: 'closed', date: 'day', via: 'closed', recorded_at: 'time'},
  control_questions: {id: 'id', question: DROP, read: 'closed', expected: 'id', absent: 'id', principal: 'identity', recorded_at: 'time'},
  note_validity: {id: 'id', scope: 'pairs', allowed_use: 'closed'},
  // Its payload is in PAYLOADS.
  control_drafts: {id: 'id', principal: 'identity', payload: HELD, proposed_at: 'time', expires_at: 'time'},
  asked: {memory: 'derived', id: 'derived', question: HELD, kind: HELD, project: HELD, times: 'closed', first_asked: 'time', last_asked: 'time'},
  dropped: {memory: 'derived', n: 'closed'},
};

// Every field of what waits in the tray for a yes, of the changes that SC-032, SC-034 and SC-035 add.
export const PAYLOADS: Record<string, Record<string, Holds>> = {
  entity: {operation: 'closed', action: 'closed', name: HELD, class: HELD, entity_id: 'id', retired_id: 'id', suggested_from: 'closed'},
  // `provenance` is what whoever proposes says of where it comes from.
  review: {operation: 'closed', record_id: 'id', expected_version: 'closed', answer: 'closed', valid_until: 'day', review_on: 'day', provenance: HELD},
  control: {action: 'closed', id: 'id', question: HELD, read: 'closed', expected: 'id', absent: 'id'},
};

export type Words = {field: string; rule: 'drop' | 'held' | {instead: string}};
export const wordsIn = (fields: Record<string, Holds> = {}): Words[] =>
  Object.entries(fields).flatMap(([field, holds]) => typeof holds === 'object' ? [{field, rule: holds.words}] : []);
