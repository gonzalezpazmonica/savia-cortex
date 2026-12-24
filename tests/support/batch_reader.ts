// A reader in another process, as the MCP server reads: a read-only Store and one search.
// Usage: batch_reader.ts <database> <query>. Prints the sorted ids, or the error code.
import { Store } from '../../src/store.ts';

const [database, query] = process.argv.slice(2);
try {
  const store = new Store(database, true);
  try {
    const found = store.execute({principal: 'fixture', namespace: 'one'}, 'search', {query, limit: 50}) as
      {hits: {record_id: string}[]; truncated: boolean};
    console.log(JSON.stringify({ids: found.hits.map(hit => hit.record_id).sort(), truncated: found.truncated}));
  } finally {
    store.close();
  }
} catch (error) {
  console.log(JSON.stringify({error: (error as {code?: string}).code ?? 'UNAVAILABLE'}));
}
