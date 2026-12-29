# Location contract v1: the default memory

Where the memory of one person is, so that programs that agreed on nothing open the same files. It is a local contract of the command-line tool, the installer and the launch of the MCP server. [SC-006 annex A7](../specs/SC-006-A7-default-location.md), PROPOSED.

## The rule

The *home* of the default memory is:

1. `CORTEX_HOME`, if it is an absolute path;
2. else `savia-cortex` in `XDG_DATA_HOME`, if that is an absolute path;
3. else `.local/share/savia-cortex` in the home folder.

An empty or relative variable is ignored. If none of the three gives an absolute path, Cortex fails with `UNAVAILABLE` and a `detail` that starts with `NO_DEFAULT_LOCATION`.

## `cortex where`

`cortex where` takes no other argument and no input, opens no database, creates and changes nothing, and prints one JSON object on standard output. It exits 0 whether the memory exists or not.

| Field | Value |
|---|---|
| `schema_version` | `1` |
| `exists` | `true` when the identity and the database are there and the database is not empty |
| `home` | the home folder, absolute |
| `home_from` | `CORTEX_HOME` or `XDG` |
| `identity` | the scope file, `scope.json` in the home |
| `database` | `cortex.sqlite` in the home |
| `ledger` | the withdrawal ledger beside the database |
| `mirror` | the mirror of the ledger, in the state directory |
| `key` | the key of the withdrawal marks, in the state directory |
| `proposals` | the proposal queue, `proposals.sqlite` in the home |

Each of the last six is `{"path": "…", "exists": true|false}`. The state directory is `CORTEX_STATE_DIR`, else `savia-cortex` in `XDG_STATE_HOME` or in `.local/state`. The program that asks gets the paths of its own environment.

## `--default`

`--default` goes where `<scope.json> <database>` go:

- `cortex <observe|search|find|revoke|export|restore|batch|status|read> --default`, with the same flags and input as with paths;
- `cortex check --default [--repair-index]`;
- `cortex proposals <verb> --default …`, where it also stands for `<proposal-store>`;
- `node … src/mcp.ts --default [--proposals [--form]]`, where `--proposals` takes no path and uses the queue of the default memory.

`restore --default` ends the pending proposals of the default queue, unless `CORTEX_PROPOSALS_DB` names another.

If there is no default memory, the command or the server fails with exit code 1, `UNAVAILABLE` and a `detail` that starts with `NO_DEFAULT_MEMORY` and says how to create one. It creates nothing. A default memory whose database was lost, with its ledger or mirror still there, is not "no memory": the usual `DATABASE_MISSING` answer is given and `restore --default` can bring it back.

With explicit paths nothing changes.

## Creating it

`bash scripts/install_local.sh --principal P --namespace N [--proposals]`, without `--home`, creates the home (mode 0700) with one identity and the database, or connects to the memory that is there, for which the two names can be left out. A different principal or namespace is refused. It changes no file of an existing memory, and two installs at once leave one.

## Consumers with their own identity

`--default` uses the identity in the home. A program that must be told apart in the notes keeps its own scope file, with the same `namespace` and its own `principal`, and passes it with the `database` (and `proposals`) path that `cortex where` prints. `cortex read … get` and `cortex_get` say `entered_via` and `principal` of each note.

## Confidentiality

The default memory does not separate confidentiality levels: every connected consumer can read all of it. It is only for work data. What must not be mixed goes in another database with explicit paths.

Tests: `tests/location.test.ts` and `tests/install_local.test.ts`.
