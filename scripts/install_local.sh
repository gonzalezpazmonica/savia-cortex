#!/usr/bin/env bash
# Clean local install and first start of Cortex for one principal and namespace.
#
#   bash scripts/install_local.sh --home DIR --principal P --namespace N
#
# Checks the Node version against package.json engines and that node:sqlite ships FTS5,
# runs `npm ci --ignore-scripts` when node_modules is missing, then creates DIR (0700) with
# scope.json, an initialized cortex.sqlite and mcp.json (all 0600). Status goes to stderr;
# stdout carries only the equivalent `claude mcp add` command. Re-running is idempotent:
# an existing non-empty database is never touched, and a different scope.json is refused.
#
# Test hooks (simulate an unsupported runtime without installing another Node):
#   CORTEX_INSTALL_FAKE_NODE_VERSION=X.Y.Z  report this Node version to the engines check
#   CORTEX_INSTALL_FAKE_NO_FTS5=1           make the FTS5 probe use a missing module
set -euo pipefail
umask 077

usage() {
  echo "Usage: bash scripts/install_local.sh --home DIR --principal P --namespace N" >&2
  exit 2
}

home='' principal='' namespace=''
while (($#)); do
  case "$1" in
    --home|--principal|--namespace)
      (($# >= 2)) || usage
      declare "${1#--}=$2"
      shift 2 ;;
    *) usage ;;
  esac
done
[[ -n "$home" && -n "$principal" && -n "$namespace" ]] || usage

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$root"
say() { echo "install_local: $*" >&2; }

if ! command -v node >/dev/null; then
  say "node was not found in PATH; install the Node version required by package.json engines."
  exit 1
fi

# Runtime check: engines range (only the ">=X.Y.Z" form is used by this repository) and FTS5.
node --disable-warning=ExperimentalWarning --input-type=module -e '
  import { readFileSync } from "node:fs";
  const fail = message => { process.stderr.write(`install_local: ${message}\n`); process.exit(1); };
  const range = JSON.parse(readFileSync("package.json", "utf8")).engines?.node ?? "";
  const floor = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(range.trim());
  if (!floor) fail(`unsupported engines.node range "${range}" in package.json.`);
  const version = process.env.CORTEX_INSTALL_FAKE_NODE_VERSION || process.versions.node;
  const parts = version.split(".").map(Number);
  const wanted = floor.slice(1).map(Number);
  const cmp = parts.map((part, i) => part - wanted[i]).find(diff => diff !== 0) ?? 0;
  if (cmp < 0) fail(`Node ${version} is below the engines requirement "${range}"; install a newer Node.`);
  let sqlite;
  try {
    sqlite = await import("node:sqlite");
  } catch {
    fail(`Node ${version} does not provide node:sqlite, which Cortex needs with FTS5.`);
  }
  const module = process.env.CORTEX_INSTALL_FAKE_NO_FTS5 ? "fts5_unavailable" : "fts5";
  const db = new sqlite.DatabaseSync(":memory:");
  try {
    db.exec(`CREATE VIRTUAL TABLE probe USING ${module}(text)`);
  } catch {
    fail(`node:sqlite in Node ${version} was built without FTS5; use an official Node build.`);
  } finally {
    db.close();
  }
' || exit 1

if [[ ! -d node_modules ]]; then
  say "node_modules is missing; running npm ci --ignore-scripts."
  npm ci --ignore-scripts --no-audit --no-fund >&2
fi

mkdir -p -- "$home"
chmod 700 -- "$home"
home=$(cd -- "$home" && pwd -P)

# scope.json, mcp.json and the store are written by one Node step so JSON escaping is exact.
node --disable-warning=ExperimentalWarning --experimental-strip-types --input-type=module -e '
  import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
  import { join } from "node:path";
  import { pathToFileURL } from "node:url";
  const [root, home, principal, namespace] = process.argv.slice(1);
  const { scopeFrom, Store } = await import(pathToFileURL(join(root, "src/store.ts")).href);
  const say = message => process.stderr.write(`install_local: ${message}\n`);
  let scope;
  try {
    scope = scopeFrom({principal, namespace});
  } catch {
    say("principal and namespace must be nonblank, NUL-free and at most 128 UTF-8 bytes.");
    process.exit(2);
  }
  const files = {
    scope: join(home, "scope.json"), db: join(home, "cortex.sqlite"), mcp: join(home, "mcp.json"),
  };
  const scopeText = JSON.stringify(scope, null, 2) + "\n";
  if (existsSync(files.scope)) {
    if (readFileSync(files.scope, "utf8") !== scopeText) {
      say(`${files.scope} already exists with a different scope; nothing was changed.`);
      process.exit(1);
    }
    say(`kept existing ${files.scope}.`);
  } else {
    writeFileSync(files.scope, scopeText, {mode: 0o600});
  }
  if (existsSync(files.db) && statSync(files.db).size > 0) {
    say(`kept existing non-empty database ${files.db}; it was not modified.`);
  } else {
    new Store(files.db).close();
    say(`initialized ${files.db}.`);
  }
  const args = ["--disable-warning=ExperimentalWarning", "--experimental-strip-types",
    join(root, "src/mcp.ts"), files.scope, files.db];
  const mcpText = JSON.stringify({mcpServers: {"savia-cortex": {command: "node", args}}}, null, 2) + "\n";
  if (existsSync(files.mcp) && readFileSync(files.mcp, "utf8") === mcpText) {
    say(`kept existing ${files.mcp}.`);
  } else {
    writeFileSync(files.mcp, mcpText, {mode: 0o600});
    say(`wrote ${files.mcp}.`);
  }
' "$root" "$home" "$principal" "$namespace"

printf 'claude mcp add savia-cortex -- node --disable-warning=ExperimentalWarning --experimental-strip-types %q %q %q\n' \
  "$root/src/mcp.ts" "$home/scope.json" "$home/cortex.sqlite"
