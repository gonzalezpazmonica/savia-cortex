// The product's MCP server with one change: tools/list publishes the proposed description of
// cortex_find. Every call is answered by src/mcp.ts itself.
//
//   node --experimental-strip-types proxy.ts <scope.json> <database>
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PROPOSED_DESCRIPTION } from './descripcion.ts';

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
  fileURLToPath(new URL('../../../src/mcp.ts', import.meta.url)), ...process.argv.slice(2)],
{stdio: ['pipe', 'pipe', 'inherit']});

process.stdin.pipe(server.stdin);
createInterface({input: server.stdout}).on('line', line => {
  const message = JSON.parse(line);
  for (const tool of message.result?.tools ?? []) {
    if (tool.name === 'cortex_find') tool.description = PROPOSED_DESCRIPTION;
  }
  process.stdout.write(JSON.stringify(message) + '\n');
});
server.on('close', code => process.exit(code ?? 1));
