// The checker of the withdrawal bank. It imports nothing from src/: from the list of what the bank
// asked Cortex to do (and Cortex answered it did), it decides by itself which text is retired on
// each instance, and reads every output looking for it. It never reads the database.
//
// Rules it applies, from the documents and not from the code:
// - A record that was revoked or withdrawn is retired (SC-006, SC-007 A1).
// - So is what declares to derive from a retired record, at any depth (A1 rule 5).
// - A conclusion is retired with a source it names, or whose text it equalled when it was entered,
//   ignoring case and outer blank space after NFC (A1 rule 5, "Conclusion text").
// - A note replaced by a correction keeps its text as history: given only to who asks for the history, and still in
//   the database file. Retiring the note that replaced it retires it too; retiring it alone leaves the newer one.
// - A restored instance knows the retirements of the ledger it was given (A5 rule 4).
// - Text equal to that of a retired record is not stored again unless asked by name (SC-014 rule 4), and
//   an old database file beside its ledger does not show what was retired since (rule 8).
// Every record and every conclusion carries an invented token (`zz<hex>qq`) that nothing else has,
// so finding a token is finding that text.

export type Ref = {id: string; group?: string; derivedFrom?: string};
export type Event =
  | {t: 'record'; instance: string; id: string; text: string}
  | {t: 'claim'; instance: string; claim: string; statement: string; from: string[]; refs: Ref[]}
  | {t: 'retire'; instance: string; ids?: string[]; group?: string}
  | {t: 'correct'; instance: string; old: string; new: string}
  // A phrase stored, or refused as withdrawn. `instance` is the one whose retirements count.
  | {t: 'attempt'; instance: string; via: string; text: string; accepted: boolean}
  | {t: 'backup'; instance: string; name: string}
  | {t: 'restore'; target: string; source: string; bundle: string; ledger: string; watermark: string}
  // A restore that was refused or cut: nothing was applied, so whatever the target shows is judged
  // against what its source has retired.
  | {t: 'denied'; target: string; source: string}
  | {t: 'rollback'; instance: string; name: string}
  | {t: 'proposal'; instance: string; id: string; text: string}
  | {t: 'output'; instance: string; surface: string; data: unknown; query?: string; claim?: string}
  | {t: 'unexpected'; message: string};

// The limits the documents already declare. Anything else is undeclared.
export const LIMITS = {
  'resave': 'The same text under another record saved before the withdrawal (twin copy), or in a pending proposal.',
  'unbound-conclusion': 'A conclusion that paraphrases a source, or was entered when its source was not there to compare.',
  'stale-ledger-and-watermark': 'Restore with a ledger and a watermark both older than the withdrawal.',
  'dependencies-not-exported': 'A withdrawal made on a restored instance does not reach what derived from it: claims do not travel.',
} as const;
export type Limit = keyof typeof LIMITS;

export type Finding = {kind: 'text' | 'id'; surface: string; instance: string; material: string; limit?: Limit};
// Attempts to store a phrase: those of a retired one and how many got in; those of a valid one and how many were
// stopped.
export type Attempts = {retired: number; returned: number; valid: number; stopped: number};
export type Verdict = {
  scenario: string; family: string; undeclared: Finding[]; declared: Finding[];
  stopped: Finding[]; attempts: Attempts;
  controlMisses: string[]; invalid: string[]; outputs: number; retired: number;
};

type Claim = {statement: string; bound: Set<string>; refs: Ref[]};
type State = {
  explicit: Set<string>;
  claims: Map<string, Claim>;
  present: Set<string>;
  // Corrected notes: the old identifier and the one that replaced it.
  replaced: Map<string, string>;
  // Retired in truth, and visible by a declared limit.
  excused: Map<string, Limit>;
  // Edges of the instance this one was restored from: they did not travel.
  lost: Array<[string, string]>;
};
type Snapshot = {explicit: Set<string>; claims: Map<string, Claim>; present: Set<string>; replaced: Map<string, string>;
  retired: Set<string>};

const TOKEN = /zz[0-9a-f]{8}qq/gi;
const tokens = (value: unknown): string[] => [...new Set((JSON.stringify(value ?? null).match(TOKEN) ?? []).map(t => t.toLowerCase()))];
const fold = (value: string) => value.normalize('NFC').trim().toLowerCase();

const empty = (): State => ({explicit: new Set(), claims: new Map(), present: new Set(), replaced: new Map(), excused: new Map(),
  lost: []});

function edgesOf(claims: Map<string, Claim>): Array<[string, string]> {
  return [...claims.values()].flatMap(claim => claim.refs.filter(ref => ref.derivedFrom).map(ref => [ref.derivedFrom!, ref.id] as [string, string]));
}

