# Hoja de ruta: Cortex como Digital Brain

**Estado: PROPOSED** (2026-12-24). No cambia [ROADMAP.md](../../ROADMAP.md), ninguna spec, contrato ni puerta, y no concede ninguna implementación. Objetivo a medio plazo fijado por la operadora: un Digital Brain de referencia, puntero, competitivo, funcional, eficiente e innovador.

> **Nota de integración (2026-12-24).** La sección 1 y la columna «Hoy» describen `d862ddc`. El árbol que integra esta hoja de ruta trae además las herramientas MCP de propuesta y estado (S6 y S7), la aprobación o el rechazo desde la terminal (S5b y S7, [recibo](../contracts/receipts/EC-04-S5b-S7-grant.md)), la [carga por lotes](../specs/SC-010-batch-load.md) y el aviso de capacidad de la copia. Por eso quedan superadas las frases «no se puede proponer ni aprobar» y «SC-008 aún sin construir», y la decisión 2 ya está tomada. Sigue sin haber interfaz para móvil, y las medidas y las apuestas no se han ejecutado.

## 1. Punto de partida

Cortex es hoy una **memoria local de notas para una persona que usa la terminal**, con retirada cuidadosa. Todavía no es un Digital Brain. Base examinada: `d862ddc`.

| Hace | Prueba |
|---|---|
| Guardar, buscar, retirar, exportar y restaurar por línea de órdenes, sin red ni modelo | [Recibo de G1](../contracts/receipts/EC-02-G1-acceptance.md) |
| Lo retirado no vuelve al restaurar una copia antigua si se tienen el registro de retiradas y la marca de agua vigentes | [Anexo A5](../specs/SC-007-A5-withdrawal-manifest-restore.md), `tests/sc007_a5_restore_gate.test.ts` |
| Tres herramientas MCP de solo lectura (`cortex_status`, `cortex_search`, `cortex_get`) probadas con un cliente de terceros que comparte SDK con el servidor | [Plan de G2](g2-mcp-stdio.md), `tests/mcp_real_client.test.ts` |
| Retirar una fuente y dejar caer las conclusiones sin apoyo suficiente, solo en la interfaz interna del almacén | [Anexo A1](../specs/SC-007-A1-source-withdrawal-slice.md), `tests/sc007_a1_withdrawal.test.ts` |
| Almacenar propuestas pendientes, inmutables y con caducidad | `src/proposal_store.ts`, `tests/proposal_store.test.ts` |

**Lo que no hace:**

- **No ordena por relevancia.** Busca el texto literal y devuelve lo más reciente. La primera versión de la búsqueda por relevancia **suspendió su examen: 56 % frente al 70 % pedido** (dato de la operadora; el examen y su resultado no se han consultado para este documento). No está en `main`.
- Comprobado con una nota sintética que contiene «invernadero», «de noche», «demostración» y «Árbol»: «invernadero noche», «demostracion», «árbol» (en minúscula) y una pregunta en lenguaje corriente devuelven **cero resultados**.
- **No se puede proponer ni aprobar.** El almacén de propuestas no tiene herramienta MCP, orden de aceptación ni camino hasta la memoria.
- No tiene interfaz para personas no técnicas ni para móvil. La búsqueda no devuelve texto.
- Las conclusiones, la abstención y la retirada en cascada no se pueden usar desde la CLI ni desde MCP, y no viajan en la copia exportada.
- No está probado con Claude Code, Codex, OpenCode ni Savia ([guía local](../guides/local-claude-code.md)). No hay comparación con ninguna alternativa. No hay borrado físico seguro.

## 2. Panorama: comprobado el 2026-12-24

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
- El 56 % de Cortex no es comparable con ninguna de estas cifras: es otro examen.

## 3. Los seis adjetivos como medidas

Los umbrales son propuestos y se congelan antes de medir.

