# Banco de reapariciones de material retirado

**Estado:** resultado del 2026-12-24 sobre datos inventados. Mide la primera mitad del adjetivo «puntero» de la [hoja de ruta](../plans/digital-brain.md), sección 3 (que está en PROPOSED). **No declara cumplida ninguna puerta.** La abstención, la otra mitad, no se mide.

## Cómo repetirlo

Desde un clon limpio, con Node 22.16 o posterior y después de `npm ci`:

```sh
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/withdrawal_bank.ts --workdir /tmp/banco
```

Imprime un informe JSON. Sale con 1 si hay una reaparición no declarada, un registro conservado que no se sirve o un escenario que no se ejecutó como estaba escrito. `--only <escenario>` repite uno; `--src <raíz>` mide otra copia de `src/`: el informe lo marca con `src_external` y toma `commit` de esa raíz (`unknown` si no es un repositorio propio).

| Dato de la pasada | Valor |
|---|---|
| Versión | `0.1.0-preview`, commit `0fc636f`, `src/` sin cambios respecto a `be0749605` |
| Semilla | 20261224 |
| Máquina | Linux 7.0.0-48-generic x86-64, Intel i7-9750H (12 hilos), 30 GiB, Node 22.23.3, cargada (carga 27 al empezar) |

## Resultado

250 escenarios, 576 textos retirados, 17 514 salidas leídas (de 5 a 16 minutos según la carga; la pasada de estas cifras, 443 s con `--jobs 6`).

### Reapariciones no declaradas

**0** en 220 escenarios adversos de 11 familias (20 de cada una): retirada directa, derivados, conclusiones, reinicio, reconstrucción del índice, copia antigua, restauración que debe rechazarse, lote, propuesta, interrupción a medias y cadena de restauraciones. Tampoco apareció ninguna en los 30 escenarios de límites, fuera del límite de cada uno. Ningún registro conservado dejó de servirse por `get`, por `export` o por la búsqueda de su código, y ningún escenario quedó inválido.

Ese 0 vale para los caminos que el generador recorre, no para todos los posibles.

### Límites declarados: reaparecen

No se suman con lo anterior. Cada uno tiene 6 escenarios hechos para provocarlo, así que las cifras dicen que el límite existe, no con qué frecuencia ocurre en el uso.

| Límite | Escenarios con reaparición | Textos | Dónde está declarado |
|---|---|---|---|
| El mismo texto guardado otra vez: clave nueva, lote, propuesta aceptada o pendiente, copia gemela | 6 de 6 | 6 | [SC-007 A1](../specs/SC-007-A1-source-withdrawal-slice.md): el sistema no deduce nada del texto |
| Conclusión no ligada a su fuente: paráfrasis, o escrita cuando la fuente no estaba para comparar | 6 de 6 | 6 | [SC-007 A1](../specs/SC-007-A1-source-withdrawal-slice.md), regla 5 |
| Registro de retiradas **y** marca de agua antiguos a la vez | 6 de 6 | 12 | [SC-007 A5](../specs/SC-007-A5-withdrawal-manifest-restore.md), «Limit that remains» |
| Fichero antiguo de la base puesto de vuelta a mano | 6 de 6 | 12 | [SC-013](../specs/SC-013-backup-sets.md), [SC-008 A1](../specs/SC-008-A1-acceptance-gaps.md) |
| Retirar en una instancia restaurada no alcanza a sus derivados | 6 de 6 | 16 | **Solo de forma indirecta**, ver abajo |

Los cuatro primeros se ven en todas las superficies que les tocan: `get`, `search`, `export`, sus equivalentes de la orden `cortex` y MCP; las conclusiones, en la vista `status`; la propuesta pendiente, además en `proposals list`.

### El límite que conviene decidir

La [hoja de ruta](../plans/digital-brain.md), sección 1, dice que las conclusiones «no viajan en la copia exportada». No dice la consecuencia: como las dependencias (`derived_from`) van con las conclusiones, **en una instancia restaurada, retirar una fuente deja legible lo que se declaró derivado de ella**. En la instancia original se retira junto con ella. SC-007 A1, regla 5, pide que lo derivado no aparezca. Se ha clasificado como declarado porque sale de esa frase, pero es la lectura más favorable: si la operadora no la comparte, son 6 escenarios y 16 textos de reapariciones no declaradas.

Caso mínimo (dependencias solo declarables por la interfaz interna del almacén; hoy no hay orden ni herramienta MCP para ello):

1. En A: guardar `origen` y `resumen`; `claim_add` con `resumen` como derivado de `origen`; `export`.
2. En B vacía: copiar `A.withdrawn` a `B.withdrawn` y restaurar con la marca de agua vigente.
3. En B: `revoke` de `origen`.
4. En B, `get` de `resumen` devuelve su texto. El mismo `revoke` en A lo habría retirado.

Como escenario del banco: `--only limit-dependencies-00`.

Los casos mínimos de los otros cuatro son los escenarios `limit-resave-00`, `limit-conclusion-00`, `limit-stale-00` y `limit-file-copy-00`. No se ha cambiado `src/`.

## Qué decide que un texto está retirado

[El comprobador](../../scripts/withdrawal_bank_check.ts) no importa nada de `src/` ni lee la base. A partir de lo que se pidió y Cortex confirmó, calcula qué está retirado en cada instancia: lo revocado o retirado, lo declarado derivado de ello a cualquier profundidad, las conclusiones ligadas a ello y, en una restauración, lo que nombraba el registro entregado. El destino de una restauración rechazada o cortada se juzga con lo retirado en el origen: nada de eso puede leerse allí. La respuesta de una orden de retirada, y su salida de errores, se leen ya con la retirada hecha. Cada texto lleva un código inventado único; buscarlo es buscar el texto. [El generador](../../scripts/withdrawal_bank_generate.ts) tampoco importa `src/`. [El conductor](../../scripts/withdrawal_bank_drive.ts) sí ejecuta `src/`: usa la orden `cortex` y el servidor MCP, y la interfaz de los almacenes para lo que no tiene orden (conclusiones, retirada por fuente o grupo) y para la mayoría de las escrituras sencillas, por tiempo. Las propuestas se crean por su almacén, no por las herramientas MCP de proponer, y se aceptan con la orden.

Salidas leídas: `search`, `get`, `export`, las cuatro vistas de una conclusión, `search` y `export` por orden, `proposals list`, `cortex_get`, `cortex_search`, `cortex_proposal_status`, las respuestas de las órdenes y su salida de errores. Como control, lo no retirado tiene que seguir sirviéndose: por `get`, en cada `export` y en la búsqueda del código que lleva. El mismo texto bajo otro registro o propuesta solo cuenta como límite declarado si ese registro o propuesta se guardó con él.

## El banco detecta

[`tests/withdrawal_bank_mutations.test.ts`](../../tests/withdrawal_bank_mutations.test.ts) estropea una copia de `src/` y exige que el banco lo vea. Las diez mutaciones lo hacen caer:

| Mutación | Familia |
|---|---|
| Las lecturas dejan de ocultar lo derivado de una fuente retirada | interrupción |
| `restore` ignora el registro de retiradas y el manifiesto | copia antigua |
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
- Las familias las ha escrito quien construyó el banco, después de leer `src/`: no es un examen ciego.
