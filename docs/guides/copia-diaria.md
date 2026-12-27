# Copia diaria de Cortex

`scripts/copia_diaria.ts` guarda cada día una copia de los recuerdos y **la restaura en una base vacía antes de darla por buena**. No usa la red.

## Qué hay en cada copia

Una carpeta `copia-<fecha en UTC>` con:

| Fichero | Qué es |
|---|---|
| `bundle.json` | los recuerdos, tal como los da `export` |
| `retiradas.jsonl` | el registro de retiradas (`<base>.withdrawn`) |
| `marca.txt` | la marca de agua de esas retiradas |
| `resumen.json` | principal, namespace, recuento y huellas de los tres ficheros |

Se conservan las 7 últimas. Una copia con fecha futura (hecha con el reloj adelantado) no cuenta entre ellas ni se borra sola: `copiar` la nombra en un `AVISO` y la nueva se conserva. Una copia tiene nombre `copia-…` solo cuando ha cuadrado en recuento y huellas; un disco lleno o un corte dejan las anteriores como estaban. Si a la base le faltan recuerdos que la última copia sí tiene, no se copia ni se borra nada.

**Retirar no limpia las copias ya hechas:** las copias anteriores conservan el texto de lo que retires después. Sale solo cuando rotan las 7, y si el temporizador se para, se queda. Para quitarlo ya, haz una copia nueva y borra todas las demás, también las de fecha futura; los `&&` hacen que no se borre nada si la copia nueva falla:

```sh
salida=$(node --experimental-strip-types scripts/copia_diaria.ts copiar <scope.json> <base> --destino ~/copias-cortex) &&
  echo "$salida" &&
  nueva=$(echo "$salida" | grep -o 'copia-[0-9TZ]*') &&
  ls -d ~/copias-cortex/copia-* | grep -vF "/$nueva" | xargs -r -d '\n' rm -r --
```

Si tienes copias de esta carpeta en otro sitio, bórralas también.

**No entran** las propuestas sin aprobar, las conclusiones ligadas a fuentes (`claim_*`) ni los recuerdos de otros namespaces (de estos se avisa).

**Límite:** `export` admite 4096 recuerdos y 8 MiB, contando los retirados. Cortex avisa al acercarse; pasado el límite la copia falla y lo dice.

## A mano

El destino tiene que existir: así un disco sin montar da error en vez de llenar el de siempre. Mejor un disco distinto del de la base. Si eliges una carpeta de red, será el sistema quien use la red.

```sh
mkdir -m 700 ~/copias-cortex
node --experimental-strip-types scripts/copia_diaria.ts copiar <scope.json> <base> --destino ~/copias-cortex
node --experimental-strip-types scripts/copia_diaria.ts estado --destino ~/copias-cortex
```

Solo se hace una copia a la vez en cada destino: si lanzas otra mientras tanto, se niega con un `AVISO` y no toca nada. No vale para dos equipos que escriban en la misma carpeta de red si esta no respeta los bloqueos.

`estado` termina con error y un `AVISO` si no hay ninguna copia buena de las últimas 26 horas.

## Temporizador

**Nada de esto está activado.** Cambia las rutas (`%h` es tu carpeta personal) y usa la ruta completa de `node` que aparece en tu `mcp.json`.

`~/.config/systemd/user/cortex-copia.service`

```ini
[Unit]
Description=Copia diaria de Cortex

[Service]
Type=oneshot
ExecStart=/usr/bin/node --experimental-strip-types %h/savia-cortex/scripts/copia_diaria.ts copiar %h/cortex/scope.json %h/cortex/cortex.sqlite --destino %h/copias-cortex
```

`~/.config/systemd/user/cortex-copia.timer`

```ini
[Unit]
Description=Copia diaria de Cortex

[Timer]
OnCalendar=daily
Persistent=true

[Install]
WantedBy=timers.target
```

`Persistent=true` hace la copia al encender si el equipo estaba apagado a su hora. Para activarlo, cuando quieras:

```sh
systemctl --user daemon-reload
systemctl --user enable --now cortex-copia.timer
```

## Que el aviso se vea

Un fallo del temporizador queda en `journalctl --user -u cortex-copia`, donde nadie mira. Para verlo al abrir Claude Code, añade este gancho a `~/.claude/settings.json` (tampoco está puesto). No dice nada si todo va bien:

```json
{"hooks": {"SessionStart": [{"hooks": [{"type": "command",
  "command": "node --disable-warning=ExperimentalWarning --experimental-strip-types ~/savia-cortex/scripts/copia_diaria.ts estado --destino ~/copias-cortex 2>&1 >/dev/null || true"}]}]}}
```

## Recuperar

1. Crea una instalación nueva con `scripts/install_local.sh` y el mismo principal y namespace (están en `resumen.json`). No guardes nada en ella.
2. Pon el registro de retiradas junto a la base nueva. Haz **solo una** de estas dos cosas.

   **Si sobrevive el `<base>.withdrawn` de la base perdida, usa ese**: es más reciente, y con el de la copia volvería lo retirado después de ella. Si la base nueva está en la misma ruta que la perdida, ya está en su sitio: no copies nada.

```sh
cp <base-perdida>.withdrawn <base-nueva>.withdrawn
```

   Solo si no sobrevive, usa el de la copia. Lo retirado después de ella volverá: retíralo otra vez.

```sh
cp <copia>/retiradas.jsonl <base-nueva>.withdrawn
```

3. Restaura con la marca de agua de la copia:

```sh
CORTEX_WITHDRAWAL_WATERMARK=$(cat <copia>/marca.txt) node --experimental-strip-types src/cli.ts restore <scope.json> <base-nueva> < <copia>/bundle.json
```

Si `restore` para por un texto que se retiró y se volvió a guardar, dice los identificadores: repite con `--keep <record_id>` por cada uno que quieras conservar.

**La clave de retiradas no va en las copias, y sin ella no se recupera.** Es `withdrawal.key`, en `CORTEX_STATE_DIR` o `~/.local/state/savia-cortex`, y existe desde la primera retirada. Cópiala a mano, a un sitio seguro y aparte, en cuanto retires algo por primera vez. En otro equipo, ponla en su sitio (`chmod 600`) antes de restaurar.

Si falta, `restore` para con `WITHDRAWAL_KEY_MISSING` y no escribe nada. El mensaje ofrece además escribir sin la comprobación: no lo hagas para recuperar, porque lo retirado podría volver a guardarse sin que Cortex lo reconozca. Conserva las copias y busca la clave.
