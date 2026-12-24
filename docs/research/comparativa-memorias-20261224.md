# Comparativa: Cortex frente a otros sistemas de memoria

**Fecha de consulta de todos los enlaces: 2026-12-24.** Solo web pública. Informa la [hoja de ruta](../plans/digital-brain.md); no cambia sus umbrales ni sus etapas.

**Cómo leerla.** «Declara» = lo dice el proveedor o autor; «medido por tercero» = lo ejecutó alguien que no vende ese sistema. «No encontrado» = no aparece en las páginas enlazadas; no significa que no lo haga. No se instaló ni se ejecutó nada: ninguna función está comprobada en marcha. Los enlaces a ramas principales pueden cambiar.

## 1. Resultado

1. **Las piezas de las tres apuestas ya existen por separado o juntas.** El caso más cercano es [persistent-memory](https://github.com/Musyg/persistent-memory): local, SQLite con FTS5, retirada en cascada, copias antiguas que no resucitan lo retirado, motivo del rechazo y modo con aprobación humana. Es una versión alfa creada en octubre de 2026 y sin estrellas en GitHub.
2. **Los productos grandes no las cumplen completas**, según lo que publican.
3. **No encontramos a nadie que haya medido las hipótesis con personas**: ni si aprobar desde el móvil frena errores, ni si la cascada mejora unas notas bien llevadas. Ahí queda sitio, y es sitio de prueba, no de función.

## 2. Tabla por sistema

### Qué resuelve, cómo mide y qué hace mejor

| Sistema y licencia | Qué resuelve | Cómo mide | Mejor que Cortex |
|---|---|---|---|
| **Mem0**, [Apache-2.0](https://github.com/mem0ai/mem0/blob/main/LICENSE) | Memoria para agentes y aplicaciones | Declara [LoCoMo 92,5 y LongMemEval 94,4](https://github.com/mem0ai/mem0) en su plataforma, con mejoras que no están en el código abierto; [91,0](https://github.com/mem0ai/memory-benchmarks) en LongMemEval con el abierto | Captura automática, búsqueda por significado, integraciones |
| **Zep / Graphiti**, Graphiti [Apache-2.0](https://github.com/getzep/graphiti/blob/main/LICENSE); Zep es servicio | Grafo de hechos con fechas de validez | Declara [LoCoMo 75,14](https://blog.getzep.com/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/) tras corregir su propio cálculo; la misma página anuncia arriba un resultado posterior, 80 % | Saber qué era cierto en una fecha; origen de cada hecho |
| **Letta**, [Apache-2.0](https://github.com/letta-ai/letta/blob/main/LICENSE) | Agentes que reescriben su memoria | Declara [LoCoMo 74,0](https://www.letta.com/blog/benchmarking-ai-agent-memory) guardando solo archivos (2025-08-12) | [Uso desde el móvil](https://github.com/letta-ai/letta), historial en git |
| **Cognee**, [Apache-2.0](https://github.com/topoteretes/cognee/blob/main/LICENSE) | Documentos y charlas a grafo | Declara [BEAM 0,79 (100K) y 0,67 (10M, exploratorio)](https://github.com/topoteretes/cognee/blob/main/cognee/eval_framework/beam/REPORT.md); 20 preguntas en el primero | Muchos formatos, grafo, borrado con recibo |
| **LangMem**, [MIT](https://github.com/langchain-ai/langmem/blob/main/LICENSE) | Memoria para LangGraph | Propio: no encontrado | Integración con LangGraph |
| **Supermemory**, [MIT](https://github.com/supermemoryai/supermemory/blob/main/LICENSE) | Memoria y conectores | Declara [ser el n.º 1](https://github.com/supermemoryai/supermemory) en LongMemEval y LoCoMo | Conectores, perfiles, caducidad |
| **Basic Memory**, [AGPL-3.0](https://github.com/basicmachines-co/basic-memory/blob/main/LICENSE) | Notas Markdown para persona y asistente | [Banco reproducible](https://github.com/basicmachines-co/basic-memory/tree/main/benchmarks); cifras: no encontrado | Notas editables a mano; [móvil en la nube de pago](https://github.com/basicmachines-co/basic-memory) |
| **Obsidian**, [propietaria, uso gratuito](https://obsidian.md/license) | Notas locales en Markdown | No encontrado | Aplicación visual y [móvil](https://obsidian.md/mobile); [Sync desde 4 USD/mes](https://obsidian.md/pricing) |
| **Khoj** y **Logseq**, AGPL-3.0 ([1](https://github.com/khoj-ai/khoj/blob/master/LICENSE), [2](https://github.com/logseq/logseq/blob/master/LICENSE.md)) | Consultar documentos propios; notas enlazadas | No encontrado | [Khoj](https://github.com/khoj-ai/khoj): preguntas sobre documentos. [Logseq](https://github.com/logseq/logseq): edición visual |
| **ChatGPT** y **Claude**, servicios | Recordar a la persona entre charlas | No encontrado | Captura automática ([ChatGPT](https://help.openai.com/en/articles/8590148-memory-faq), [Claude](https://support.claude.com/en/articles/11817273-how-does-claude-s-memory-work)); Claude, también en el móvil |
| **Vouch**, [MIT](https://github.com/vouchdev/vouch/blob/HEAD/LICENSE) | Conocimiento revisado, en git | No encontrado | Consola web de revisión, citas verificadas |
| **Panella**, [Apache-2.0](https://github.com/panellatech/panella/blob/HEAD/LICENSE) | Memoria con aprobación para equipos | No encontrado | Aprobación con credencial aparte |
| **persistent-memory**, [MIT](https://github.com/Musyg/persistent-memory/blob/main/LICENSE) | Memoria que deja de servir lo retirado | [Estudios propios sintéticos](https://github.com/Musyg/persistent-memory#evidence); declara empate con una base SQLite de referencia | Siete clientes configurables, avisos a quien vio lo retirado |
| **Retract**, licencia no encontrada | Grafo que retira conclusiones sin apoyo | [16 de 16 casos propios](https://github.com/Krixna-Kant/Retract#evaluation), sintéticos | Vista previa y pantalla; prototipo de concurso |
| **Inspeximus**, [MIT](https://github.com/DanceNitra/inspeximus/blob/main/LICENSE) | Correcciones y borrado demostrables | [Banco propio](https://github.com/DanceNitra/inspeximus#the-receipts), n = 30 | Recibos firmados, auditoría de restos |

### Autoridad, borrado y silencio

Todo lo de esta tabla lo declara cada proveedor, salvo lo marcado.

| Sistema | ¿Escribe el modelo sin aprobación? | Qué pasa al borrar y con lo derivado | ¿Sabe callar? |
|---|---|---|---|
| Mem0 | Sí: [extrae y acumula](https://github.com/mem0ai/mem0) | [Borra por identificador o filtro](https://docs.mem0.ai/core-concepts/memory-operations/delete); derivados: no encontrado. Un tercero observó que el borrado nativo [deja texto en el historial](https://arxiv.org/abs/2610.31366) (versión abierta 2.2.1) | Lo mide: [0,525 en BEAM 1M](https://github.com/mem0ai/memory-benchmarks). Motivo: no encontrado |
| Zep / Graphiti | Sí: [`add_memory`](https://github.com/getzep/graphiti/blob/main/mcp_server/README.md) | [Caen los hechos sin otro episodio que los apoye](https://help.getzep.com/deleting-data-from-the-graph); los compartidos quedan. **Los resúmenes compartidos no se rehacen** y pueden conservar lo borrado | No encontrado |
| Letta | Sí: [el agente edita y consolida](https://docs.letta.com/concepts/memfs); hay [permisos por herramienta](https://docs.letta.com/configuration/permissions) | [Borra un pasaje](https://docs.letta.com/api/resources/agents/subresources/passages/methods/delete); derivados: no encontrado. Cada edición queda en git | No encontrado |
| Cognee | Sí: [`improve` guarda lecciones](https://github.com/topoteretes/cognee) | [`forget` quita grafo, vectores y respuestas en caché](https://docs.cognee.ai/core-concepts/main-operations/forget), y cuenta lo borrado. Las lecciones derivadas y las copias se borran aparte. [Un nodo compartido cae con su último documento](https://docs.cognee.ai/core-concepts/main-operations/legacy-operations/delete) (página de la API anterior) | No encontrado |
| LangMem | Sí: [decide el agente](https://github.com/langchain-ai/langmem) | [El agente puede borrar](https://langchain-ai.github.io/langmem/reference/tools/); derivados: no encontrado | No encontrado |
| Supermemory | Sí; [lo inferido se puede revisar](https://supermemory.ai/docs/memory-review), pero ya aparece en la búsqueda antes | [Olvida por identificador](https://github.com/supermemoryai/supermemory); derivados: no encontrado | No encontrado |
| Basic Memory | Sí; [depende de los permisos del cliente](https://github.com/basicmachines-co/basic-memory) | Borra la nota; derivados: no encontrado | No encontrado |
| Obsidian | IA integrada: no encontrado | [A la papelera](https://github.com/obsidianmd/obsidian-help/blob/master/en/Files%20and%20folders/Manage%20notes.md); [copias locales de 7 días](https://github.com/obsidianmd/obsidian-help/blob/master/en/Plugins/File%20recovery.md). Derivados: no encontrado | No encontrado |
| Khoj, Logseq | No encontrado | No encontrado | No encontrado |
| ChatGPT | Sí: [guarda lo que considera útil](https://help.openai.com/en/articles/8590148-memory-faq) | [Borrar el chat no borra el recuerdo](https://help.openai.com/en/articles/8590148-memory-faq), ni al revés; hay que limpiar cada origen. Registros hasta 30 días | No encontrado |
| Claude | Sí: [guarda por su cuenta](https://support.claude.com/en/articles/11817273-how-does-claude-s-memory-work); lo sensible, solo si se activa | En la memoria nueva, [borrar la charla no borra sus recuerdos](https://support.claude.com/en/articles/11817273-how-does-claude-s-memory-work); se borran uno a uno. En la antigua, que aún usa una minoría, las charlas borradas sí salen de la síntesis | No encontrado |
| Vouch | [No, con una excepción](https://github.com/vouchdev/vouch): de fábrica, lo que cita su fuente literal entra solo | [Archiva o sustituye](https://github.com/vouchdev/vouch/blob/HEAD/docs/review-gate.md); derivados: no encontrado | [Avisa de que no tiene nada](https://github.com/vouchdev/vouch); motivo: no encontrado |
| Panella | [No, en las zonas gobernadas](https://github.com/panellatech/panella): aprobación ligada a la huella del texto exacto | No encontrado | No encontrado |
| persistent-memory | Sí de fábrica; [no con `--review`](https://github.com/Musyg/persistent-memory/blob/main/docs/MCP.md#review-mode) | [Cae todo lo derivado](https://github.com/Musyg/persistent-memory/blob/main/docs/OPERATIONS.md) y se puede ver antes. [Las copias viejas quedan en cuarentena](https://github.com/Musyg/persistent-memory/blob/main/docs/RECOVERY.md). No borra físicamente | [Da el motivo al leer una ficha](https://github.com/Musyg/persistent-memory/blob/main/docs/OPERATIONS.md); en la búsqueda: no encontrado |
| Retract | Al incorporar documentos: no queda claro. [Retirar exige un sí humano](https://github.com/Krixna-Kant/Retract#how-it-works) | [Cae lo que pierde apoyo y sobrevive lo que tiene otro](https://github.com/Krixna-Kant/Retract#how-it-works), con vista previa. Copias: no encontrado | [Sí: caducado, en disputa o sin base](https://github.com/Krixna-Kant/Retract#how-it-works) |
| Inspeximus | Aprobación: no encontrado | [Cascada por origen declarado y auditoría de restos](https://github.com/DanceNitra/inspeximus/blob/main/docs/DEEP_DIVE.md); no cubre copias | No encontrado |

[Augment Memory Review](https://www.augmentcode.com/blog/how-we-built-memory-review) (2025) también muestra cada recuerdo como pendiente hasta aprobarlo, editarlo o descartarlo. En [Loom](https://github.com/ClickHouse/loom/pull/4975), la búsqueda sin resultado devuelve código y motivo.

## 3. Mediciones de terceros

| Examen | Resultado | Quién y con qué reservas |
|---|---|---|
| LoCoMo, 1540 preguntas | Conversación entera 79,9 %; búsqueda vectorial simple 60,7 %; Graphiti 52,1 %; Mem0 abierto 45,8 % | [Narva](https://github.com/Hagraeso/narva-memory-bench), prerregistrado; dice no vender memoria. No probó la plataforma de Mem0 |
| LongMemEval | Mem0 abierto 49,0 %; conversación entera 82,4 % con GPT-5-mini | [arXiv 2603.04814](https://arxiv.org/abs/2603.04814) (2026-03). En LoCoMo, 57,7 % frente a 92,9 % |
| LongMemEval_S, 500 preguntas | Letta 48,4 %; Mem0 47,2 %; conversación entera 52,2 % | [arXiv 2604.23878](https://arxiv.org/abs/2604.23878). **No es neutral**: los autores comparan su propio sistema (47,7 %) y corrigieron errores suyos |
| MEME: si cambia un dato, ¿cae lo que dependía de él? | Media de seis sistemas: 3 % en cascada y 2 % en reconocer que ya no se sabe. Mem0: 3 % y 0 %; Graphiti: 2 % y 1 % | [arXiv 2605.12477v3](https://arxiv.org/abs/2605.12477) (2026-11-27), modelo pequeño por defecto |
| BEMULA: olvidar cuando se pide en la charla | Ningún sistema supera el 1,5 % de peticiones completas; Mem0, 0 % | [arXiv 2610.18052](https://arxiv.org/abs/2610.18052) (2026-10-13). Mide peticiones habladas, no la API de borrado |

- **Mem0 declara 94,4 y otros obtienen 47 y 49** en LongMemEval; el 47 lo midieron los autores de un sistema competidor. No prueba que la cifra sea falsa: cambian producto, versión, modelo y juez. Sí impide usarla como listón. Medición independiente de Cognee en estos dos exámenes, o de Zep en LongMemEval: no encontrada.
- **Los exámenes tienen defectos.** Una [auditoría de LoCoMo](https://dev.to/penfieldlabs/we-audited-locomo-64-of-the-answer-key-is-wrong-and-the-judge-accepts-up-to-63-of-intentionally-33lg) (2026-04-04, de un proveedor de memoria) halla un 6,4 % de respuestas oficiales erróneas y un juez que acepta el 63 % de respuestas vagas falsas. Su licencia es [no comercial](https://github.com/snap-research/locomo/blob/main/LICENSE.txt).
- [LongMemEval](https://github.com/xiaowu0162/LongMemEval) incluye 30 preguntas de abstención entre 500; mide callar, no explicar por qué.
- El 56 % de Cortex sale de otro examen: **no se puede comparar** con ninguna cifra de esta página.

## 4. Conclusión por apuesta

| Apuesta | Veredicto | Qué se cae | Qué queda abierto |
|---|---|---|---|
| **A. Retirar de verdad** | **Ya la cumple alguien** (declarado, sin medir por terceros): Retract; persistent-memory, Zep, Cognee e Inspeximus, en parte. persistent-memory bloquea todo lo derivado y no describe que sobreviva lo que tiene otro apoyo | «Exige piezas que solo tiene Cortex» | Exigir varios apoyos independientes, configurables, y resistir copias viejas, todo junto: no encontrado. Antecedente parcial: Retract marca `CONFIRMED` con al menos dos raíces distintas, número fijo. Ventaja frente a Markdown: no encontrada |
| **B. Una aprobación que sirve** | **Ya la cumple alguien** en el mecanismo: Panella, persistent-memory con `--review`; Vouch y Augment, en parte | «Otros tendrían que cambiar su producto». La aprobación ligada al texto exacto y fuera del agente ya la declara Panella | Que una persona detecte de verdad los errores, y desde el móvil: no encontrado |
| **C. «No lo sé, y por esto»** | **Ya la cumple alguien** en el mecanismo (declarado, sin medir por terceros): Retract calcula por reglas, no con el modelo, si algo está retirado o sustituido (`STALE`), sin base (`UNKNOWN_NO_PATH`) o en disputa (`CONTESTED`); Loom y persistent-memory, en parte | «Nadie devuelve el motivo» y «el nuestro sale de un estado determinista» | Un umbral de apoyo configurable, distinto de no tener ninguno: no encontrado. El efecto en el asistente está medido solo en laboratorio |

**Como función exclusiva, ninguna se sostiene.** Propuestas para que decida la operadora:

- **A, reformulada:** «Retirar una fuente, con menos conclusiones caducadas y sin perder las que tienen otro apoyo, demostrado en un banco público frente a Markdown, persistent-memory y Retract». La novedad sería la prueba comparada, incluida la restauración de una copia antigua. Si empata, se conserva como higiene y deja de ser apuesta.
- **B, reformulada:** «Una persona no técnica rechaza lo erróneo desde el móvil, y publicamos cuántos errores se le escapan». La maqueta de 30 propuestas ya prevista mide justo eso. Es la que tiene más sitio libre.
- **C, reformulada:** «El motivo cambia lo que dice el asistente, sin volverlo miedoso». Un [trabajo de un taller de NeurIPS 2026](https://neurips.cc/virtual/2026/169570) (PALM, no la conferencia principal) halla que guardar la dependencia sin instruir al modelo apenas sirve (hasta 19 % de acierto; 57 % si se guarda también la consecuencia). Con una instrucción breve, el mejor modelo llega al 92 %, pero el que más mejora duda sin razón del 55 % de los datos aún válidos. La prueba debe fijar la instrucción y contar las dudas falsas.

**Consecuencia para la medida «Innovador»** de la hoja de ruta (≥ 1 apuesta que ningún sistema cumpla): con la redacción actual, ninguna de las tres contaría aunque gane su prueba.

## 5. Límites

- Las funciones de los proyectos pequeños salen de su propia documentación; varios tienen semanas y pocas o ninguna estrella. Que existan basta para no llamar exclusiva a una idea, no para darla por resuelta.
- La búsqueda no es exhaustiva y casi todas las fuentes están en inglés. Soporte de español: no encontrado en ningún examen citado.
- Conviene repetir la consulta antes de publicar cualquier afirmación de novedad.
