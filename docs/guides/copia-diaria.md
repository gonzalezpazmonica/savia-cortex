# Copia diaria de Cortex

`scripts/copia_diaria.ts` guarda cada día una copia de los recuerdos y **la recupera en una base vacía, igual que lo harías tú, antes de darla por buena**. No usa la red.

**Qué puedes esperar:** perder como mucho **26 horas** de notas y tardar como mucho **10 minutos** en volver, con Cortex ya descargado en el equipo. Lo guardado después de la copia se pierde.

## Qué hay en cada copia

Una carpeta `copia-<fecha en UTC>` con:

| Fichero | Qué es |
|---|---|
| `partes/` | todo lo de la memoria, en ficheros numerados y un índice, tal como los da [`export-set`](backup-sets.md) con `{"history": true}` |
| `retiradas.jsonl` | el registro de retiradas (`<base>.withdrawn`) |
| `marca.txt` | la marca de agua de esas retiradas |
| `resumen.json` | principal, namespace, recuento y huellas de cada fichero |

Van los recuerdos con su historia, lo apartado, las uniones con sus frases, los criterios, las conclusiones y sus apoyos, las condiciones, las fuentes, la agenda y los expedientes. Al probar la copia se compara todo, no solo los recuerdos. **No hay límite de recuerdos.** Para probarla hace falta sitio en la carpeta temporal: unas tres veces lo que ocupa la base.

Las copias de antes tienen un solo fichero, `bundle.json`. Siguen contando como buenas, se recuperan con la misma orden y se van cuando rotan.

Se conservan las 7 últimas. Una copia con fecha futura (hecha con el reloj adelantado) no cuenta entre ellas ni se borra sola: `copiar` la nombra en un `AVISO` y la nueva se conserva. Una copia tiene nombre `copia-…` solo cuando ha cuadrado en recuento y huellas; un disco lleno o un corte dejan las anteriores como estaban. Si a la base le faltan recuerdos que la última copia sí tiene, no se copia ni se borra nada.

**Si la carpeta vuelve atrás** (alguien repone la base, su registro y el espejo de otro día), lo retirado desde entonces reaparecería. La última copia buena sirve de testigo: si tiene retiradas que tu registro ya no tiene, `copiar` no copia ni borra nada, y escribe la orden que trae el registro del destino.

**Retirar no limpia las copias ya hechas:** las copias anteriores conservan el texto de lo que retires después. Sale solo cuando rotan las 7, y si el temporizador se para, se queda. Para quitarlo ya, haz una copia nueva y borra todas las demás, también las de fecha futura; los `&&` hacen que no se borre nada si la copia nueva falla:

```sh
salida=$(node --experimental-strip-types scripts/copia_diaria.ts copiar <scope.json> <base> --destino ~/copias-cortex) &&
  echo "$salida" &&
  nueva=$(echo "$salida" | grep -o 'copia-[0-9TZ]*') &&
  ls -d ~/copias-cortex/copia-* | grep -vF "/$nueva" | xargs -r -d '\n' rm -r --
```

Si tienes copias de esta carpeta en otro sitio, bórralas también.

**Corregir guarda el texto anterior, también en las copias.** Al recuperar vuelve como historia: solo sale si la pides, nunca en una búsqueda. Para que un texto anterior deje de estar, retira la nota y limpia las copias como arriba. Una nota corregida después de la copia no recupera ninguno de los dos textos si sobrevive el registro: el de antes ya no está vigente y el nuevo no llegó a la copia.

**Una unión deshecha después de la copia** vuelve deshecha si sobrevive el registro: sus notas vuelven a estar en uso y la unión no.

**No entran:**

- **El fichero de episodios.** Es una base aparte, que tú nombras en cada orden. Cópialo a mano con Cortex parado.
- Las propuestas sin aprobar y la bandeja de limpieza. La búsqueda de limpieza se puede repetir.
- Los recuerdos de otros namespaces. De estos se avisa.

## A mano

El destino tiene que existir: así un disco sin montar da error en vez de llenar el de siempre. Mejor un disco distinto del de la base. Si eliges una carpeta de red, será el sistema quien use la red.

```sh
mkdir -m 700 ~/copias-cortex
node --experimental-strip-types scripts/copia_diaria.ts copiar <scope.json> <base> --destino ~/copias-cortex
node --experimental-strip-types scripts/copia_diaria.ts estado <base> --destino ~/copias-cortex
```

Solo se hace una copia a la vez en cada destino: si lanzas otra mientras tanto, se niega con un `AVISO` y no toca nada. No vale para dos equipos que escriban en la misma carpeta de red si esta no respeta los bloqueos.

`estado` termina con error y un `AVISO` si no hay ninguna copia buena de las últimas 26 horas.

Las dos órdenes avisan, sin fallar, de tres cosas que estropearían una recuperación:

- **La clave de retiradas no consta como guardada aparte** (siguiente apartado).
- **El destino está en el mismo disco que la base.** En btrfs o en una carpeta de red puede no notarlo.
- **El espejo de las retiradas está en la misma carpeta que la base.** Pon `CORTEX_STATE_DIR` en otra.

