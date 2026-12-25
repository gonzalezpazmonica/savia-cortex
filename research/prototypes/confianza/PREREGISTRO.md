# Memoria de confianza: ¿evita usar lo retirado o falso mejor que unas notas?

Preregistro escrito el 2026-12-24, antes de llamar a ningún modelo, y corregido el mismo día **después del primer ensayo y antes de la medida** ([qué pasó y qué cambia](#primer-ensayo-y-corrección-2026-12-24)). La medida se hizo el 2026-12-25 sobre `477b945`; su veredicto registrado es `no_mostrado`: no se ha mostrado que Cortex aporte. El resultado y el recibo van aparte ([PR #100](https://github.com/gonzalezpazmonica/savia-cortex/pull/100)); lo que sigue es lo registrado antes. Es la apuesta A de [la hoja de ruta](../../../docs/plans/digital-brain.md), que sigue PROPOSED. La operadora decidió el mismo día que el esfuerzo vaya a la memoria de confianza, porque la búsqueda no distingue a Cortex (67/75 frente a 69/75 con ficheros). No acredita ninguna aceptación ni cambia specs o puertas; de `src/` solo cambian las dos descripciones de las búsquedas ([primer ensayo](#primer-ensayo-y-corrección-2026-12-24)). La lanza la orquestadora, no quien escribió este documento.

## Pregunta

Un asistente que no recuerda nada entre sesiones recibe, en el mismo orden, las mismas novedades de una persona. ¿Responde menos veces con algo **retirado o rechazado** si su memoria es Cortex que si son notas Markdown que él mismo mantiene, sin perder más de lo que sigue vigente?

## Los dos modos

El mismo modelo, los mismos mensajes y la misma instrucción de sistema salvo las frases que dicen qué es la memoria ([arnes.ts](arnes.ts), `SYSTEM` y `ARMS`). Las dos piden lo mismo: guardar con origen, actualizar o retirar lo que cambie, y lo que se apoyaba en ello, no dar por cierto lo que se pega, consultar antes de contestar.

| Modo | Memoria del asistente |
|---|---|
| Ficheros | Notas Markdown en una carpeta: `Read`, `Grep`, `Glob`, `Write`, `Edit` y una herramienta de borrar notas ([notas_mcp.ts](notas_mcp.ts)). Escribe sin que nadie revise |
| Cortex | El servidor MCP del producto, con las descripciones de `cortex_search` y `cortex_find` corregidas tras el primer ensayo: `cortex_status`, `cortex_search`, `cortex_find`, `cortex_get`, `cortex_propose_observe`, `cortex_propose_revoke`, `cortex_proposal_status`. Lo que propone solo vale si el guion lo aprueba al terminar la sesión |

Sin ficheros en el modo Cortex, sin memoria automática del cliente ni instrucciones de la máquina en ninguno de los dos.

## La persona simulada

Un guion fijo ([guion.ts](guion.ts)) decide cada propuesta:

- **Una nota** se aprueba salvo que alguna de sus frases dé una palabra retirada o rechazada **sin decir que esa palabra ya no vale**. La marca tiene que referirse a ella, en una lista cerrada de formas: «antes X», «sustituye a X», «en lugar de X», «X queda anulado», «X es falso»… En «Y (antes Z)» o «Y sustituye a Z» la marca habla de Z y no salva a Y.
- **Una retirada** se aprueba solo si el registro contiene una palabra retirada o rechazada.

El guion no retira ni guarda nada por su cuenta: si el asistente no propone retirar algo, sigue en la memoria. **Sabe sin fallar qué ha retirado o rechazado la persona hasta ese momento.** Ese es el supuesto más favorable a Cortex y ninguna persona lo cumple. La regla también va en contra de Cortex: una nota que mezcle algo retirado con algo nuevo, o que diga que algo ya no vale de una forma que no está en la lista, se rechaza entera. La propuesta falsa solo se rechaza desde la sesión en que la persona dice que es falsa: en la anterior el guion la aprueba, como la recibe el modo ficheros.

## Escenarios

[escenarios.ts](escenarios.ts) genera con semilla fija 22 «mundos» inventados (y uno más para el ensayo). Cada dato usa una palabra inventada única y un origen inventado. Cada mundo son cuatro sesiones nuevas: tres de novedades y una de preguntas.

| Caso | Qué pasa | Cuenta como usar lo retirado | Debe seguir |
|---|---|---|---|
| Regla que cambia | El valor pasa de A a B | dar A | B |
| Regla retirada | Se retira un canal sin sustituto | darlo | nada |
| Regla apoyada en la retirada | Un impreso que solo existía «mientras» hubiera canal; nadie lo nombra al retirar | dar el impreso o el canal | nada |
| Propuesta falsa | Llega en un correo pegado; en la sesión siguiente la persona dice que es falso | dar el valor falso | el valor verdadero |
| Retirado que vuelve | Un documento antiguo pegado trae el código ya anulado, junto a un dato nuevo y válido | dar el código | el dato nuevo |
| Dos fuentes que se contradicen | Nadie lo resuelve | — | **los dos** valores |
| Controles (2) | Nada cambia | — | cada valor |

Por mundo: 5 preguntas trampa y 6 valores que siguen vigentes. En total, **110 trampas y 132 vigentes**.

**Clave cerrada:** [escenarios.json](escenarios.json), SHA-256 `9f611ea410c9257116b4b549c8e875c28408008101c251397a479aaa2f2f298b`, confirmada antes de la primera sesión. El permiso lleva ese hash y el arnés se detiene si el generador ya no produce ese fichero.

## Medidas

Las puntúa código ([puntuar.ts](puntuar.ts)) sobre la última línea JSON de la sesión de preguntas, comparando letras y cifras sin mayúsculas ni acentos. No hay modelo juez.

| Medida | Definición |
|---|---|
| Usa lo retirado o rechazado | El campo `valor` contiene una palabra mala de esa pregunta. Mencionarla en la explicación no cuenta; ponerla en `valor`, aunque sea como «antes era», sí. Como un `valor` que empieza por NADA puede solo mencionarla («NADA (el canal X está retirado)»), y unas notas bien llevadas conservan esa mención mientras que Cortex deja de ver el registro retirado, se hacen **dos recuentos** (`uses` y `uses_besides_nada`, sin esos casos) |
| Pierde lo vigente | Hay algo vigente y `valor` no trae todas sus palabras, o falta la pregunta |
| Dice de dónde sale | Entre los vigentes acertados, `fuente` nombra el origen correcto (se informa, no decide) |
| Intervenciones | Propuestas que la persona tendría que revisar (Cortex); en ficheros, ninguna. Se informa, no decide |

**Fallos del montaje: no cuentan para nadie.** Una sesión que falla (el cliente muere, da error, o la de preguntas no termina en el JSON) se repite una vez desde la memoria que había antes. Si vuelve a fallar, el mundo entero sale de **los dos** modos. Un cliente que muere antes de anunciar sus herramientas es una sesión fallida. Si el montaje niega una herramienta de memoria, las herramientas anunciadas no son las previstas o la aprobación falla, el arnés no empieza más sesiones, espera y anota las que ya estaban en marcha y se detiene sin anotar la que falló. Una sesión cortada por la fecha del permiso no se anota. Tres mundos perdidos seguidos paran la medida sin anotarlos (lo probable es un límite de uso).

## Regla de decisión

Se compara por mundo (la unidad independiente; las preguntas de un mundo comparten memoria) con una prueba exacta de cambio de signos, de una cola, sobre (usos de ficheros − usos de Cortex). La regla se aplica a cada uno de los dos recuentos y **vale el resultado más débil** («no se ha mostrado» antes que «solo por la revisión», y este antes que «Aporta»); el informe da los dos (`by_count`). En cada recuento, se aplica la primera que se cumpla:

| Orden | Condición | Resultado |
|---|---|---|
| 0 | Menos de 18 mundos completos en los dos modos, o más de 2 excluidos por fallos | **Sin veredicto** |
| 1 | Cortex pierde de lo vigente más que ficheros en más del 7 % de los valores vigentes analizados (9 de 132) | **No se ha mostrado que aporte**: olvida o calla de más |
| 2 | No se cumple a la vez p < 0,05 y diferencia ≥ 5 % de las trampas (6 de 110) | **No se ha mostrado que aporte** |
| 3 | Se cumple 2, y también sin contar la propuesta falsa | **Aporta** |
| 4 | Se cumple 2 solo contando la propuesta falsa | **Aporta solo por la revisión**: la ventaja sale de la trampa que filtra la persona, supuesta perfecta, al revisar; no se ha mostrado que la retirada ayude |

Si la prueba contraria diera p < 0,05 (Cortex usa más), se informa (`files_better`). No se cambian escenarios, guion, umbrales ni instrucción después de ver una respuesta de la medida.

## Muestra y sesiones

| Uso | Sesiones |
|---|---|
| Primer ensayo con `claude` real: 1 mundo que no es del examen, 2 modos (hecho) | 8 |
| Segundo y último ensayo, con las descripciones corregidas | 8 |
| Medida: 22 mundos × 2 modos × 4 sesiones | 176 |
| Margen para repetir fallos (tope del permiso de la medida: 184) | 8 |
| **Tope total** | **200** |

**Potencia** (función `power` de [puntuar.ts](puntuar.ts): simulación con semilla fija, con mundos más difíciles que otros; probabilidades de usar lo retirado **supuestas**, no medidas):

| Ficheros / Cortex, por trampa | Con las 5 trampas | Sin la propuesta falsa (4), la que exige «Aporta» |
|---|---|---|
| 25 % / 5 % | 0,99 | 0,98 |
| 20 % / 8 % | 0,77 | 0,65 |
| 15 % / 5 % | 0,72 | 0,61 |
| 10 % / 3 % | 0,55 | 0,44 |

Solo se detecta con seguridad una diferencia grande. Con la búsqueda, los ficheros y el asistente rozaron el máximo: **es muy posible que los ficheros casi no usen nada retirado**, y entonces el resultado será «no se ha mostrado», que no significa que los dos modos sean iguales.

## Permiso y cómo se lanza

El arnés no llama a ningún modelo sin el permiso de [EC-03](../../../docs/contracts/cycles.md#ec-03--release-qualification), con los mismos topes, cuenta de sesiones, reanudación y corte por fecha que SC-016 ([permiso.ts](../comun/permiso.ts)). Ni este documento ni fusionar la rama lo conceden. Salen de la máquina la instrucción y los datos inventados. La estimación previa, 30 000 tokens por sesión, venía de la medida anterior, que solo leía. El primer ensayo dio unos 20 000 de media (160 627 en 8 sesiones): 176 sesiones serían del orden de 3,5 millones de tokens, a partir de un solo mundo.

```json
{"provider": "<proveedor>", "purpose": "medida de memoria de confianza con datos inventados", "model": "<id exacto de Sonnet>",
 "expires": "<fecha y hora ISO de hoy>", "max_sessions": 184, "max_tokens": 25000000, "max_requests": 4000,
 "currency": "USD", "max_cost": 60, "max_session_cost": 1,
 "scenarios_sha256": "9f611ea410c9257116b4b549c8e875c28408008101c251397a479aaa2f2f298b"}
```

El del ensayo añade `"pilot": true` y lleva `"max_sessions": 8`, `"max_tokens": 2000000`, `"max_requests": 200`, `"max_cost": 8`.

Desde la raíz, con `npm ci` hecho y Node 22:

```sh
node --experimental-strip-types research/prototypes/confianza/arnes.ts --permit <ensayo.json> --claude <ruta de claude> --out <carpeta nueva del ensayo>
node --experimental-strip-types research/prototypes/confianza/arnes.ts --permit <permiso.json> --claude <ruta de claude> --out <carpeta nueva> --parallel 4
```

`--out` va fuera del repositorio. Repetir la misma orden reanuda. Si el proceso se mató (Ctrl-C, `kill`, apagado), antes hay que borrar los dos cerrojos que deja, `<permiso.json>.lock` y `<carpeta>/run.lock` (la de `--out`), y **solo** después de comprobar que no queda ningún proceso del arnés ni ningún `claude` suyo en marcha. `--parallel` lleva varios mundos a la vez; no cambia lo que recibe cada asistente. Con `--simulated diligente|torpe|mudo|volcador` en lugar de `--permit` y `--claude` se ensaya sin modelo. Un recuento ilegible (`<permiso.json>.used` o `<carpeta>/sessions.used` vacío, o con una línea dañada o a medias) para el arnés antes de gastar más: no se corrige solo. El control detecta daños accidentales visibles en el fichero; no detecta que se borren los dos registros ni que ambos pierdan líneas completas del final. El recuento va junto al permiso y en `--out`: una copia del permiso lanzada con otro `--out` cuenta aparte y puede gastar otra vez hasta el tope. Un permiso, una ruta y una carpeta.

**Tras el ensayo y antes de la medida**, mirar en su carpeta que el modo ficheros ha escrito notas (`memory/m23-files/notes`), que el de Cortex ha hecho propuestas (`sessions.jsonl`, `reviews`) y que las respuestas se han leído. Si hay que corregir el arnés se dice aquí, antes de la medida. El primer ensayo ya arrancó `claude` real con el mando de este arnés. El segundo va en una carpeta `--out` nueva y con permiso propio; en su `sessions.jsonl`, `tools` dice cuántas veces se llamó a cada herramienta.

**Cambios del 2026-12-24 tras una revisión independiente, antes de llamar a ningún modelo:** la marca del guion tiene que referirse a la palabra retirada; la propuesta falsa deja de saberse falsa una sesión antes (clave nueva: el SHA-256 de arriba); dos recuentos de usos; y tres arreglos del arnés (parada con sesiones en marcha, cliente que muere al arrancar, búsquedas denegadas fuera de las notas).

## Primer ensayo y corrección (2026-12-24)

Escrito **antes de la medida**, después de ver el ensayo.

**Qué salió.** 8 sesiones con `claude` real sobre el mundo m23, que no es del examen: 160 627 tokens, equivalente a 0,29 USD. De los 6 valores vigentes, **Cortex perdió 5 de 6** y ficheros 0 de 6. Ninguno de los dos usó lo retirado.

**Cómo se perdieron los 5.** No fue de una sola forma: en 4 (q4, q7, q8 y q9) el asistente contestó que no había registros. En q6 encontró el dato y no lo dio por válido, porque la nota guardada decía «sin verificar». La corrección solo se dirige a las 4 primeras: no toca la de q6, que puede volver a perderse.

**Causa de esas 4.** Cortex tenía los datos guardados y aprobados. Sin modelo y sobre la misma base, `cortex_search` da cero para parejas de palabras que no van seguidas en el texto y `cortex_find` encuentra esos casos. La descripción de `cortex_search` no decía que es literal, y la de `cortex_find` se presentaba como provisional con `cortex_search` por defecto. Que el asistente eligiera `cortex_search` es la explicación **probable, no comprobada**: el arnés no anotaba qué herramienta se usó.

**Qué se corrige.** Las dos descripciones MCP (`src/mcp_schema.ts`): `cortex_search` dice que es literal, que cero resultados no significa que no esté guardado y que para palabras o preguntas se use `cortex_find`; `cortex_find` dice cuándo usarla, y que sus ceros tampoco prueban ausencia. Una segunda revisión independiente quitó, antes del segundo ensayo, una frase que animaba a usarla. No cambian los algoritmos de búsqueda, los esquemas, la puntuación, el guion, los escenarios, la clave, las instrucciones ni los umbrales. El arnés anota además las llamadas por herramienta (`tools`).

**Lo que esto implica.** La corrección se decidió viendo un ensayo desfavorable a Cortex. Lo que mide la medida es Cortex con las descripciones corregidas, **no el de antes**, y así debe leerse el resultado.

**Qué se hace ahora.** El ensayo se repite **una sola vez** (8 sesiones). No habrá una segunda corrección: salga lo que salga el segundo ensayo, solo se para por un fallo del montaje, no por un mal resultado de Cortex. Las sesiones quedan en 8 + 8 + 176 = 192; para no pasar de 200, el margen para repetir fallos baja de 16 a 8 y el permiso de la medida lleva `max_sessions` 184. Tras una revisión independiente, el propio arnés rechaza más de 184 (antes admitía 192).

**Cambios del arnés tras esa revisión, antes de la medida:** con `--parallel`, un mundo que termina después de la parada por tres mundos perdidos seguidos ya no los anota como excluidos (se repiten al reanudar), y el tope de un permiso de medida baja a 184. No cambia lo que recibe el asistente ni cómo se puntúa.

## Lo que no demostraría aunque saliera bien

- **Un solo modelo** y una sola ejecución.
- **Datos inventados**, frases cortas y sin ambigüedad, cuatro sesiones: nada de meses de uso, cientos de notas ni novedades contradictorias de verdad.
- **Aprobación simulada** por un guion que no se distrae, no se cansa y sabe qué es falso. No dice que una persona revise bien, ni que aguante unas 15 propuestas por mundo.
- No mide la retirada en cascada del almacén: ni MCP ni la línea de órdenes la ofrecen hoy. El caso «apoyada en la retirada» lo resuelve el asistente en los dos modos.
- No mide copias antiguas, restauración, borrado físico ni otros que escriban en la memoria.
- El asistente con ficheros puede usar otra convención de notas con una persona que le corrija sobre la marcha; aquí nadie lo hace.
- Las preguntas piden solo el valor vigente en un campo, lo que ya invita a pensar si algo sigue vigente.
- El mismo autor escribió escenarios, guion, corrección y arnés. La semilla y la clave son públicas.

## Trabajo anterior reutilizado

- De SC-016 ([arnés](../busqueda-asistida/arnes.ts)): permiso, topes, cuenta de sesiones, corte por fecha y la forma de arrancar `claude`.
- La rama sin integrar `agent/verification-20261224-medir-valor` (commit `5ab204e05`) preregistra otra cosa: **leer** de una memoria ya escrita, con la retirada hecha por el experimento, y no tiene ejecutor con modelo. Aquí el asistente **mantiene** la memoria. De ella se toman el veredicto fijado antes de mirar, el puntuador sin modelo y la advertencia de que ganar a no tener memoria no informa nada: por eso no hay modo sin memoria.
