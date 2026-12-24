// The capacity warning of the commands that save: observe, batch and the acceptance of a proposal.
import { backupWarning, type Store } from './store.ts';

// On stderr, so the reply of the command keeps its shape. What was saved is already saved: a failure to
// measure never turns that into an error.
export function warnBackup(store: Store, scope: {principal: string; namespace: string}, saved?: string) {
  try {
    const warning = backupWarning(store.backupStatus(scope), saved);
    if (warning) process.stderr.write(JSON.stringify(warning) + '\n');
  } catch {
    process.stderr.write(JSON.stringify({warning: 'BACKUP_STATUS_UNKNOWN'}) + '\n');
  }
}
