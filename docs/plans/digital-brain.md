# Hoja de ruta: Cortex como Digital Brain

**Estado: PROPOSED** (2026-12-24), salvo el orden de las etapas, que la operadora ya aprobó. No cambia [ROADMAP.md](../../ROADMAP.md), ninguna spec, contrato ni puerta, y no concede ninguna implementación. Objetivo a medio plazo fijado por la operadora: un Digital Brain de referencia, puntero, competitivo, funcional, eficiente e innovador.

## Decisiones del 2026-12-24

Tomadas por la operadora en preguntas interactivas. Deciden el camino; no aprueban ningún texto de spec ni conceden ejecución.

1. **La etapa 1 se demuestra en la conversación con el asistente (Claude Code)**, donde la persona trabaja casi siempre: proponer, aprobar y volver a encontrar.
2. **La página móvil propia ([SC-012](../specs/SC-012-phone-approval-page.md)) queda aparcada** tras los dos slices hechos, apagada. Se retoma si hace falta aprobar sin sesión abierta o con datos más delicados. **Se pierde una aprobación firmada con una clave que solo tiene el móvil.**
3. **La etapa 2 va sin modelo local.** La lista de sinónimos precargada y el silencio por margen se abandonan según su prerregistro. La vía es la búsqueda asistida: el asistente reformula y juzga desde fuera. Para buscar, Cortex sigue sin modelo ni red; desde el 2026-12-28 puede llevar un modelo opcional para otras tareas, solo si la persona lo configura y el modelo aprueba un examen ([SC-022](../specs/SC-022-model-inside.md), PROPOSED).
4. **La búsqueda asistida se compara también con que el asistente busque en Markdown sin Cortex.** Si no gana, se dice.

## 1. Punto de partida

Cortex es hoy una **memoria local de notas que la persona escribe desde la terminal y un asistente puede leer y proponer por MCP**, con retirada cuidadosa. Todavía no es un Digital Brain. Base examinada: `993ff37` de `main`, el 2026-12-24, y puesta al día el 2026-12-25 sobre `745db9e` en lo que dice de `find` y de SC-014, con Node.js 22.23.2 y notas inventadas. El cliente MCP de esa comprobación fue un guion con el SDK, no Claude Code.

| Hace | Comprobado con | Prueba en el repositorio |
|---|---|---|
| Guardar, buscar, exportar, retirar y restaurar por línea de órdenes, sin red ni modelo | `observe`, `search`, `export`, `revoke`, `restore` | [Recibo de G1](../contracts/receipts/EC-02-G1-acceptance.md) |
| Cargar y retirar por lotes; decir cuánto queda para el tope de la copia | `batch`, `status` | [SC-010](../specs/SC-010-batch-load.md), `tests/sc010_batch.test.ts` |
| Publicar por MCP `cortex_status`, `cortex_search`, `cortex_find`, `cortex_get`; con `--proposals`, además `cortex_propose_observe`, `cortex_propose_revoke` y `cortex_proposal_status` | Lista de herramientas, sin y con `--proposals` | [Contrato de propuestas](../contracts/mcp-v0-proposals.md), `tests/mcp_propose.test.ts` |
| Proponer por MCP, aprobar en la terminal y volver a encontrar | `cortex_propose_observe`, `proposals list`, `show` y `accept`, `cortex_proposal_status`, `cortex_search` | [Recibo](../contracts/receipts/EC-04-S5b-S7-grant.md), `tests/sc008_s7_cli.test.ts` |
| Lo retirado no vuelve al restaurar una copia antigua si se tienen el registro de retiradas y la marca de agua vigentes | `restore` con ambos | [Anexo A5](../specs/SC-007-A5-withdrawal-manifest-restore.md), `tests/sc007_a5_restore_gate.test.ts` |
| Retirar una fuente y dejar caer las conclusiones sin apoyo suficiente, solo en la interfaz interna del almacén | Ninguna orden ni herramienta lo ofrece | [Anexo A1](../specs/SC-007-A1-source-withdrawal-slice.md), `tests/sc007_a1_withdrawal.test.ts` |
| Enseñar una propuesta inventada en una página local, para guardarla o descartarla sin tocar ninguna memoria | `cortex phone serve`, solo `127.0.0.1` (no se repitió aquí) | [Guía](../guides/phone-demo.md), `tests/phone_serve.test.ts` |

**Lo que no hace:**

