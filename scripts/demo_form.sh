#!/usr/bin/env bash
# Demonstration of the yes given in the conversation (docs/guides/form-approval.md), on invented data.
#
#   bash scripts/demo_form.sh            prepare and open Claude Code (uses a model)
#   bash scripts/demo_form.sh --prepare  prepare and print the command; opens nothing
#
# Everything goes to a new private folder under $TMPDIR. No Claude Code setting is written by this
# script: the server is named only on the command line.
set -euo pipefail
umask 077

[[ $# -eq 0 || ($# -eq 1 && $1 == --prepare) ]] || { echo "Usage: bash scripts/demo_form.sh [--prepare]" >&2; exit 2; }

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
demo=$(mktemp -d "${TMPDIR:-/tmp}/cortex-demo.XXXXXX")
demo=$(cd "$demo" && pwd -P)
# The withdrawal key and the mirror of the ledger go in there too, not where a real memory keeps them.
export CORTEX_STATE_DIR="$demo/state"
bash "$root/scripts/install_local.sh" --home "$demo/home" --principal demo --namespace demo --proposals >/dev/null

# One invented memory to correct and then withdraw. Short: the form has to show the old text and the new one.
printf '%s\n' '{"source_ref":"fixture:demo","observed_at":"2026-12-20T09:00:00Z","text":"La llave inventada del cobertizo está en la caja azul.","idempotency_key":"demo-1"}' |
  node --disable-warning=ExperimentalWarning --experimental-strip-types "$root/src/cli.ts" \
    observe "$demo/home/scope.json" "$demo/home/cortex.sqlite" >/dev/null

# The install's server entry, under another name (so it cannot clash with one already set up) and with --form.
node -e '
  const fs = require("node:fs");
  const [from, to] = process.argv.slice(1);
  const server = JSON.parse(fs.readFileSync(from, "utf8")).mcpServers["savia-cortex"];
  server.args.push("--form");
  server.env = {CORTEX_STATE_DIR: process.env.CORTEX_STATE_DIR};
  fs.writeFileSync(to, JSON.stringify({mcpServers: {"cortex-demo": server}}, null, 2) + "\n", {mode: 0o600});
' "$demo/home/mcp.json" "$demo/mcp.json"

# No shell for the assistant in the demonstration: the form is the only way to a yes.
command=(claude --strict-mcp-config --mcp-config "$demo/mcp.json" --allowedTools 'mcp__cortex-demo' --disallowedTools Bash Edit Write)

cat <<EOF
Datos inventados en $demo (bórralo cuando termines).

Prueba a escribir, una cosa cada vez:
  1. Propón a Cortex que recuerde que el invernadero inventado se riega los martes.
  2. ¿Qué recuerda Cortex del invernadero?
  3. La llave del cobertizo ya no está en la caja azul, sino en la verde. Busca esa nota en Cortex y propón corregirla.
  4. Ahora propón retirar esa misma nota.

Claude Code preguntará primero si confías en la carpeta nueva: es la de la demostración.
En el formulario: flecha derecha abre las opciones, flechas y Espacio eligen, flecha abajo hasta
Accept e Intro. Esc (o Decline) la deja pendiente y no cambia nada.
Qué mirar: que el formulario enseñe la frase entera antes de que decidas. Al corregir (3) salen la vieja y la
nueva, y dice que la vieja se conserva como historia. Al retirar (4) dice que se borra, también la versión anterior.

Orden:
  $(printf '%q ' "${command[@]}")
EOF

if [[ ${1:-} == --prepare ]]; then exit 0; fi
cd "$demo"
exec "${command[@]}"