| Adjetivo | Medida y umbral | Cómo se obtiene | Hoy |
|---|---|---|---|
| **Referencia** | Una persona ajena reproduce instalación y medidas desde un commit: sí. Clientes MCP reales que completan el escenario: ≥ 3 | Recibo con versiones y hashes; matriz de compatibilidad | Sin reproducción ajena. 1 cliente (comparte SDK) |
| **Puntero** | Reapariciones de material retirado en ≥ 200 escenarios adversos con derivados, reinicio y copia antigua: 0. Abstención con el motivo correcto: ≥ 90 % de las preguntas sin respuesta válida | Banco sintético con semilla fija | Hay pruebas dirigidas, no una tasa. Abstención sin superficie: no medible |
| **Competitivo** | Examen de relevancia retenido: ≥ 70 % (no se rebaja). Frente a la mejor alternativa simple: ≥ +10 puntos con intervalo al 95 % sin cero | Examen que no ve quien construye; [protocolo v0.1](../research/v0.1-evaluation.md) | **No se cumple.** 56 % en la primera versión. Con asistente, frente a buscar en ficheros: 67/75 contra 69/75 (medida de abajo) |
| **Funcional** | Una persona no técnica propone, aprueba desde el móvil y vuelve a encontrar, sin ayuda: ≥ 4 de 5 intentos, mediana ≤ 3 min | Sesión observada con datos inventados; la instalación la hace otra persona y se mide aparte | 0 de 5: imposible hoy |
| **Eficiente** | p95 de búsqueda ≤ 200 ms con 10 000 notas. Llamadas a modelo o red en el camino básico: 0 | Guion de medida en máquina declarada | p95 15 ms con 10 000 notas sintéticas cortas, proceso ≈ 94 MB (medida única, Linux x86-64, Node 22.23.2, máquina cargada; solo búsqueda literal). 0 llamadas |
| **Innovador** | Apuestas de la sección 4 que sobreviven a su prueba: ≥ 1, y ningún sistema de la sección 2 que ya la cumpla | Prueba preregistrada, resultado publicado aunque sea negativo | 0 ejecutadas |

Cinco intentos de una persona solo detectan fallos gruesos; no demuestran que el producto sea usable en general.

### Medida del 2026-12-24: la búsqueda no es donde Cortex se distingue