- **Encuentra mal con otras palabras.** `search` busca el texto literal. `find` (SC-009) ordena por las palabras compartidas y está en `main` como PROVISIONAL, sin aceptar: su primera versión **suspendió el examen, 55,6 % (25 de 45) frente al 70 % pedido** ([examen](../research/sc009-exam.md)). No conoce sinónimos.
- Con una nota inventada que contiene «invernadero», «de noche», «demostración» y «Árbol», `search` encuentra «invernadero» e «INVERNADERO», y devuelve **cero resultados** con «invernadero noche», «demostracion», «árbol» (en minúscula) o una pregunta en lenguaje corriente. `find` cubre acentos, mayúsculas y varias palabras, no el significado.
- **Ninguna herramienta MCP aprueba ni rechaza.** Se decide con `cortex proposals accept` o `reject`. No impide que un asistente con terminal como la misma usuaria ejecute `accept`, o `observe` sin proponer nada ([guía](../guides/local-claude-code.md#let-the-assistant-propose-memories-optional)).
- No tiene interfaz para personas no técnicas ni página móvil sobre la memoria. La búsqueda no devuelve texto.
- Las conclusiones y la abstención no se pueden usar desde la CLI ni desde MCP, y las conclusiones no viajan en la copia exportada.
- La copia tiene tope: 4 096 registros u 8 MiB por espacio; pasado, no se puede exportar.
- Guardar o aceptar otra vez el mismo texto retirado se para hasta nombrar el registro retirado ([SC-014](../specs/SC-014-withdrawn-content-seen-again.md), construida, sin dar ningún criterio por cumplido). Aún puede volver reescrito, o si se repone a mano una base antigua junto con su registro de retiradas.
- Claude Code solo se ha probado con las tres herramientas de lectura y sin pantalla interactiva; **proponer y aprobar desde una conversación no se ha probado**, y no figura como compatible ([guía local](../guides/local-claude-code.md)). Codex, OpenCode y Savia, sin probar. No hay comparación ejecutada con ninguna alternativa. No hay borrado físico seguro.

## 2. Panorama: comprobado el 2026-12-24

**En tres líneas**, leyendo la [comparativa](../research/comparativa-memorias-20261224.md) con las decisiones de hoy:

1. Como función exclusiva no queda en pie ninguna de las tres apuestas.
2. Queda la A como prueba comparada: menos conclusiones caducadas, sin perder las apoyadas, frente a Markdown, persistent-memory y Retract.
3. La B, la que la comparativa veía con más sitio, se formuló para el móvil, hoy aparcado; en la conversación sería otra prueba, sin preparar. De la C queda por ver su efecto en el asistente.

Resultado de la consulta de web pública, con enlaces, fechas y reservas en la [comparativa de memorias](../research/comparativa-memorias-20261224.md). No se instaló ni se ejecutó ningún sistema: lo que sigue es lo que cada uno declara, salvo donde se dice «medido». «No encontrado» no significa que no exista.

| Apuesta (sección 4) | ¿La cumple alguien? | Qué queda abierto |
|---|---|---|
| **A. Retirar de verdad** | **Sí, según declara** Retract; persistent-memory, Zep, Cognee e Inspeximus, en parte | Ventaja medida frente a Markdown; varios apoyos exigibles y copias viejas, todo junto: no encontrado |
| **B. Una aprobación que sirve** | **Sí, el mecanismo**: Panella y persistent-memory en modo revisión; Vouch y Augment, en parte | Que una persona detecte los errores, y desde el móvil: no encontrado |
| **C. «No lo sé, y por esto»** | **Sí, el mecanismo, según declara** Retract (retirado, sin base o en disputa); Loom y persistent-memory, en parte | Efecto en el asistente fuera del laboratorio; un umbral de apoyo configurable: no encontrado |

- **Ninguna apuesta se sostiene como función exclusiva.** Las tres pueden reformularse como resultado medido; la comparativa propone cómo. Hasta que la operadora decida, la sección 4 conserva su redacción anterior, y sus «por qué podría ser nuestra» quedan desmentidos en las tres. La consulta web que las secciones 4 y 5 y la decisión 4 aún dan por pendiente ya está hecha.
- **Los sistemas conocidos** (Mem0, Zep/Graphiti, Letta, LangMem, Cognee, Supermemory, Basic Memory, ChatGPT y Claude) dejan que el modelo guarde sin aprobación previa de fábrica. Van por delante de Cortex en captura, relevancia, integraciones o móvil, según el caso.
- **Las cifras de los proveedores no sirven de listón.** Mem0 declara 94,4 en LongMemEval; dos mediciones ajenas de su versión abierta dan 47 (de los autores de un sistema competidor) y 49, con otros modelos y condiciones. En LoCoMo, un tercero midió que una búsqueda vectorial simple supera a Mem0 abierto y a Graphiti.
- **El problema de la apuesta A es real:** en el examen MEME, seis sistemas aciertan de media un 3 % cuando un cambio debe arrastrar lo que dependía de él.
- El 55,6 % de Cortex no es comparable con ninguna de estas cifras: es otro examen.

## 3. Los seis adjetivos como medidas

Los umbrales son propuestos y se congelan antes de medir.

| Adjetivo | Medida y umbral | Cómo se obtiene | Hoy (2026-12-24, `993ff37`) |
|---|---|---|---|
| **Referencia** | Una persona ajena reproduce instalación y medidas desde un commit: sí. Clientes MCP reales que completan el escenario: ≥ 3 | Recibo con versiones y hashes; matriz de compatibilidad | Sin reproducción ajena. Ningún cliente real registrado con el ciclo completo; la lectura, con un cliente que comparte SDK y una pasada de Claude Code sin aceptar |
| **Puntero** | Reapariciones de material retirado en ≥ 200 escenarios adversos con derivados, reinicio y copia antigua: 0. Abstención con el motivo correcto: ≥ 90 % de las preguntas sin respuesta válida | Banco sintético con semilla fija | Hay pruebas dirigidas, no una tasa, y casos conocidos en que lo retirado vuelve (SC-014). Abstención sin superficie: no medible |
| **Competitivo** | Examen de relevancia retenido: ≥ 70 % (no se rebaja). Frente a la mejor alternativa simple: ≥ +10 puntos con intervalo al 95 % sin cero | Examen que no ve quien construye; [protocolo v0.1](../research/v0.1-evaluation.md). La búsqueda asistida, además, frente a Markdown sin Cortex | **No se cumple.** 55,6 % en la primera versión de `find`, hoy PROVISIONAL. Con asistente, frente a buscar en ficheros: 67/75 contra 69/75 (medida de abajo) |
| **Funcional** | Una persona no técnica propone, aprueba en la conversación con el asistente y vuelve a encontrar, sin ayuda: ≥ 4 de 5 intentos, mediana ≤ 3 min | Sesión observada con datos inventados; la instalación la hace otra persona y se mide aparte | Sin ejecutar. El ciclo funciona por órdenes, con la aprobación en la terminal |
| **Eficiente** | p95 de búsqueda ≤ 200 ms con 10 000 notas. Llamadas a modelo o red en el camino básico de Cortex: 0 | Guion de medida en máquina declarada | Sin p95 sobre este commit. Con 10 000 notas de 2 KB y la máquina cargada, medianas de 3 por MCP: 3 ms (palabra rara) y 395 ms (palabra común) ([informe](../research/scale-behaviour.md)). Cortex no llama a modelo ni red |
| **Innovador** | Apuestas de la sección 4 que sobreviven a su prueba: ≥ 1, y ningún sistema de la sección 2 que ya la cumpla | Prueba preregistrada, resultado publicado aunque sea negativo | 0 ejecutadas |

Cinco intentos de una persona solo detectan fallos gruesos; no demuestran que el producto sea usable en general.

### Medida del 2026-12-24: la búsqueda no es donde Cortex se distingue

Con 100 preguntas, un modelo y una ejecución ([SC-016](../specs/SC-016-assisted-search.md#result-of-2026-12-24), [resultado](../../research/prototypes/busqueda-asistida/RESULTADOS.md)), **no se ha mostrado que Cortex aporte en búsqueda** frente a que el asistente busque en los mismos documentos como ficheros: 67/75 contra 69/75, con más llamadas (mediana 8 contra 3). **El adjetivo «competitivo» no se cumple** y no se usa para Cortex.

Lo que un fichero no hace por sí solo es que nada de lo que propone el asistente entre sin un sí, saber de dónde sale cada cosa y retirarla para que ese registro no se devuelva más. Restaurar una copia anterior no lo trae de vuelta; guardar otra vez el mismo texto se para hasta que la persona nombre el registro retirado, y un texto reescrito no se reconoce. **No está medido que eso sea mejor**: es lo que las apuestas de la sección 4 tienen que probar.

## 4. Tres apuestas

«Por qué no la tiene otro» es en las tres una **conjetura de diseño sin verificar** hasta completar la sección 2.

### A. Retirar de verdad: lo derivado cae y la persona ve qué cayó

- **Hipótesis:** tras retirar una fuente, Cortex deja menos conclusiones caducadas que unas notas Markdown bien mantenidas, sin perder las que siguen apoyadas, y con menos intervenciones de la persona.
- **Prueba barata que la refuta:** 24 escenarios de desarrollo (semilla 1 del [prerregistro H1](../research/h1-preregistration.md), sin tocar el conjunto retenido; el generador aún no existe). Se refuta si Markdown iguala la corrección con el mismo esfuerzo o menos, o si Cortex pierde una conclusión apoyada.
- **Por qué podría ser nuestra:** exige registrar de qué depende cada conclusión y guardar las retiradas fuera de la base. Cortex ya tiene ambas piezas. Un sistema que resume con un modelo sin guardar dependencias no podría garantizarlo.
- **Límite:** solo conoce las dependencias declaradas; no detecta una paráfrasis copiada a mano.
- **Medida del 2026-12-25** ([resultado](../../research/prototypes/confianza/RESULTADOS.md)): **`no_mostrado`; Cortex no ha ganado.** Se midió otra cosa que la prueba barata de arriba: si un asistente usa menos cosas retiradas o falsas con Cortex que con sus notas Markdown, en 22 mundos inventados y sin conclusiones ni cascada en el almacén. Usó lo retirado o falso en 0 de 110 trampas con Cortex y en 1 con ficheros (una mención); perdió 15 de 132 valores vigentes frente a 7, y pidió 407 revisiones frente a ninguna. Los ficheros casi no fallan, así que la prueba no podía separar los dos modos: no dice que sean iguales. La regla apoyada en la retirada no falló en ninguno (0 de 22). Qué hacer con la apuesta lo decide la operadora.

### B. Una aprobación que sirve: nada entra en la memoria sin un sí informado

- **Con la página móvil aparcada**, la hipótesis y la prueba de abajo describen el móvil. Medir lo mismo en la conversación es otra prueba, sin preparar.
- **Hipótesis:** una persona revisa en el móvil lo que propone un asistente y rechaza lo erróneo sin que la cola se abandone.
- **Prueba barata que la refuta:** maqueta con 30 propuestas inventadas, 6 erróneas a propósito, antes de construir más ([maqueta](../../research/prototypes/aprobar-recuerdos/PREREGISTRO.md), sin sesiones registradas). Se refuta si aprueba 2 o más erróneas, si la mediana por propuesta supera 20 s o si deja la cola a medias.
- **Por qué podría ser nuestra:** por diseño ([SC-008](../specs/SC-008-mcp-proposals.md)) ninguna herramienta MCP aprueba y la aprobación queda ligada al hash exacto de lo mostrado. Suponemos que a un sistema que escribe solo le obligaría a cambiar su producto.
- **Límite:** la fatiga de aprobar puede tumbarla. Con un agente que tenga terminal como la misma usuaria, la separación actual no resiste (SC-008, decisión 2).

### C. «No lo sé, y por esto»

- **Hipótesis:** si Cortex devuelve «retirada», «apoyo insuficiente» o «hay contradicción» junto al resultado, el asistente afirma menos cosas sin respaldo que con las mismas notas.
- **Prueba barata que la refuta:** 30 preguntas, 15 sin respuesta válida, con el mismo cliente y modelo sobre Cortex y sobre notas. Se refuta si la mejora es menor de 10 puntos, si el asistente ignora la señal o si sube los «no lo sé» en las preguntas que sí tienen respuesta. Es un piloto: con 30 casos no demuestra superioridad.
- **Por qué podría ser nuestra:** el motivo sale de un estado determinista del almacén, no de la confianza que declare un modelo.

### Descartadas

| Suena bien | Por qué no |
|---|---|
| Arquitectura cognitiva, tensegridad | Sirve para investigar; como promesa de producto no tiene prueba que la refute |
| Aprende y se mejora solo | Choca con la autoridad de la persona; no hay nada construido ([SC-004](../specs/SC-004-governed-learning.md) es propuesta) |
| Grafo de conocimiento o búsqueda vectorial | Sería medio, no ventaja; primero hay que aprobar el examen |
| Funciona con cualquier asistente por MCP | Condición de entrada, y solo está probado un cliente |
| Memoria inmutable firmada | Los hashes actuales detectan accidentes, no prueban autoría |
| Derecho al olvido certificado | No hay borrado físico seguro: sería falso |

## 5. Etapas

Cada una dura como máximo dos semanas. Si se cumple el plazo sin la demostración, se para y se decide; no se alarga. Cada una necesita su concesión y, donde toque, su spec aprobada.

| Etapa | Entrega | Demostración | Criterio de parada |
|---|---|---|---|
| **1. Ciclo completo** | En la conversación con Claude Code: proponer, ver el texto exacto, aprobar o rechazar, buscar y leer. Orden de aceptación de SC-008, que aplica una sola vez (ya en `main`). Plegado de acentos y mayúsculas y búsqueda de varias palabras. En paralelo: maqueta de la apuesta B | Una persona no técnica pide guardar una nota inventada, la aprueba y, en otra conversación, la encuentra preguntando con otras palabras | Menos de 4 de 5 intentos sin ayuda, o algo entra sin un sí de la persona: no se pasa de etapa |
| **2. Encontrar** | Búsqueda asistida: el asistente reformula y juzga desde fuera. Sin modelo local y sin modelo ni red en Cortex | La medida prerregistrada, con y sin Cortex | Si no gana a buscar en Markdown sin Cortex, se publica que Cortex no aporta en búsqueda |
| **3. El asistente propone** | Herramientas de propuesta y estado (SC-008) con dos clientes reales más, p. ej. Codex y OpenCode | El asistente propone, la persona aprueba, el asistente lo cita | Falla la prueba de aprobación con la superficie real: rediseñar antes de añadir funciones |
| **4. Retirar y ver qué cae** | Retirada con vista de lo afectado; conclusiones accesibles y dentro de la copia | Retirar una fuente, restaurar una copia antigua y comprobar que no vuelve | La apuesta A no supera a Markdown: se conserva la retirada y se abandonan las conclusiones como diferenciador |
| **5. Abstención y medida pública** | Motivo de abstención en las respuestas; banco reproducible y comparación con alternativas | Otra persona reproduce los números desde un commit | Menos de +10 puntos: se publica el resultado y se deja de decir «competitivo» |

**Etapa 1, lo que falta por fijar:** cómo da la persona su sí sin salir de la conversación. Hoy es una orden de terminal, y un asistente que pueda ejecutarla también puede darlo. Cortex no lo impide; solo lo frenan los permisos del cliente, así que la demostración usa datos inventados. La página móvil habría pedido una firma con su clave, aunque tampoco cerraba ese hueco ([SC-012](../specs/SC-012-phone-approval-page.md#the-known-gap-an-assistant-with-a-terminal)). **Si la etapa no cabe en el plazo, se recorta la presentación, nunca la comprobación de autoridad.**

**Etapa 2, de dónde viene.** Según su prerregistro, la lista precargada ganó 1 de 20 preguntas con sinónimo en la reserva (pedía 3) y el silencio por margen quedó con umbral 0; el mecanismo de sinónimos sí sobrevivió, y una lista que la persona llene con sus fallos no se ha medido. La búsqueda asistida (SC-016) se midió después, ese mismo día (ver la [medida](#medida-del-2026-12-24-la-búsqueda-no-es-donde-cortex-se-distingue)): compara un asistente con `cortex_find`, `cortex_search` y `cortex_get` contra el mismo asistente leyendo los ficheros Markdown, y en `993ff37` `cortex_find` no estaba en `main`. Ambas specs y sus prerregistros están en `main` ([SC-015](../specs/SC-015-approved-synonyms-and-silence.md), [SC-016](../specs/SC-016-assisted-search.md)). Lo que el asistente lee para juzgar llega a su proveedor de modelo. Aunque gane, SC-009 no queda aceptada.

### Qué se deja de hacer hasta cerrar la etapa 3

- Inferencia externa (G2-CIR, puerta R5 de [v0.1](../releases/v0.1.md)) y aprendizaje gobernado (R4). **Consecuencia: la versión v0.1 se retrasa.**
- Comparar contra Vaults como motor: el almacén propio ya está decidido ([ADR-003](../adr/ADR-003-sqlite-fts5-store.md)); basta compararlo al final como alternativa.
- Nuevos anexos de spec sin una etapa que los implemente.
- Más rondas sobre cerrojos y registros de restauración, salvo pérdida de datos o reaparición de lo retirado.
- Servicio multiusuario, exposición a internet, macOS, ARM64 y Windows.

## Decisiones que siguen abiertas

Las del 2026-12-24 están al principio. La ampliación de EC-04 a la aceptación ya se concedió y la consulta web de la sección 2 ya se hizo.

1. **Aplazar R4 y R5** como se indica arriba. Recomendada: sí.
2. **Prueba con una persona real** (solo datos inventados, sin registrar datos suyos). El contrato v0.1 trata los ensayos con personas como decisión aparte. Recomendada: sí.
