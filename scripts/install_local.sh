#!/usr/bin/env bash
# Clean local install and first start of Cortex for one principal and namespace.
#
#   bash scripts/install_local.sh --home DIR --principal P --namespace N [--proposals]
#
# --proposals also lets the assistant propose memories (SC-008): mcp.json names DIR/proposals.sqlite,
# and nothing is recorded until the operator accepts with `cortex proposals`. Off by default.
#
# Checks the Node version against package.json engines, that it runs TypeScript and that
# node:sqlite ships FTS5, runs `npm ci --ignore-scripts` when node_modules is missing, then
# creates DIR (0700) with scope.json, an initialized cortex.sqlite and mcp.json (all 0600). Status goes to stderr;
# stdout carries only the equivalent `claude mcp add` command. Re-running is idempotent:
# an existing non-empty database is never touched (but --proposals adds the restore mark an old one
# lacks), and a different scope.json is refused.
# The engines check runs before any newer Node option, so an old Node gets a clear message.
# The scope is validated before DIR is created; an existing DIR is used only if it is already
# private (no group/other bits) and is never re-permissioned. mcp.json and the printed command
# name the absolute path of the verified Node binary, not whatever "node" is first in PATH
# later. The script fails if the three files are not there and non-empty at the end.
#
# Test hooks (simulate an unsupported runtime without installing another Node):
#   CORTEX_INSTALL_FAKE_NODE_VERSION=X.Y.Z  report this Node version to the engines check
#   CORTEX_INSTALL_FAKE_NO_FTS5=1           make the FTS5 probe use a missing module
set -euo pipefail
umask 077

usage() {
  echo "Usage: bash scripts/install_local.sh --home DIR --principal P --namespace N [--proposals]" >&2
  exit 2
}

