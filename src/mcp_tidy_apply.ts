// The answers given in the form of the tidy tray (SC-021), applied by the very command `cortex ordenar`. It adds one thing, as
// src/mcp_accept.ts does for a proposal: that the yes was given in the form. src/mcp_tidy.ts runs it as a process of its own, so
// the server neither writes to the main database nor loads what reaches a model (SC-022). Whoever can run commands can run it:
// it proves no more than the form does.
import { CortexError } from './errors.ts';
import { Store } from './store.ts';
import { tidyCommand } from './tidy_cli.ts';

const applyTidy = Store.prototype.applyTidy;
Store.prototype.applyTidy = function (scope, id, change, check) {
  return applyTidy.call(this, scope, id, change, check, 'form');
};

process.umask(0o077);
tidyCommand(process.argv.slice(2)).catch(error => {
  process.stderr.write(JSON.stringify({error: error instanceof CortexError ? error.code : 'UNAVAILABLE'}) + '\n');
  process.exitCode = 1;
});
