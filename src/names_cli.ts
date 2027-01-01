// SC-032: `cortex nombres`. Reads at once; a thing, another name or a join is a proposal that waits for a yes in
// `cortex proposals`; taking a name away, or a note from a thing, the person does at once.
import { existsSync } from 'node:fs';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { requireDefault } from './location.ts';
import { createKeyring, keyedHash, readKeyring } from './marks.ts';
import { folded } from './names.ts';
import { ProposalStore } from './proposal_store.ts';
import { Store } from './store.ts';

const SUGGESTION_KEY = 'suggestions.key';

export const NAMES_USAGE = `Usage: cortex nombres que <scope.json> <database> <name | id>
       cortex nombres crear <scope.json> <database> <proposal-store> --nombre <name> --clase <class>
       cortex nombres otro <scope.json> <database> <proposal-store> <id> --nombre <name>
       cortex nombres unir <scope.json> <database> <proposal-store> <id> <id to retire>
       cortex nombres sugerir <scope.json> <database> <proposal-store>
       cortex nombres olvidar <scope.json> <database> <id> --nombre <name>
       cortex nombres no-es | si-es <scope.json> <database> <id> <record_id>
`;

// Each verb: whether it takes the proposal store, what else it takes and which flags.
const VERBS: Record<string, {queue: boolean; rest: number; flags: string[]}> = {
  que: {queue: false, rest: 1, flags: []},
  crear: {queue: true, rest: 0, flags: ['--nombre', '--clase']},
  otro: {queue: true, rest: 1, flags: ['--nombre']},
  unir: {queue: true, rest: 2, flags: []},
  sugerir: {queue: true, rest: 0, flags: []},
  olvidar: {queue: false, rest: 1, flags: ['--nombre']},
  'no-es': {queue: false, rest: 2, flags: []},
  'si-es': {queue: false, rest: 2, flags: []},
};

function parse(argv: string[]) {
  const [verb = '', ...given] = argv;
  const shape = Object.hasOwn(VERBS, verb) ? VERBS[verb] : undefined;
  if (!shape) return undefined;
  if (given[0] === '--default') {
    const found = requireDefault();
    given.splice(0, 1, found.identity.path, found.database.path, ...shape.queue ? [found.proposals.path] : []);
  }
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < given.length; i++) {
    if (!given[i].startsWith('--')) positional.push(given[i]);
    else if (shape.flags.includes(given[i]) && !flags.has(given[i]) && i + 1 < given.length) flags.set(given[i], given[++i]);
    else return undefined;
  }
  if (flags.size !== shape.flags.length || positional.length !== (shape.queue ? 3 : 2) + shape.rest) return undefined;
  const [scopePath, database, ...rest] = positional;
  return {verb, scopePath, database, proposalStore: shape.queue ? rest.shift()! : '', rest, flags};
}

function run({verb, scopePath, database, proposalStore, rest, flags}: NonNullable<ReturnType<typeof parse>>): unknown {
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  if (!existsSync(database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  const reading = verb === 'que' || ['crear', 'otro', 'unir', 'sugerir'].includes(verb);
  const main = new Store(database, reading);
  try {
    if (verb === 'que') return main.reader(scope).about({name: rest[0]});
    if (verb === 'olvidar') {
      main.editName(scope, {op: 'forget', entity_id: rest[0], name: flags.get('--nombre')!});
      return {outcome: 'forgotten'};
    }
    if (verb === 'no-es' || verb === 'si-es') {
      main.editName(scope, {op: verb === 'no-es' ? 'exclude' : 'include', entity_id: rest[0], record_id: rest[1]});
      return {outcome: verb === 'no-es' ? 'excluded' : 'included'};
    }
    const proposals = new ProposalStore(proposalStore, {mainPath: database});
    try {
      const propose = (input: Record<string, unknown>, key: string) => {
        const {proposal_id, payload_hash, state} = proposals.create(scope, 'entity', {...input, idempotency_key: key});
        return {proposal_id, payload_hash, state};
      };
      // Each time the person asks is a new request: a repeated one is one more proposal, which they see.
      const key = `cli:${Date.now()}:${process.pid}`;
      if (verb === 'crear') return propose({action: 'create', name: flags.get('--nombre'), class: flags.get('--clase')}, key);
      const things = main.things(scope.namespace);
      const known = (id: string) => {
        if (!things.some(thing => thing.id === id)) throw new CortexError('NOT_FOUND');
        return id;
      };
      if (verb === 'otro') return propose({action: 'alias', entity_id: known(rest[0]), name: flags.get('--nombre')}, key);
      if (verb === 'unir') return propose({action: 'merge', entity_id: known(rest[0]), retired_id: known(rest[1])}, key);
      // Asked for by the person, and only then. A name that waits, or got a no, is not proposed again. A proposal keeps its
      // key after it has ended and lost its text, so the key holds a mark of the name made with a key of this computer.
      let ring = readKeyring(SUGGESTION_KEY);
      if (ring.status === 'absent') ring = createKeyring(SUGGESTION_KEY);
      if (ring.status !== 'ok') throw new CortexError('UNAVAILABLE', 'the key of the suggested names cannot be read');
      const {keys, current} = ring;
      const prefix = 'suggest:';
      const before = proposals.keyed(scope, 'entity', prefix);
      const candidates = main.reader(scope).name_candidates({}).candidates.flatMap(found => {
        const mark = (id: string) => `${prefix}${keyedHash(id, keys.get(id)!, folded(found.name))}:`;
        // Any key of the file: one that was added after the proposal still knows it.
        const marks = [...keys.keys()].map(mark);
        const held = [...before].filter(([key]) => marks.some(one => key.startsWith(one)));
        if (held.some(([, one]) => one.state === 'PENDING' || one.state === 'REJECTED')) return [];
        propose({action: 'create', name: found.name, class: 'cosa', suggested_from: found.notes}, `${mark(current)}${held.length}`);
        return [found];
      });
      return {candidates};
    } finally {
      proposals.close();
    }
  } finally {
    main.close();
  }
}

export function namesCommand(argv: string[]) {
  try {
    const args = parse(argv);
    if (!args) {
      process.stderr.write(NAMES_USAGE);
      process.exitCode = 2;
      return;
    }
    process.stdout.write(JSON.stringify(run(args)) + '\n');
  } catch (error) {
    // Never the name or the text of a note.
    const code = error instanceof CortexError ? error.code : 'UNAVAILABLE';
    const detail = error instanceof CortexError ? error.detail : undefined;
    process.stderr.write(JSON.stringify({error: code, ...(detail === undefined ? {} : {detail})}) + '\n');
    process.exitCode = 1;
  }
}