Si usas `CORTEX_STATE_DIR`, ponla también en el temporizador (`Environment=`) y al recuperar.

## Guarda la clave aparte

**La clave de retiradas no va en las copias, y sin ella no se recupera.** Es `withdrawal.key`, en `CORTEX_STATE_DIR` o `~/.local/state/savia-cortex`, y existe desde la primera retirada. Cópiala a mano a un sitio seguro, fuera de este equipo, y confírmalo:

```sh
node --experimental-strip-types scripts/copia_diaria.ts confirmar-clave
```

Solo se anota una huella de la clave. Si la clave cambia, vuelve el aviso. Para probar cada copia, la clave se usa en una carpeta temporal que se borra al acabar; nunca se escribe en el destino.

## Tarea diaria

**Nada de esto está activado.** Cambia las rutas (`%h` es tu carpeta personal) y usa la ruta completa de `node` que aparece en tu `mcp.json`. La tarea copia, comprueba el estado y, si algo falla, te lo enseña en el escritorio.

`~/.config/systemd/user/cortex-copia.service`

```ini
[Unit]
Description=Copia diaria de Cortex
OnFailure=cortex-copia-aviso.service

[Service]
Type=oneshot
ExecStart=/usr/bin/node --experimental-strip-types %h/savia-cortex/scripts/copia_diaria.ts copiar %h/cortex/scope.json %h/cortex/cortex.sqlite --destino %h/copias-cortex
ExecStart=/usr/bin/node --experimental-strip-types %h/savia-cortex/scripts/copia_diaria.ts estado %h/cortex/cortex.sqlite --destino %h/copias-cortex
```

`~/.config/systemd/user/cortex-copia-aviso.service`

```ini
[Unit]
Description=Aviso de que la copia de Cortex ha fallado

[Service]
Type=oneshot
ExecStart=/usr/bin/notify-send -u critical "La copia de Cortex ha fallado" "Mira por qué con: journalctl --user -u cortex-copia -n 20"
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

`Persistent=true` hace la copia al encender si el equipo estaba apagado a su hora. Para activarlo, cuando quieras (la segunda línea enseña el aviso, para comprobar que lo ves):

```sh
systemctl --user daemon-reload
systemctl --user start cortex-copia-aviso.service
systemctl --user enable --now cortex-copia.timer
```

## Verlo también en Claude Code

Si la tarea no llega a ejecutarse, nadie te avisa en el escritorio. Para verlo al abrir Claude Code, añade este gancho a `~/.claude/settings.json` (tampoco está puesto). No dice nada si todo va bien:

```json
{"hooks": {"SessionStart": [{"hooks": [{"type": "command",
  "command": "node --disable-warning=ExperimentalWarning --experimental-strip-types ~/savia-cortex/scripts/copia_diaria.ts estado ~/cortex/cortex.sqlite --destino ~/copias-cortex 2>&1 >/dev/null || true"}]}]}}
```

## Recuperar

Necesitas las copias, la clave que guardaste aparte y Cortex descargado. Ejecuta las órdenes desde su carpeta. Si `~/cortex` todavía existe, apártala antes con otro nombre: no borres nada hasta acabar.

1. Pon la clave en su sitio. Sáltate este paso si nunca retiraste nada o si el equipo es el mismo y la clave sigue ahí:

```sh
(umask 077; mkdir -p ~/.local/state/savia-cortex; cp <clave-guardada> ~/.local/state/savia-cortex/withdrawal.key)
chmod 600 ~/.local/state/savia-cortex/withdrawal.key
```

2. Crea una instalación nueva con el mismo principal y namespace (están en el `resumen.json` de cada copia). No guardes nada en ella.

```sh
bash scripts/install_local.sh --home ~/cortex --principal <principal> --namespace <namespace>
```

3. **Solo si sobrevive el registro de la base perdida** (`cortex.sqlite.withdrawn`), ponlo junto a la nueva. Sin él, lo retirado después de la copia volverá: retíralo otra vez.

```sh
cp <registro-que-sobrevive> ~/cortex/cortex.sqlite.withdrawn
```

4. Recupera la última copia buena. Compara cada nota con la copia y dice de qué hora es:

```sh
node --experimental-strip-types scripts/copia_diaria.ts recuperar ~/cortex/scope.json ~/cortex/cortex.sqlite --destino ~/copias-cortex
```

5. Lee una nota que recuerdes:

```sh
echo '{"query":"<una-palabra>","limit":5}' | node --experimental-strip-types src/cli.ts find ~/cortex/scope.json ~/cortex/cortex.sqlite
```

Si el paso 4 para por un texto que se retiró y se volvió a guardar, dice qué añadir: `--keep <record_id>` por cada nota que quieras conservar.

Si falta la clave, para con `WITHDRAWAL_KEY_MISSING` y no recupera ninguna nota. Conserva las copias, busca la clave y repite el paso 4.