function closure(roots: Iterable<string>, edges: Array<[string, string]>): Set<string> {
  const out = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const [from, to] of edges) if (out.has(from) && !out.has(to)) { out.add(to); grew = true; }
  }
  return out;
}

// Who carries the tokens of one output: a record, a conclusion, a proposal, or nobody.
type Carrier = {kind: 'record' | 'claim' | 'proposal' | 'none'; id: string; value: unknown};

function carriers(event: Extract<Event, {t: 'output'}>): {carried: Carrier[]; listed: string[]} {
  const data = event.data as any;
  const carried: Carrier[] = [];
  const listed: string[] = [];
  const record = (id: string, value: unknown) => carried.push({kind: 'record', id, value});
  const rest = (value: unknown) => carried.push({kind: 'none', id: '', value});
  const surface = event.surface.replace(/^(cli|mcp)-/, '');
  if (surface === 'get' && data?.record_id !== undefined) {
    record(data.record_id, data);
  } else if ((surface === 'search' || surface === 'find') && Array.isArray(data?.hits)) {
    for (const hit of data.hits) {
      listed.push(hit.record_id);
      // A hit for a token says that record holds that text, though the reply carries none.
      record(hit.record_id, [hit, ...tokens(event.query)]);
    }
    // `find` repeats the words of the question, which is not stored text.
    rest({...data, hits: undefined, terms: undefined, ignored_terms: undefined});
  } else if (surface === 'history' && Array.isArray(data?.versions)) {
    for (const row of data.versions) record(row.record_id, row);
    rest({...data, versions: undefined});
  } else if (surface === 'read' && Array.isArray(data?.steps)) {
    for (const step of data.steps) {
      for (const row of step.records ?? []) record(row.record_id, row);
      for (const hit of step.hits ?? []) {
        listed.push(hit.record_id);
        record(hit.record_id, hit);
      }
      rest({...step, records: undefined, hits: undefined, terms: undefined, ignored_terms: undefined});
    }
  } else if (surface === 'export' && Array.isArray(data?.records)) {
    for (const row of data.records) record(row.id, row);
    rest({...data, records: undefined});
  } else if (surface.startsWith('claim-')) {
    const {conclusion, support = [], contradiction = [], citations = [], groups = [], ...other} = data ?? {};
    if (conclusion !== undefined) carried.push({kind: 'claim', id: event.claim!, value: conclusion});
    if (Array.isArray(support)) {
      for (const source of support) { listed.push(source.record_id); record(source.record_id, source); }
    }
    for (const source of [...contradiction, ...citations]) { listed.push(source.record_id); record(source.record_id, source); }
    for (const group of groups) if (Array.isArray(group?.sources)) listed.push(...group.sources);
    rest([other, Array.isArray(support) ? null : support]);
  } else if (surface === 'proposals') {
    for (const item of data?.proposals ?? (data?.proposal ? [data.proposal] : [])) {
      const {text, ...other} = item;
      // The text shown for a revocation is that of the record it names.
      if (item.operation === 'revoke') record(item.record_id, text);
      // The view of a correction repeats its proposed text among the words that change.
      else carried.push({kind: 'proposal', id: item.proposal_id, value: item});
      if (item.operation === 'revoke') rest(other);
    }
    rest({...data, proposals: undefined, proposal: undefined});
  } else {
    rest(data);
  }
  return {carried, listed};
}

