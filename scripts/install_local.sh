#!/usr/bin/env bash
# Clean local install and first start of Cortex for one principal and namespace.
#
#   bash scripts/install_local.sh --principal P --namespace N [--proposals]
#   bash scripts/install_local.sh --home DIR --principal P --namespace N [--proposals]
#
# Without --home it is the default memory of the person (`cortex where`, src/location.ts): it is created once, and
# run again it connects to the one there is, for which --principal and --namespace can be left out. It never makes
# a second identity or database beside it and never changes a file of it, mcp.json included (the printed command
# says what was asked for). Two installs at once take turns.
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
# The scope is validated before the folder is created; an existing folder is used only if it is already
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
  echo "Usage: bash scripts/install_local.sh [--home DIR] --principal P --namespace N [--proposals]" >&2
  echo "Without --home: the default memory. If it already exists, --principal and --namespace can be left out." >&2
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
shared=''
if [[ -z "$home" ]]; then
  shared=yes
elif [[ -z "$principal" || -z "$namespace" ]]; then
  usage
fi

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
    // One left out is checked when the memory turns out to exist; a stand-in lets the other be checked now.
    scopeFrom({principal: principal || "-", namespace: namespace || "-"});
  } catch {
    process.stderr.write("install_local: principal and namespace must be nonblank, NUL-free and at most 128 UTF-8 bytes.\n");
    process.exit(2);
  }
' "$root" "$principal" "$namespace" || exit $?

if [[ -n "$shared" ]]; then
  # The rule of where the default memory is lives in src/location.ts alone.
  found=$("$node_bin" --disable-warning=ExperimentalWarning --experimental-strip-types --input-type=module -e '
    import { join } from "node:path";
    import { pathToFileURL } from "node:url";
    const { defaultLocation } = await import(pathToFileURL(join(process.argv[1], "src/location.ts")).href);
    try {
      const { identity, home } = defaultLocation();
      process.stdout.write(`${identity.exists ? "yes" : "no"}\n${home}`);
    } catch (error) {
      process.stderr.write(`install_local: ${error.detail ?? error.code ?? error.message}\n`);
      process.exit(1);
    }
  ' "$root") || exit 1
  home=${found#*$'\n'}
  if [[ ${found%%$'\n'*} == no && ( -z "$principal" || -z "$namespace" ) ]]; then
    say "there is no default memory yet; name who it is for with --principal and --namespace."
    usage
  fi
fi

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
  import { chmodSync, existsSync, linkSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
  import { join } from "node:path";
  import { DatabaseSync } from "node:sqlite";
  import { pathToFileURL } from "node:url";
  const [root, home, principal, namespace, proposals, shared] = process.argv.slice(1);
  const { CortexError, scopeFrom, Store } = await import(pathToFileURL(join(root, "src/store.ts")).href);
  const { loadIdentity } = await import(pathToFileURL(join(root, "src/identity.ts")).href);
  const say = message => process.stderr.write(`install_local: ${message}\n`);
  // Installs of the default memory take turns. The lock of SQLite ends with its process, however it ends.
  if (shared) {
    const turn = new DatabaseSync(join(home, ".install.lock"));
    turn.exec("PRAGMA busy_timeout = 60000");
    // No journal file, so that taking a turn leaves the folder as it was.
    turn.exec("PRAGMA journal_mode = MEMORY");
    turn.exec("BEGIN EXCLUSIVE");
  }
  // A file of the default memory appears whole, and never over one that is there.
  const create = (path, text) => {
    if (!shared) return writeFileSync(path, text, {mode: 0o600});
    const draft = `${path}.${process.pid}`;
    writeFileSync(draft, text, {mode: 0o600, flag: "wx"});
    try { linkSync(draft, path); } finally { unlinkSync(draft); }
  };
  // Files of the default memory that were there keep their mode too.
  const reserve = path => { if (!shared) chmodSync(path, 0o600); };
  const files = {
    scope: join(home, "scope.json"), db: join(home, "cortex.sqlite"), mcp: join(home, "mcp.json"),
  };
  let scopeText;
  if (shared && existsSync(files.scope)) {
    const {scope} = loadIdentity(files.scope);
    if ((principal && principal !== scope.principal) || (namespace && namespace !== scope.namespace)) {
      say(`the default memory already has an identity in ${files.scope}, with another principal or namespace; ` +
        "nothing was changed. Run without --principal and --namespace to connect to it. A program that needs an " +
        "identity of its own uses its own scope file with the database that `cortex where` names.");
      process.exit(1);
    }
    say(`connected to the default memory in ${home}; its identity is unchanged.`);
  } else {
    let scope;
    try {
      scope = scopeFrom({principal, namespace});
    } catch {
      say("principal and namespace must be nonblank, NUL-free and at most 128 UTF-8 bytes.");
      process.exit(2);
    }
    scopeText = JSON.stringify(scope, null, 2) + "\n";
    if (existsSync(files.scope)) {
      if (readFileSync(files.scope, "utf8") !== scopeText) {
        say(`${files.scope} already exists with a different scope; nothing was changed.`);
        process.exit(1);
      }
      say(`kept existing ${files.scope}.`);
      scopeText = undefined;
    }
  }
  // The database before the identity: one that cannot be opened, or was lost, leaves nothing new behind.
  const initialize = () => {
    try {
      new Store(files.db).close();
    } catch (error) {
      if (!(error instanceof CortexError)) throw error;
      say(error.detail ?? error.code);
      process.exit(1);
    }
  };
  let marked = true;
  if (existsSync(files.db) && statSync(files.db).size > 0) {
    // Without a restore mark the server would offer no proposal tool (SC-008 A1, G6); opening the
    // database for writing, as any command does, creates it.
    let unmarked = false;
    if (proposals) {
      const store = new Store(files.db, true);
      unmarked = store.restoreMark() === undefined;
      store.close();
    }
    if (unmarked && shared) {
      marked = false;
      say(`${files.db} has no restore mark yet, which proposals need; it was not modified. The next command ` +
        "that writes to it, such as observe, adds it.");
    } else if (unmarked) {
      new Store(files.db).close();
      say(`added the restore mark that proposals need to ${files.db}; no record was changed.`);
    } else {
      say(`kept existing non-empty database ${files.db}; it was not modified.`);
    }
  } else {
    initialize();
    chmodSync(files.db, 0o600);
    say(`initialized ${files.db}.`);
  }
  reserve(files.db);
  if (scopeText !== undefined) create(files.scope, scopeText);
  reserve(files.scope);
  const args = ["--disable-warning=ExperimentalWarning", "--experimental-strip-types",
    join(root, "src/mcp.ts"), files.scope, files.db,
    ...(proposals ? ["--proposals", join(home, "proposals.sqlite")] : [])];
  const mcpText = JSON.stringify({mcpServers: {"savia-cortex": {command: process.execPath, args}}}, null, 2) + "\n";
  if (existsSync(files.mcp)) {
    if (shared && readFileSync(files.mcp, "utf8") !== mcpText) {
      say(`${files.mcp} differs from what was asked for and was left as it is; the command below is the one asked for.`);
    } else if (readFileSync(files.mcp, "utf8") !== mcpText) {
      say(`${files.mcp} already exists with different content; nothing was changed. Remove it to regenerate.`);
      process.exit(1);
    }
    say(`kept existing ${files.mcp}.`);
  } else {
    create(files.mcp, mcpText);
    say(`wrote ${files.mcp}.`);
  }
  reserve(files.mcp);
' "$root" "$home" "$principal" "$namespace" "$proposals" "$shared"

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
