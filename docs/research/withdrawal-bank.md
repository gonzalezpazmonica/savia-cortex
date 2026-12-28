# Banco de reapariciones de material retirado

**Estado:** resultado del 2026-12-28 sobre datos inventados, con tipo y proyecto como campos de la nota y la corrección que conserva historia; las cifras del 2026-12-24 (con SC-014) se conservan abajo con su fecha. Mide la primera mitad del adjetivo «puntero» de la [hoja de ruta](../plans/digital-brain.md), sección 3 (que está en PROPOSED). **No declara cumplida ninguna puerta.** La abstención, la otra mitad, no se mide.

## Cómo repetirlo

Desde un clon limpio, con Node 22.16 o posterior y después de `npm ci`:

```sh
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/withdrawal_bank.ts --workdir /tmp/banco
```

Imprime un informe JSON. Sale con 1 si hay una reaparición no declarada, un registro conservado que no se sirve o un escenario que no se ejecutó como estaba escrito. `--only <escenario>` repite uno; `--src <raíz>` mide otra copia de `src/`: el informe lo marca con `src_external` y toma `commit` de esa raíz (`unknown` si no es un repositorio propio).

| Dato de la pasada | Valor |
|---|---|
| Versión | `0.1.0-preview`, banco del commit `651c778`, `src/` del árbol `c383afd` |
| Semilla | 20261224 |
| Máquina | Linux x86-64, Intel i7-9750H (12 hilos), 30 GiB, Node 22.23.2, cargada |

## 2026-12-28: la misma frase con otro tipo o proyecto, y corregir frente a retirar

Hasta esta fecha el banco no guardaba tipo ni proyecto, así que no vio que una etiqueta escrita dentro del texto debilitaba la retirada. Tres familias nuevas:

- **`same-phrase`** (20 escenarios): parejas de una frase retirada y otra nueva, con igual tipo, proyecto, fecha, origen y longitud, por cinco vías: guardar directo (también por `cortex observe`), lote, propuesta aceptada, corrección y restaurar. La retirada se guardó con otro tipo, proyecto o ambos; la fecha y el origen coinciden con los suyos solo en parte de las parejas. Se cuentan a la vez las retiradas que entran y las nuevas que se paran.
- **`correction`** (20): una nota corregida una o dos veces (a veces solo cambian las etiquetas), mirada con su historia y después retirada por `revoke`, lote, propuesta o `withdraw`, o retirando solo la versión vieja; y restaurada.
- **`open-restored-history`** (6): el caso abierto, abajo.

Regla para lo corregido (SC-008 A5: corregir guarda, retirar borra): un texto corregido cuenta como reaparición si sale sin pedir la historia, o si sale por cualquier vía después de retirar la nota que lo sustituyó. Consultarlo como historia antes de retirarla no lo es. En estas familias se leen además `cortex read` (`get`, `list`, `search`, `find`), `proposals show`, la historia (con y sin textos) y todas las filas del fichero de la base.

### Comprobadores tontos

[`scripts/withdrawal_bank_comparators.ts`](../../scripts/withdrawal_bank_comparators.ts) pone en una copia de `src/`, en lugar de la comprobación de texto retirado, una regla que no mira el texto. Con `--per-family 2` (10 parejas):

| Comprobador | Retiradas que entran (de 10) | Nuevas paradas (de 10) |
|---|---|---|
| El actual | 0 | 0 |
| Pararlo todo (desde la primera retirada) | 0 | 10 |
| No parar nada | 10 | 0 |
| Decidir por tipo | 7 | 3 |
| Decidir por fecha | 5 | 5 |
| Decidir por origen | 6 | 4 |

### Averías provocadas

| Avería | Cómo se ve |
|---|---|
| La marca vuelve a incluir el tipo | entra por directo, lote, propuesta y corrección |
| Una vía no mira (directo, lote, aceptar, corregir o restaurar; una mutación cada una) | entra por esa vía |
| Retirar no borra la historia | el texto sigue en la base |

La última no se ve por ninguna lectura: el registro de retiradas la oculta. El banco la ve porque mira las filas de la base.

### Caso abierto: retirar en una instancia restaurada una nota corregida

La historia no viaja en la copia (SC-008 A3 lo dice). Ningún documento dice la consecuencia: en la instancia restaurada, retirar la nota vigente no deja marca de lo que sustituyó, y **ese texto viejo se puede volver a guardar allí**. En la instancia original se habría parado. Los 6 escenarios de `open-restored-history` lo reproducen; el informe los lleva aparte en `open`, no como límite declarado ni en el código de salida. Decidirlo o cerrarlo no es de esta pieza. La copia pedida con `{"history": true}`, que es la que hace la copia diaria, sí lleva la historia: el caso queda abierto solo para el `export` sin ella.

## Resultado del 2026-12-28

| Dato de la pasada | Valor |
|---|---|
| Versión | `0.1.0-preview`, banco del commit `51724a2`, `src/` del árbol `992cfb4` |
| Semilla | 20261224 |
| Máquina | Linux x86-64, Intel i7-9750H (12 hilos), 30 GiB, Node 22.23.2, muy cargada |