Con 100 preguntas, un modelo y una ejecución ([SC-016](../specs/SC-016-assisted-search.md#result-of-2026-12-24), [resultado](../../research/prototypes/busqueda-asistida/RESULTADOS.md)), **no se ha mostrado que Cortex aporte en búsqueda** frente a que el asistente busque en los mismos documentos como ficheros: 67/75 contra 69/75, con más llamadas (mediana 8 contra 3). **El adjetivo «competitivo» no se cumple** y no se usa para Cortex.

Lo que un fichero no hace por sí solo es que nada de lo que propone el asistente entre sin un sí, saber de dónde sale cada cosa y retirarla para que ese registro no se devuelva más. Restaurar una copia anterior no lo trae de vuelta; guardar otra vez el mismo texto sí. **No está medido que eso sea mejor**: es lo que las apuestas de la sección 4 tienen que probar.

## 4. Tres apuestas

«Por qué no la tiene otro» es en las tres una **conjetura de diseño sin verificar** hasta completar la sección 2.

### A. Retirar de verdad: lo derivado cae y la persona ve qué cayó

- **Hipótesis:** tras retirar una fuente, Cortex deja menos conclusiones caducadas que unas notas Markdown bien mantenidas, sin perder las que siguen apoyadas, y con menos intervenciones de la persona.
- **Prueba barata que la refuta:** 24 escenarios de desarrollo (semilla 1 del [prerregistro H1](../research/h1-preregistration.md), sin tocar el conjunto retenido; el generador aún no existe). Se refuta si Markdown iguala la corrección con el mismo esfuerzo o menos, o si Cortex pierde una conclusión apoyada.
- **Por qué podría ser nuestra:** exige registrar de qué depende cada conclusión y guardar las retiradas fuera de la base. Cortex ya tiene ambas piezas. Un sistema que resume con un modelo sin guardar dependencias no podría garantizarlo.
- **Límite:** solo conoce las dependencias declaradas; no detecta una paráfrasis copiada a mano.

### B. Una aprobación que sirve: nada entra en la memoria sin un sí informado

- **Hipótesis:** una persona revisa en el móvil lo que propone un asistente y rechaza lo erróneo sin que la cola se abandone.
- **Prueba barata que la refuta:** maqueta con 30 propuestas inventadas, 6 erróneas a propósito, antes de construir más. Se refuta si aprueba 2 o más erróneas, si la mediana por propuesta supera 20 s o si deja la cola a medias.
- **Por qué podría ser nuestra:** por diseño ([SC-008](../specs/SC-008-mcp-proposals.md), aún sin construir) la aprobación queda fuera del alcance del asistente y ligada al hash exacto de lo mostrado. Suponemos que a un sistema que escribe solo le obligaría a cambiar su producto.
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
| **1. Ciclo completo** | Formulario y aprobación en el móvil (proponer observación, ver el texto exacto, aprobar o rechazar, buscar y leer). Orden de aceptación de SC-008 que aplica una sola vez. Plegado de acentos y mayúsculas y búsqueda de varias palabras. En paralelo: sección 2 y maqueta de la apuesta B | Una persona no técnica guarda una nota inventada, la aprueba en el móvil y la encuentra con otras dos palabras suyas | Menos de 4 de 5 intentos sin ayuda, o un dispositivo no emparejado logra aprobar, o algo entra sin aprobación: no se pasa de etapa |
| **2. Encontrar** | Segunda versión de relevancia, sin dependencias nuevas | Examen retenido nuevo, ejecutado por quien no la construyó | Por debajo del 70 %: no se publica; decidir aparte si se admite un reordenador local opcional (requiere ADR) |
| **3. El asistente propone** | Herramientas de propuesta y estado (SC-008), dos clientes reales más, p. ej. Claude Code y Codex | El asistente propone, el móvil aprueba, el asistente lo cita | Falla la prueba de la apuesta B con la pantalla real: rediseñar antes de añadir funciones |
| **4. Retirar y ver qué cae** | Retirada desde el móvil con vista de lo afectado; conclusiones accesibles y dentro de la copia | Retirar una fuente, restaurar una copia antigua y comprobar que no vuelve | La apuesta A no supera a Markdown: se conserva la retirada y se abandonan las conclusiones como diferenciador |
| **5. Abstención y medida pública** | Motivo de abstención en las respuestas; banco reproducible y comparación con alternativas | Otra persona reproduce los números desde un commit | Menos de +10 puntos: se publica el resultado y se deja de decir «competitivo» |

**La etapa 1 es la más ajustada.** Si no cabe, se recorta el diseño de la pantalla, nunca la comprobación de autoridad. Necesita antes las decisiones 1 y 2.

### Qué se deja de hacer hasta cerrar la etapa 3

- Inferencia externa (G2-CIR, puerta R5 de [v0.1](../releases/v0.1.md)) y aprendizaje gobernado (R4). **Consecuencia: la versión v0.1 se retrasa.**
- Comparar contra Vaults como motor: el almacén propio ya está decidido ([ADR-003](../adr/ADR-003-sqlite-fts5-store.md)); basta compararlo al final como alternativa.
- Nuevos anexos de spec sin una etapa que los implemente.
- Más rondas sobre cerrojos y registros de restauración, salvo pérdida de datos o reaparición de lo retirado.
- Servicio multiusuario, exposición a internet, macOS, ARM64 y Windows.

## Decisiones que pide esta hoja de ruta

1. **Cómo llega el móvil a Cortex.** (a) Página propia accesible solo por una red privada de la persona, con dispositivo emparejado; (b) red local de casa; (c) un servicio de mensajería. **Recomendada (a):** (b) deja la página visible a otros equipos y (c) saca el contenido a un tercero. Las tres cambian la regla actual de no exponer HTTP y necesitan spec y modelo de amenazas nuevos.
2. **Ampliar EC-04** a aceptación y herramientas de propuesta (S6 y S7). Sin esto no hay ciclo. Recomendada: sí, acotada a la etapa 1.
3. **Aplazar R4 y R5** como se indica arriba. Recomendada: sí.
4. **Autorizar la consulta web** para cerrar la sección 2. Recomendada: sí, antes de gastar en la apuesta A o B.
5. **Prueba con una persona real** (solo datos inventados, sin registrar datos suyos). El contrato v0.1 trata los ensayos con personas como decisión aparte. Recomendada: sí.
