// Splits the used questions of the failed SC-009 exam into two halves, from the question file alone.
// Questions with an accepted document are grouped by language and first accepted document, so that
// two wordings of one question never sit on both sides; groups go, largest first (then by name), to
// the half that has fewer questions of that language. Questions without one alternate in file order.
export function halves(questions: Array<{id: string; idioma?: string; esperados: string[]}>) {
  const tune: string[] = [];
  const check: string[] = [];
  for (const lang of ['es', 'en']) {
    const own = questions.filter(q => (q.idioma ?? 'es') === lang);
    const groups = new Map<string, string[]>();
    for (const {id, esperados} of own.filter(q => q.esperados.length > 0)) {
      groups.set(esperados[0], [...groups.get(esperados[0]) ?? [], id]);
    }
    const sizes = [0, 0];
    for (const [, ids] of [...groups].sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))) {
      const at = sizes[0] <= sizes[1] ? 0 : 1;
      sizes[at] += ids.length;
      [tune, check][at].push(...ids);
    }
    own.filter(q => q.esperados.length === 0).forEach((q, i) => [tune, check][i % 2].push(q.id));
  }
  return {tune: tune.sort(), check: check.sort()};
}