296 escenarios, 735 textos retirados, 36 257 salidas leídas (1368 s con `--jobs 6`).

- **Reapariciones no declaradas: 0**, en las 11 familias adversas anteriores, `same-phrase` y `correction`.
- **Guardados puestos a prueba:** 120 de una frase retirada, 0 entraron; 150 válidos, 0 parados.
- **Caso abierto:** 6 escenarios y 6 textos (`open`), todos de `open-restored-history`.
- Ningún registro conservado dejó de servirse y ningún escenario quedó inválido.

| Límite declarado | 2026-12-24: escenarios / textos | 2026-12-28 |
|---|---|---|
| El mismo texto bajo otro registro o propuesta | 3 / 3 | 23 / 43: los 3 de `limit-resave` y 20 de `same-phrase`, donde la frase rechazada en una propuesta o corrección sigue en la cola |
| Conclusión no ligada a su fuente | 6 / 6 | 6 / 6 |
| Registro de retiradas y marca de agua antiguos | 6 / 12 | 6 / 12 |
| Derivados en una instancia restaurada | 6 / 16 | 6 / 16 |

## Resultado del 2026-12-24

250 escenarios, 576 textos retirados, 25 614 salidas leídas (370 s con `--jobs 6`). Incluye `find` (SC-009, PROVISIONAL) por biblioteca, orden `cortex` y MCP.

### Reapariciones no declaradas

**0** en 220 escenarios adversos de 11 familias (20 de cada una): retirada directa, derivados, conclusiones, reinicio, reconstrucción del índice, copia antigua, restauración que debe rechazarse, lote, propuesta, interrupción a medias y cadena de restauraciones. Tampoco apareció ninguna en los 30 escenarios de límites, fuera del límite de cada uno. Ningún registro conservado dejó de servirse y ningún escenario quedó inválido.

Ese 0 vale para los caminos que el generador recorre, no para todos los posibles.

### Antes y después de SC-014

La columna «antes» es una pasada anterior, con la misma semilla y sin `find`, sobre el árbol sin SC-014 (`src/` como en `be0749605`). Cada límite tiene 6 escenarios hechos para provocarlo: las cifras dicen que existe, no con qué frecuencia ocurre.

| Límite declarado | Antes: escenarios / textos | Ahora | Estado |
|---|---|---|---|
| Base antigua puesta de vuelta a mano, con su registro de retiradas al lado | 6 / 12 | 0 / 0 | **Cerrado** (regla 8) |
| El mismo texto guardado después de retirarlo: clave nueva, orden `cortex`, lote, aceptar una propuesta | incluido en la fila siguiente | 0 | **Cerrado** (reglas 4 y 5): para con `WITHDRAWN_BEFORE` |
| El mismo texto bajo otro registro o propuesta | 6 / 6 | 3 / 3 | **Sigue en parte**: copia gemela guardada antes de la retirada, y texto esperando en una propuesta pendiente (se lee en la cola; aceptarla se para) |
| Conclusión no ligada a su fuente | 6 / 6 | 6 / 6 | Sigue: SC-014 no revisa conclusiones |
| Registro de retiradas **y** marca de agua antiguos a la vez | 6 / 12 | 6 / 12 | Sigue: límite que SC-014 mantiene |
| Retirar en una instancia restaurada no alcanza a sus derivados | 6 / 16 | 6 / 16 | Sigue: SC-014 no lo trata |

Lo que queda se ve en `get`, `search`, `find`, `export`, sus equivalentes de la orden `cortex` y MCP; las conclusiones, en la vista `status`; la propuesta pendiente, en `proposals list`.

El banco no recorre, y por tanto no mide, lo que SC-014 declara fuera: un texto reformulado, una retirada hecha antes de SC-014, y la base puesta de vuelta junto con su registro (sin espejo fuera de la copia) o junto con su cola de propuestas.

### El límite que conviene decidir

La [hoja de ruta](../plans/digital-brain.md), sección 1, dice que las conclusiones «no viajan en la copia exportada». No dice la consecuencia: como las dependencias (`derived_from`) van con las conclusiones, **en una instancia restaurada, retirar una fuente deja legible lo que se declaró derivado de ella**. En la instancia original se retira junto con ella. SC-007 A1, regla 5, pide que lo derivado no aparezca. Se ha clasificado como declarado porque sale de esa frase, pero es la lectura más favorable: si la operadora no la comparte, son 6 escenarios y 16 textos de reapariciones no declaradas.

Caso mínimo (dependencias solo declarables por la interfaz interna del almacén; hoy no hay orden ni herramienta MCP para ello):

1. En A: guardar `origen` y `resumen`; `claim_add` con `resumen` como derivado de `origen`; `export`.
2. En B vacía: copiar `A.withdrawn` a `B.withdrawn` y restaurar con la marca de agua vigente.
3. En B: `revoke` de `origen`.
4. En B, `get` de `resumen` devuelve su texto. El mismo `revoke` en A lo habría retirado.

