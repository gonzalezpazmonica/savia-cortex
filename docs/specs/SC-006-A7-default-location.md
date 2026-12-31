# SC-006 annex A7: one default memory per person

Status: PROPOSED

## What changes

- There is a default place for the memory of one person, said by one rule: `CORTEX_HOME`, else the XDG data directory. `cortex where` prints it and only looks ([location-v1](../contracts/location-v1.md)).
- The commands and the MCP server accept `--default` in place of `<scope.json> <database>`. Without a default memory they fail and create nothing.
- `scripts/install_local.sh` without `--home` creates it, or connects to the one there is. It never makes a second one or changes an existing one.

Explicit paths behave as before.

## Why

Every command asked for two paths and proposed none, so each consumer made its own database, and what was saved through one door did not come out through another.

## What is lost

- **Separation.** The default memory does not separate confidentiality levels: every connected consumer can read all of it, including what another one saved. It is only for work data. What must not be mixed goes in another database with explicit paths.
- Memories already made elsewhere are not found or joined. Naming their folder in `CORTEX_HOME` makes one of them the default, if its files have the names above.
- Programs started with different `CORTEX_HOME` or `XDG_DATA_HOME` see different memories; with different `CORTEX_STATE_DIR` or `XDG_STATE_HOME`, one database gets different keys and mirrors, and writes can stop with `WITHDRAWAL_KEY_…`. `cortex where` shows what each one gets.
- One identity comes with `--default`. A program that needs its own keeps a scope file and names the database.
- The installer keeps an empty `.install.lock` in the home, so that two installs take turns.