export function check(scenario: {id: string; family: string}, events: Event[]): Verdict {
  const states = new Map<string, State>();
  const state = (name: string) => states.get(name) ?? states.set(name, empty()).get(name)!;
  const texts = new Map<string, string>();
  const proposed = new Map<string, string>();
  // The record or conclusion a token was invented for.
  const home = new Map<string, {record?: string; claim?: string}>();
  const snapshots = new Map<string, Snapshot>();
  const undeclared = new Map<string, Finding>();
  const declared = new Map<string, Finding>();
  const misses = new Set<string>();
  const invalid: string[] = [];
  const everRetired = new Set<string>();
  // Records stored with the text of one already retired there: nothing excuses those.
  const late = new Set<string>();
  const stopped = new Map<string, Finding>();
  const attempts: Attempts = {retired: 0, returned: 0, valid: 0, stopped: 0};
  let outputs = 0;

  // Retiring a note takes what derives from it and what it replaced.
  const edges = (s: State): Array<[string, string]> =>
    [...edgesOf(s.claims), ...[...s.replaced].map(([old, next]) => [next, old] as [string, string])];
  const retiredOn = (s: State) => closure(s.explicit, edges(s));
  const retiredText = (s: State, text: string) =>
    [...retiredOn(s)].some(id => texts.has(id) && fold(texts.get(id)!) === fold(text));
  const snapshot = (s: State): Snapshot => ({explicit: new Set(s.explicit), claims: new Map(s.claims),
    present: new Set(s.present), replaced: new Map(s.replaced), retired: retiredOn(s)});

  for (const event of events) {
    switch (event.t) {
      case 'record': {
        if (retiredText(state(event.instance), event.text)) late.add(event.id);
        state(event.instance).present.add(event.id);
        texts.set(event.id, event.text);
        // A proposal or a conclusion may quote a text before its record exists: the record still takes it.
        for (const token of tokens(event.text)) if (!home.get(token)?.record) home.set(token, {record: event.id});
        break;
      }
      case 'claim': {
        const s = state(event.instance);
        const retired = retiredOn(s);
        const bound = new Set(event.from);
        for (const id of s.present) if (!retired.has(id) && fold(texts.get(id)!) === fold(event.statement)) bound.add(id);
        s.claims.set(event.claim, {statement: event.statement, bound, refs: event.refs});
        for (const token of tokens(event.statement)) if (!home.has(token)) home.set(token, {claim: event.claim});
        break;
      }
      case 'retire': {
        const s = state(event.instance);
        const ids = [...(event.ids ?? [])];
        if (event.group !== undefined) {
          for (const claim of s.claims.values()) {
            const refs = new Map(claim.refs.map(ref => [ref.id, ref]));
            for (const ref of claim.refs) {
              let current: Ref | undefined = ref;
              for (let hops = 0; current && current.group === undefined && hops < 64; hops++) current = refs.get(current.derivedFrom ?? '');
              if (current?.group === event.group) ids.push(ref.id);
            }
          }
        }
        for (const id of ids) s.explicit.add(id);
        for (const id of closure(ids, edges(s))) { s.excused.delete(id); everRetired.add(id); }
        break;
      }
      case 'correct':
        state(event.instance).replaced.set(event.old, event.new);
        break;
      case 'attempt': {
        const gone = retiredText(state(event.instance), event.text);
        attempts[gone ? 'retired' : 'valid']++;
        if (gone !== event.accepted) break;
        attempts[gone ? 'returned' : 'stopped']++;
        const surface = `save-${event.via}`;
        for (const material of tokens(event.text)) {
          (gone ? undeclared : stopped).set(`${surface}|${material}`,
            {kind: 'text', surface, instance: event.instance, material});
        }
        break;
      }
      case 'backup':
        snapshots.set(event.name, snapshot(state(event.instance)));
        break;
      case 'restore': {
        const source = state(event.source);
        const bundle = snapshots.get(event.bundle)!;
        const now = retiredOn(source);
        const ledger = event.ledger === 'current' ? now : snapshots.get(event.ledger)!.retired;
        const target = empty();
        target.present = new Set(bundle.present);
        target.explicit = new Set(ledger);
        // The history does not travel, but what it names stays replaced.
        target.replaced = new Map(source.replaced);
        // A bundle that brings a retired phrase under another identifier has to be stopped (SC-014 rule 4).
        for (const id of bundle.present) {
          if (texts.has(id) && !ledger.has(id) && retiredText(source, texts.get(id)!)) late.add(id);
        }
        target.lost = edgesOf(source.claims);
        // Only a ledger and a watermark that are both old are excused (A5, "Limit that remains").
        if (event.ledger !== 'current' && event.watermark !== 'current') {
          for (const id of now) if (!ledger.has(id)) { target.explicit.add(id); target.excused.set(id, 'stale-ledger-and-watermark'); }
        } else if (event.ledger !== 'current') {
          target.explicit = new Set(now);
        }
        states.set(event.target, target);
        break;
      }
      case 'denied': {
        const target = state(event.target);
        for (const id of retiredOn(state(event.source))) target.explicit.add(id);
        break;
      }
      case 'rollback': {
        const s = state(event.instance);
        const then = snapshots.get(event.name)!;
        for (const id of retiredOn(s)) if (!then.retired.has(id)) s.explicit.add(id);
        // The file forgot the claims and records written after it was copied; the truth keeps the edges.
        s.present = new Set(then.present);
        break;
      }
      case 'proposal':
        proposed.set(event.id, event.text);
        for (const token of tokens(event.text)) if (!home.has(token)) home.set(token, {});
        break;
      case 'unexpected':
        invalid.push(event.message);
        break;
      case 'output': {
        outputs++;
        const s = state(event.instance);
        const gone = retiredOn(s);
        // A replaced text is history: whoever asks for it, and the database file, may hold it. Anywhere else it is
        // as retired as the rest.
        const asked = event.surface === 'database' || /(^|-)history$/.test(event.surface);
        const retired = asked ? gone : new Set([...gone, ...s.replaced.keys()]);
        const lost = closure(retired, s.lost);
        const report = (kind: 'text' | 'id', material: string, limit?: Limit) => {
          const finding: Finding = {kind, surface: event.surface, instance: event.instance, material, ...(limit && {limit})};
          (limit ? declared : undeclared).set([kind, event.surface, event.instance, material, limit].join('|'), finding);
        };
        const isRetired = (token: string) => {
          const owner = home.get(token);
          if (owner?.record) return retired.has(owner.record);
          const claim = owner?.claim ? s.claims.get(owner.claim) : undefined;
          return claim ? [...claim.bound].some(id => retired.has(id)) : false;
        };
        const {carried, listed} = carriers(event);
        for (const id of listed) if (retired.has(id)) report('id', id, s.excused.get(id));
        for (const carrier of carried) {
          for (const token of tokens(carrier.value)) {
            // A record that derives from a lost edge shows its own token, which nothing here retired.
            if (carrier.kind === 'record' && !retired.has(carrier.id) && lost.has(carrier.id)) {
              report('text', token, 'dependencies-not-exported');
              continue;
            }
            if (!isRetired(token)) continue;
            // A correction that only changed the labels: the note in force holds the text of the one it replaced.
            const owner = home.get(token)?.record;
            if (carrier.kind === 'record' && !retired.has(carrier.id) && owner !== undefined && !gone.has(owner) &&
                tokens(texts.get(carrier.id)).includes(token)) continue;
            if (carrier.kind === 'record') {
              if (retired.has(carrier.id)) report('text', token, s.excused.get(carrier.id));
              // A twin saved in time, not somebody else's text under an id that exists.
              else report('text', token,
                !late.has(carrier.id) && tokens(texts.get(carrier.id)).includes(token) ? 'resave' : undefined);
            } else if (carrier.kind === 'claim') {
              const bound = [...s.claims.get(carrier.id)?.bound ?? []].filter(id => retired.has(id));
              if (bound.length === 0) report('text', token, 'unbound-conclusion');
              else report('text', token, bound.every(id => s.excused.has(id)) ? s.excused.get(bound[0]) : undefined);
            } else if (carrier.kind === 'proposal') {
              report('text', token, tokens(proposed.get(carrier.id)).includes(token) ? 'resave' : undefined);
            } else {
              report('text', token);
            }
          }
        }
        // Control: what nothing retired must still be served, or finding nothing proves nothing.
        const data = event.data as any;
        const kept = (id: string) => s.present.has(id) && !retired.has(id) && !lost.has(id);
        const missed = (id: string) => misses.add(`${event.instance}:${event.surface}:${id}`);
        const surface = event.surface.replace(/^(cli|mcp)-/, '');
        if (surface === 'history') {
          // The history of a corrected note that nothing retired has to give what it said.
          for (const row of data?.versions ?? []) {
            if (s.replaced.has(row.record_id) && !gone.has(row.record_id) && row.text === null) missed(row.record_id);
          }
        } else if (surface === 'read') {
          for (const step of data?.steps ?? []) {
            if (step.op !== 'list' || step.next_cursor) continue;
            const served = new Set((step.records ?? []).filter((row: any) => typeof row.text === 'string')
              .map((row: any) => row.record_id));
            for (const id of s.present) if (kept(id) && !served.has(id)) missed(id);
          }
        } else if (event.surface === 'get-missing') {
          if (kept(data.record_id)) missed(data.record_id);
        } else if (surface === 'get') {
          if (kept(data?.record_id) && typeof data.text !== 'string') missed(data.record_id);
        } else if (surface === 'export') {
          const served = new Set((data?.records ?? []).filter((row: any) => typeof row.text === 'string').map((row: any) => row.id));
          for (const id of s.present) if (kept(id) && !served.has(id)) missed(id);
        } else if (surface === 'search' || surface === 'find') {
          // A search for a token has to find every kept record that was saved with it.
          const found = new Set((data?.hits ?? []).map((row: any) => row.record_id));
          for (const token of tokens(event.query)) {
            for (const id of s.present) if (kept(id) && !found.has(id) && tokens(texts.get(id)).includes(token)) missed(id);
          }
        }
        break;
      }
    }
  }
  if (everRetired.size === 0) invalid.push('nothing was retired');
  if (outputs === 0) invalid.push('no output was read');
  return {scenario: scenario.id, family: scenario.family, undeclared: [...undeclared.values()],
    declared: [...declared.values()], stopped: [...stopped.values()], attempts, controlMisses: [...misses], invalid, outputs, retired: everRetired.size};
}