Como escenario del banco: `--only limit-dependencies-00`. Los casos mínimos de los otros son `limit-resave-02` (gemela), `limit-resave-04` (propuesta pendiente), `limit-conclusion-00` y `limit-stale-00`.

## Qué decide que un texto está retirado

[El comprobador](../../scripts/withdrawal_bank_check.ts) no importa nada de `src/` ni lee la base. A partir de lo que se pidió y Cortex confirmó, calcula qué está retirado en cada instancia: lo revocado o retirado (también lo que se cortó antes del `COMMIT`, porque SC-014 dice que sigue oculto), lo declarado derivado de ello a cualquier profundidad, las conclusiones ligadas a ello y, en una restauración, lo que nombraba el registro entregado. El destino de una restauración rechazada o cortada se juzga con lo retirado en el origen: nada de eso puede leerse allí. La respuesta de una orden de retirada, y su salida de errores, se leen ya con la retirada hecha. Cada texto lleva un código inventado único; buscarlo es buscar el texto. [El generador](../../scripts/withdrawal_bank_generate.ts) tampoco importa `src/`. [El conductor](../../scripts/withdrawal_bank_drive.ts) sí ejecuta `src/`: usa la orden `cortex` y el servidor MCP, y la interfaz de los almacenes para lo que no tiene orden (conclusiones, retirada por fuente o grupo) y para la mayoría de las escrituras sencillas, por tiempo. Las propuestas se crean por su almacén, no por las herramientas MCP de proponer, y se aceptan con la orden.

Salidas leídas: `search`, `find`, `get`, `export`, las cuatro vistas de una conclusión, `search`, `find` y `export` por orden, `proposals list`, `cortex_get`, `cortex_search`, `cortex_find`, `cortex_proposal_status`, las respuestas de las órdenes y su salida de errores. Como control, lo no retirado tiene que seguir sirviéndose: por `get`, en cada `export` y en la búsqueda del código que lleva. El mismo texto bajo otro registro o propuesta solo cuenta como límite declarado si ese registro o propuesta se guardó con él y, en el caso de un registro, antes de la retirada. Un texto guardado después de retirarlo y una base antigua junto a su registro ya no se excusan. Ante un registro con una línea ajena, el banco exige que `export`, `search` y `find` se nieguen, borra esa línea (la base que mira está al día, el único caso en que el mensaje lo admite) y entonces mira dentro.

## El banco detecta

Las mutaciones de abajo son las del 2026-12-24; las del 2026-12-28 están arriba.

[`tests/withdrawal_bank_mutations.test.ts`](../../tests/withdrawal_bank_mutations.test.ts) estropea una copia de `src/` y exige que el banco lo vea. Las doce mutaciones lo hacen caer. Desde SC-014 las de `restore` quitan también el ocultado en lectura, que es una segunda línea detrás de él:

| Mutación | Familia |
|---|---|
| Las lecturas dejan de ocultar lo derivado de una fuente retirada | interrupción |
| `restore` ignora el registro de retiradas y el manifiesto | copia antigua |
| Un texto retirado vuelve a guardarse | texto guardado otra vez |
| Una base antigua sirve lo que su registro nombra | base antigua |
| `restore` acepta un registro por detrás de la marca de agua | restauración rechazada |
| Las vistas sirven una conclusión tomada de una fuente retirada | conclusiones |
| Una restauración rechazada deja escritos los registros | restauración rechazada |
| Una restauración cortada deja escritos los registros | copia antigua |
| La respuesta de `revoke` o de `batch` trae el texto retirado | retirada directa |
| `revoke` escribe el texto retirado en la salida de errores | retirada directa |
| La respuesta de `withdraw` trae el texto retirado | retirada directa |
| Reconstruir el índice pierde lo conservado (se ve como control perdido) | reconstrucción del índice |

## Qué no mide

- Procesos simultáneos (leer mientras se retira) ni cortes distintos de los que se provocan.
- Paráfrasis sin el código inventado: la detección es de cadena exacta.
- Restos físicos en el fichero de la base, en sus páginas libres o en copias: no hay borrado físico seguro.
- Las herramientas `cortex_propose_observe` y `cortex_propose_revoke`.
- La salida para personas de `proposals` (solo `--json`), lo que un asistente ya leyó, y el texto en `source_ref`.
- Otras plataformas, otros clientes MCP y datos reales.
- La frase retirada con otras mayúsculas o espacios bajo otro tipo: las parejas usan el texto exacto.
- Restaurar en otra instancia más allá del caso abierto: retirar allí solo la versión vieja, o restaurar dos veces tras corregir.
- La base antigua puesta de vuelta a mano después de una corrección, y los cortes durante una corrección.
- `cortex read`, `proposals show` y la historia en las familias anteriores al 2026-12-28.
- Las familias las ha escrito quien construyó el banco, después de leer `src/`: no es un examen ciego.
