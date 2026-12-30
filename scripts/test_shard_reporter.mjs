// Reporter of scripts/test_shards.ts: how many tests each file ran, and the totals the runner says by itself.
export default async function* (source) {
  const files = {};
  const totals = {};
  for await (const {type, data} of source) {
    if ((type === 'test:pass' || type === 'test:fail') && data.details.type !== 'suite') {
      files[data.file] = (files[data.file] ?? 0) + 1;
    } else if (type === 'test:diagnostic' && data.nesting === 0) {
      const line = /^(tests|fail|cancelled) (\d+)$/.exec(data.message);
      if (line) totals[line[1]] = Number(line[2]);
    }
  }
  yield JSON.stringify({files, totals});
}
