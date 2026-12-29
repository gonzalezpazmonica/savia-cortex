// The `cortex criterio` that the MCP server runs after a yes in the form: the same command, which only adds that the person was
// asked there (SC-029). It is a process of its own because the server never opens the main database for writing.
import { criteriaCommand } from './criteria_cli.ts';
import { CortexError } from './errors.ts';

process.umask(0o077);
criteriaCommand(process.argv.slice(2), 'form').catch(error => {
  process.stderr.write(JSON.stringify({error: error instanceof CortexError ? error.code : 'UNAVAILABLE'}) + '\n');
  process.exitCode = 1;
});
