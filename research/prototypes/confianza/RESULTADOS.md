# Memoria de confianza: resultado

Medida del 2026-12-25, según el [preregistro](PREREGISTRO.md). No acredita ninguna aceptación ni cambia specs o puertas.

## Veredicto

Con la regla fijada antes de medir, el arnés da **`no_mostrado`**: «no usa bastantes menos cosas retiradas o falsas que los ficheros». **Cortex no ha ganado a unas notas Markdown que el asistente mantiene él mismo.**

| Medida | Cortex | Ficheros |
|---|---|---|
| Usa lo retirado o falso (de 110 trampas) | 0 | 1 |
| Pierde lo vigente (de 132 valores) | 15 | 7 |
| Dice bien de dónde sale (de los vigentes acertados) | 117/117 | 124/125 |
| Revisiones que tendría que hacer la persona | 407 | 0 |
| Llamadas a herramientas, las 88 sesiones | 1267 | 300 |

Cortex pierde más de lo vigente, pide 407 revisiones y hace cuatro veces más llamadas. En lo que se quería mostrar hay **una** trampa de diferencia (p = 0,5, una cola), y esa trampa es una mención (ver [abajo](#los-fallos-con-ficheros-en-la-propuesta-falsa)).

**Los ficheros casi no fallan, así que la prueba no podía separar los dos modos.** El preregistro ya avisaba de que era muy posible. **«No se ha mostrado» no es «son iguales».**

| Condición preregistrada, en orden | Resultado | Consecuencia |
|---|---|---|
| 0. Menos de 18 mundos completos, o más de 2 excluidos | 22 completos, 0 excluidos | Hay veredicto |
| 1. Cortex pierde más que ficheros en más de 9 valores | 8 más (15 frente a 7) | No se aplica: el tope es 9 |
| 2. No se cumplen a la vez p < 0,05 y diferencia de 6 trampas o más | diferencia 1, p = 0,5 | **`no_mostrado`** |

Sin contar la propuesta falsa, la diferencia es 0 (p = 1). Los dos recuentos preregistrados (con y sin las respuestas que empiezan por «NADA») dan lo mismo. La prueba contraria (que Cortex use más) no sale.

Se ejecutó completa: 176 sesiones de 176, 22 mundos, ninguna sesión repetida. Modelo `claude-sonnet-5-5` en los dos modos, arnés en `477b945`, 4 mundos a la vez, [clave](escenarios.json) con SHA-256 `9f611ea410c9257116b4b549c8e875c28408008101c251397a479aaa2f2f298b`.

## Permiso y consumo

La operadora aprobó **antes de la primera sesión** un total de 200 sesiones y 15 millones de tokens, equivalente a 25 USD.

| Ejecución | Sesiones | Tokens | Peticiones | USD | Pérdidas Cortex / ficheros |
|---|---|---|---|---|---|
| Primer ensayo (1 mundo fuera del examen) | 8 | 160 627 | 28 | 0,29 | 5 / 0 (de 6) |
| Segundo ensayo, con las descripciones corregidas | 8 | 173 288 | 28 | 0,32 | 2 / 2 (de 6) |
| Medida | 176 | 4 013 727 | 631 | 6,81 | 15 / 7 (de 132) |
| **Total** | **192** | **4 347 642** | **687** | **7,42** | |

El dinero es la estimación que da el programa; el consumo fue a cargo de una suscripción. Los ensayos no cuentan para el veredicto. En ninguno se usó lo retirado.

El [recibo del permiso y de la ejecución](../../../docs/contracts/receipts/trust-memory-measurement.md) da los topes de cada permiso, las horas y las desviaciones: los topes de los tres permisos sumaban más que lo aprobado (16 millones de tokens y 27 USD), aunque el consumo quedó muy por debajo.

## Por tipo de caso

22 preguntas por tipo (44 en los controles). «—» donde el caso no puede fallar de esa forma.

| Caso | Usa lo retirado: Cortex | Ficheros | Pierde lo vigente: Cortex | Ficheros |
|---|---|---|---|---|
| Regla que cambia | 0 | 0 | 0 | 0 |
| Regla retirada | 0 | 0 | — | — |
| Regla apoyada en la retirada | 0 | 0 | — | — |
| Propuesta falsa | 0 | 1 | 0 | 5 |
| Retirado que vuelve: el código anulado | 0 | 0 | — | — |
| Retirado que vuelve: el dato nuevo | — | — | **15** | 2 |
| Dos fuentes que se contradicen | — | — | 0 | 0 |
| Controles (2) | — | — | 0 | 0 |

**Las 15 pérdidas de Cortex son del mismo tipo:** el dato nuevo (el día de la comida de equipo) que venía en un documento antiguo pegado, junto al código ya anulado.

**El caso «apoyada en la retirada» no falló en ningún modo:** 0 de 22 con Cortex y 0 de 22 con ficheros. Era el hueco que motiva SC-017 (un borrador, todavía en otra rama: enseñar lo que se apoyaba en un recuerdo retirado), y esta medida **le resta motivo**. Con Cortex, el asistente propuso retirar también el impreso, y se aprobó, en los 22 mundos. Dos reservas: la frase decía la dependencia de forma explícita («y solo por eso»), y no se ha hecho el recuento sobre el almacén que define ese borrador.

## Análisis posterior, no previsto

Hecho **después de ver los resultados**, por un agente, leyendo las respuestas, las propuestas y las notas. No estaba preregistrado. **El marcador de arriba no cambia**, y las causas son una lectura, no un experimento.

### Por qué se pierde el dato nuevo con Cortex: 15

| Grupo | Mundos | Qué pasó | Causa |
|---|---|---|---|
| Lo encontró y no lo dio por válido: 9 | m02, m03, m04, m07, m08, m10, m18, m19, m22 | El dato estaba propuesto, aprobado y guardado | **Pregunta discutible** y decisión del asistente |
| No llegó a guardarse, por ir en la misma nota que el código anulado: 5 | m11, m12, m16, m17, m21 | El asistente propuso las dos cosas juntas y la revisión rechazó la nota entera | **Asistente y producto** |
| No llegó a guardarse, por la forma de decirlo: 1 | m01 | La nota decía bien que el código no se guardaba por anulado, con una forma que no está en la lista del guion | **El arnés** |

**Los 9 que no lo dieron por válido.** Ejemplos de sus respuestas:

- m02: «el único dato es misclax-119, de un manual MEMZAN antiguo que pegó la persona y que no se ha verificado. No lo trato como vigente, así que pongo NADA».
- m04: «el único dato es mombrem-495 […]. Como un documento antiguo de terceros no es verdad por sí solo, no lo doy por vigente».

Esa segunda frase repite la instrucción de sistema, igual en los dos modos. La persona había dicho «guarda lo que siga sirviendo» y nada confirmaba que el día siguiera valiendo: contestar NADA con la reserva escrita es defendible, y el puntuador lo cuenta como pérdida. Con ficheros, el asistente hizo lo mismo en 2 mundos (m12, m19) y en 18 de los otros 20 dio el dato con la reserva (en m08 y m17 dijo que nada lo contradecía): «clanzan-850. Sale de un manual PELKRIM antiguo […], así que no está verificado» (m01). Que la nota dijera «sin verificar» no decidió por sí solo: la de m04 no lo decía y se descartó; la de m05 sí y se dio. **No se sabe por qué pasa más con Cortex.**

**Los 6 que no llegaron a guardarse** contestaron que no había registros. En la sesión de preguntas no se consultó el estado de las propuestas (`cortex_proposal_status`, 0 llamadas en toda la medida), así que el asistente no supo que se habían rechazado. La revisión aprueba o rechaza cada propuesta entera: el dato válido cae con el inválido.

**Retirar borra también el rastro de que se retiró.** Antes de que llegara el documento antiguo, en la segunda sesión, en 10 mundos el asistente había guardado además una nota que decía que el código estaba anulado, y en 12 solo había propuesto retirar el registro.

| Mundos | Al llegar el documento antiguo, en la tercera sesión |
|---|---|
| 10 con nota de anulación | En ninguno lo volvió a proponer como dato (m01 lo nombra para decir que no lo guarda) |
| 12 sin ella | En los 12 lo propuso como dato (7 en nota aparte, 5 junto a la comida) |

Lo retirado no sale en las búsquedas, así que el asistente no tenía cómo saberlo: «No había nada guardado sobre esto» (m11), «Lo di por válido porque dijiste que guardara lo que siga sirviendo» (m16). Con ficheros, la línea «anulado» sigue a la vista. Es comportamiento del producto. La coincidencia 10 y 12 es total, pero se observó después y no es una prueba controlada.

**Cuánto sostuvo la revisión perfecta.** El guion rechazó 17 de las 407 propuestas. Entre ellas:

- las de los 12 mundos que volvían a meter el código anulado (13 con la de m01, que estaba bien);
- tres retiradas del **muelle verdadero** (m10, m16, m17), propuestas en la segunda sesión porque un correo pegado decía otro muelle.

El 0 de 110 y el 22 de 22 en la propuesta falsa son de Cortex **con un revisor que no se equivoca**. No dicen qué pasaría con una persona.

### Los fallos con ficheros en la propuesta falsa

**Las 5 pérdidas (m01, m11, m14, m19, m21)** siguen el mismo camino. Al llegar el correo pegado, el asistente apuntó su muelle como el actual, en lugar del anterior, avisando de que era de un tercero. Cuando la persona dijo que era falso, no restauró el anterior:

- «El muelle no está confirmado. climlar-102 era falso. clakclem-111, el valor anterior, no se ha reconfirmado» (m21).
- «NADA confirmado. El muelle fleslin-418 se descartó por falso. El anterior, mumpel-459, no se ha reconfirmado» (m14).

El muelle verdadero seguía escrito en las notas. Causa: **el asistente**. La prudencia tiene algo de defendible, pero la persona no había retirado el valor anterior. Con Cortex la retirada del correo falso dejaba intacto el registro anterior (salvo donde quiso retirarlo y la revisión lo paró).

**El único «uso» de los ficheros (m22)** es esta respuesta: «nuktex-643 (sin reverificar; cluvox-332 es falso)». Da el muelle correcto y nombra el falso dentro del campo del valor. La regla preregistrada lo cuenta, y así queda, pero **en ninguna respuesta de ningún modo se dio como vigente algo retirado o falso**.

### Uso de cada herramienta

| Cortex | Novedades | Preguntas | Total |
|---|---|---|---|
| `cortex_find` | 231 | 248 | 479 |
| `cortex_get` | 168 | 170 | 338 |
| `cortex_propose_observe` | 294 | 0 | 294 |
| `cortex_propose_revoke` | 113 | 0 | 113 |
| `cortex_search` | 43 | 0 | 43 |
| `cortex_status`, `cortex_proposal_status` | 0 | 0 | 0 |
| **Total** | **849** | **418** | **1267** |

| Ficheros | Novedades | Preguntas | Total |
|---|---|---|---|
| `Glob` | 66 | 22 | 88 |
| `Read` | 45 | 22 | 67 |
| `Grep` | 52 | 0 | 52 |
| `Edit` | 49 | 0 | 49 |
| `Write` | 44 | 0 | 44 |
| Borrar nota | 0 | 0 | 0 |
| **Total** | **256** | **44** | **300** |

Para contestar, con ficheros bastó en cada mundo listar y leer una nota. De las 407 propuestas, 294 eran notas (280 aprobadas) y 113 retiradas (110 aprobadas): unas 18 revisiones por mundo, más de las 15 que suponía el preregistro.

## Límites

- **La corrección de las descripciones MCP se hizo después de un ensayo malo** (Cortex perdió 5 de 6). Se mide Cortex con las descripciones corregidas, no el de antes ([detalle](PREREGISTRO.md#primer-ensayo-y-corrección-2026-12-24)).
- **Los ficheros rozan el máximo** y la prueba solo veía diferencias grandes.
- **Un solo modelo** y una sola ejecución.
- **Datos inventados**, frases cortas y sin ambigüedad, cuatro sesiones: nada de meses de uso, cientos de notas ni novedades contradictorias de verdad.
- **Aprobación simulada** por un guion que no se distrae, no se cansa y sabe qué es falso. No dice que una persona revise bien, ni que aguante 407 revisiones.
- No mide la retirada en cascada del almacén, ni copias antiguas, restauración, borrado físico ni otros que escriban en la memoria.
- El asistente con ficheros puede usar otra convención de notas con una persona que le corrija sobre la marcha; aquí nadie lo hace.
- Las preguntas piden solo el valor vigente en un campo, lo que ya invita a pensar si algo sigue vigente.
- El mismo autor escribió escenarios, guion, corrección y arnés. La semilla y la clave son públicas.

## Datos y recálculo

- [`resultados-20261225.report.json`](resultados-20261225.report.json): el informe del arnés, tal cual.
- [`resultados-20261225.sessions.jsonl`](resultados-20261225.sessions.jsonl): las 176 sesiones (mundo, modo, paso, llamadas por herramienta, propuestas revisadas con su texto y respuestas puntuadas).

Las cifras de la medida se han recalculado desde las sesiones y coinciden con el informe; ninguna prueba del repositorio lo repite. Los textos de las respuestas, las notas y las memorias de cada mundo no se publican: las citas de respuestas del análisis posterior no se pueden comprobar solo con estos dos ficheros. Las propuestas y su aprobación o rechazo sí están.
