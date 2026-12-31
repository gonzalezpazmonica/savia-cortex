// The default memory of one person (SC-006 annex A7, docs/contracts/location-v1.md). This is the one place that says
// where it is: `cortex where`, `--default` and the installer ask here, so that programs that agreed on nothing open
// the same files. It only looks: nothing here creates or changes anything.
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { CortexError } from './errors.ts';
import { ledgerPaths } from './ledger.ts';
import { stateDir } from './marks.ts';

export const NO_DEFAULT_MEMORY = 'NO_DEFAULT_MEMORY: there is no default memory for this person yet. Create it with ' +
  '`bash scripts/install_local.sh --principal NAME --namespace NAME` in the Cortex folder, or pass <scope.json> ' +
  '<database> instead of --default. `cortex where` says where it is looked for. Nothing was created.';
const NO_LOCATION = 'NO_DEFAULT_LOCATION: neither CORTEX_HOME, XDG_DATA_HOME nor the home folder is an absolute ' +
  'path, so the default memory would depend on the folder a program starts in. Set CORTEX_HOME to an absolute path.';

export type Entry = {path: string; exists: boolean};
export type Location = {
  exists: boolean;
  home: string;
  home_from: 'CORTEX_HOME' | 'XDG';
  identity: Entry;
  database: Entry;
  ledger: Entry;
  mirror: Entry;
  key: Entry;
  proposals: Entry;
};

// CORTEX_HOME if it is an absolute path; else savia-cortex in the XDG data directory. A relative XDG variable is
// invalid and ignored (XDG base directory specification).
function homeFolder(): Pick<Location, 'home' | 'home_from'> {
  const own = process.env.CORTEX_HOME;
  if (own && isAbsolute(own)) return {home: join(own), home_from: 'CORTEX_HOME'};
  const data = process.env.XDG_DATA_HOME;
  const base = data && isAbsolute(data) ? data : join(homedir(), '.local', 'share');
  if (!isAbsolute(base)) throw new CortexError('UNAVAILABLE', NO_LOCATION);
  return {home: join(base, 'savia-cortex'), home_from: 'XDG'};
}

function sizeOf(path: string): number | undefined {
  try {
    const found = statSync(path, {throwIfNoEntry: false});
    return found?.isFile() ? found.size : undefined;
  } catch (error) {
    // Something on the way is a file: there is nothing at that path.
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined;
    throw error;
  }
}

const entry = (path: string): Entry => ({path, exists: sizeOf(path) !== undefined});

export function defaultLocation(): Location {
  const {home, home_from} = homeFolder();
  const database = join(home, 'cortex.sqlite');
  const [ledger, mirror] = ledgerPaths(database);
  const identity = entry(join(home, 'scope.json'));
  return {
    exists: identity.exists && (sizeOf(database) ?? 0) > 0,
    home,
    home_from,
    identity,
    database: entry(database),
    ledger: entry(ledger!),
    mirror: entry(mirror!),
    key: entry(join(stateDir(), 'withdrawal.key')),
    proposals: entry(join(home, 'proposals.sqlite')),
  };
}

// The default memory for a command that is about to open it. A database that was lost, with its ledger still
// there, is a memory: the store says what happened, refuses to make another and lets `restore` bring it back.
export function requireDefault(): Location {
  const found = defaultLocation();
  if (!found.identity.exists || !(found.exists || found.ledger.exists || found.mirror.exists)) {
    throw new CortexError('UNAVAILABLE', NO_DEFAULT_MEMORY);
  }
  return found;
}