home='' principal='' namespace='' proposals=''
while (($#)); do
  case "$1" in
    --proposals)
      proposals=yes
      shift ;;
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

# Engines check first, with no command-line options: an old Node (18, 20.0-20.10) rejects
# newer flags such as --disable-warning before running anything, which would hide the reason.
# Only the ">=X.Y.Z" engines form is used by this repository.
range=$(node -p 'require("./package.json").engines?.node ?? ""') || exit 1
version=${CORTEX_INSTALL_FAKE_NODE_VERSION:-$(node -p process.versions.node)} || exit 1
if [[ ! "$range" =~ ^\>=[[:space:]]*([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
  say "unsupported engines.node range \"$range\" in package.json."
  exit 1
fi
wanted=("${BASH_REMATCH[@]:1}")
IFS=. read -r -a parts <<<"$version"
for i in 0 1 2; do
  part=${parts[i]:-0}
  if [[ ! "$part" =~ ^[0-9]+$ ]]; then
    say "could not read the Node version \"$version\"."
    exit 1
  fi
  ((10#$part == 10#${wanted[i]})) && continue
  if ((10#$part < 10#${wanted[i]})); then
    say "Node $version is below the engines requirement \"$range\"; install a newer Node."
    exit 1
  fi
  break
done
# Every later step, and the MCP entry, use this exact binary rather than whatever "node" is in
# PATH when the client starts the server.
node_bin=$(node -p process.execPath) || exit 1

# Some distribution builds of Node ship without TypeScript support: the version passes engines,
# but no .ts file of this repository can load.
if ! "$node_bin" --disable-warning=ExperimentalWarning --experimental-strip-types \
  -e 'process.exit(process.features.typescript ? 0 : 1)' 2>/dev/null; then
  say "Node $version cannot run TypeScript files, which Cortex needs; use an official Node build."
  exit 1
fi

"$node_bin" --disable-warning=ExperimentalWarning --input-type=module -e '
  const fail = message => { process.stderr.write(`install_local: ${message}\n`); process.exit(1); };
  const version = process.argv[1];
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
' "$version" || exit 1

if [[ ! -d node_modules ]]; then
  say "node_modules is missing; running npm ci --ignore-scripts --omit=dev."
  # Development dependencies (test tools such as the MCP inspector) are not part of a user install.
  npm ci --ignore-scripts --omit=dev --no-audit --no-fund >&2
fi

# Validate the scope before touching the file system.
"$node_bin" --disable-warning=ExperimentalWarning --experimental-strip-types --input-type=module -e '
  import { join } from "node:path";
  import { pathToFileURL } from "node:url";
  const [root, principal, namespace] = process.argv.slice(1);
  const { scopeFrom } = await import(pathToFileURL(join(root, "src/store.ts")).href);
  try {
    scopeFrom({principal, namespace});
  } catch {
    process.stderr.write("install_local: principal and namespace must be nonblank, NUL-free and at most 128 UTF-8 bytes.\n");
    process.exit(2);
  }
' "$root" "$principal" "$namespace" || exit $?

# An existing directory is never re-permissioned: if others can reach it, refuse.
if [[ -e "$home" ]]; then
  if ! "$node_bin" -e 'const s = require("node:fs").statSync(process.argv[1]);
      process.exit(s.isDirectory() && (s.mode & 0o077) === 0 ? 0 : 1)' "$home"; then
    say "$home already exists and is not a private directory; run chmod 700 on it if it is" \
      "meant for Cortex, or choose a new directory. Nothing was changed."
    exit 1
  fi
else
  mkdir -p -- "$home"
  chmod 700 -- "$home"
fi
home=$(cd -- "$home" && pwd -P)

# scope.json, mcp.json and the store are written by one Node step so JSON escaping is exact.
"$node_bin" --disable-warning=ExperimentalWarning --experimental-strip-types --input-type=module -e '
  import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
  import { join } from "node:path";
  import { pathToFileURL } from "node:url";
  const [root, home, principal, namespace, proposals] = process.argv.slice(1);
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
  chmodSync(files.scope, 0o600);
  if (existsSync(files.db) && statSync(files.db).size > 0) {
    // Without a restore mark the server would offer no proposal tool (SC-008 A1, G6); opening the
    // database for writing, as any command does, creates it.
    let unmarked = false;
    if (proposals) {
      const store = new Store(files.db, true);
      unmarked = store.restoreMark() === undefined;
      store.close();
    }
    if (unmarked) {
      new Store(files.db).close();
      say(`added the restore mark that proposals need to ${files.db}; no record was changed.`);
    } else {
      say(`kept existing non-empty database ${files.db}; it was not modified.`);
    }
  } else {
    new Store(files.db).close();
    say(`initialized ${files.db}.`);
  }
  chmodSync(files.db, 0o600);
  const args = ["--disable-warning=ExperimentalWarning", "--experimental-strip-types",
    join(root, "src/mcp.ts"), files.scope, files.db,
    ...(proposals ? ["--proposals", join(home, "proposals.sqlite")] : [])];
  const mcpText = JSON.stringify({mcpServers: {"savia-cortex": {command: process.execPath, args}}}, null, 2) + "\n";
  if (existsSync(files.mcp)) {
    if (readFileSync(files.mcp, "utf8") !== mcpText) {
      say(`${files.mcp} already exists with different content; nothing was changed. Remove it to regenerate.`);
      process.exit(1);
    }
    say(`kept existing ${files.mcp}.`);
  } else {
    writeFileSync(files.mcp, mcpText, {mode: 0o600});
    say(`wrote ${files.mcp}.`);
  }
  chmodSync(files.mcp, 0o600);
' "$root" "$home" "$principal" "$namespace" "$proposals"

for name in scope.json cortex.sqlite mcp.json; do
  if [[ ! -s "$home/$name" ]]; then
    say "$home/$name is missing or empty after the store step; the install did not complete."
    exit 1
  fi
done

extra=()
if [[ -n "$proposals" ]]; then
  extra=(--proposals "$home/proposals.sqlite")
  say "proposals are on. After the assistant has been started once, review them with:"
  say "$(printf '%q ' "$node_bin" --disable-warning=ExperimentalWarning --experimental-strip-types "$root/src/cli.ts" \
    proposals list "$home/scope.json" "$home/cortex.sqlite" "$home/proposals.sqlite")"
fi
printf 'claude mcp add savia-cortex -- %q --disable-warning=ExperimentalWarning --experimental-strip-types %q %q %q' \
  "$node_bin" "$root/src/mcp.ts" "$home/scope.json" "$home/cortex.sqlite"
if ((${#extra[@]})); then printf ' %q' "${extra[@]}"; fi
printf '\n'
