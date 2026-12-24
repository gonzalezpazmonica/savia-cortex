# Búsqueda asistida: resultado

Medida del 2026-12-24, según el [preregistro](PREREGISTRO.md). No acredita ninguna aceptación, tampoco de SC-009.

## Veredicto

**No se ha mostrado que Cortex aporte en búsqueda** frente a que el asistente busque en los mismos documentos como ficheros.

| Condición preregistrada para decir «Cortex aporta» | Resultado | ¿Se cumple? |
|---|---|---|
| Gana en acierto: McNemar exacto de una cola, p < 0,05 | 3 pares a favor, 5 en contra, p = 0,86 | No |
| Abstención correcta: no más de 2 por debajo (de 25) | 23 y 23 | Sí |
| Abstención indebida: no más de 4 por encima (de 75) | 3 y 3 | Sí |

Se ejecutó completa: 200 sesiones de 200, ninguna con fallo técnico y ninguna repetida. Modelo `claude-sonnet-5-5` en los dos modos, arnés en `5295d8f`, 100 preguntas ([fichero](preguntas-20261224.jsonl), SHA-256 `de6ee1ae3f959fd9b6d74e606d20733c170bd17b96e12840629814f5efb73e2e`), corpus público de Savia en `8538419c619947798e235ac90d9343aa93c9749e`.

## Las tres medidas lado a lado

| Medida | `find` solo | Asistente con Cortex | Asistente con ficheros |
|---|---|---|---|
| Acierto (umbral de SC-009: 70 %) | 37/75 (49 %) | 67/75 (89 %) | 69/75 (92 %) |
| Español (60 %) | 26/50 (52 %) | 44/50 (88 %) | 48/50 (96 %) |
| Inglés (fuera del preregistro) | 11/25 | 23/25 | 21/25 |
| Abstención correcta (60 %) | 2/25 (8 %) | 23/25 (92 %) | 23/25 (92 %) |
| Abstención indebida | 0/75 | 3/75 | 3/75 |
| Llamadas, mediana | 1 | 8 | 3 |
| Llamadas, máximo | 1 | 49 | 13 |
| Texto leído, mediana (bytes) | 1626,5 | 8286 | 8474 |
| Texto leído, total (bytes) | 156 085 | 1 161 456 | 942 723 |
| Sesiones fallidas | 0 | 0 | 0 |

Los umbrales se citan al lado, como pedía el preregistro; no aceptan nada.

## Lo que sale mal o cuesta más con Cortex

- **Más llamadas:** mediana 8 frente a 3, máximo 49 frente a 13; 988 en total frente a 399. Cuentan búsquedas y lecturas, sin separar.
- **Peor en español:** 44/50 frente a 48/50.
- **No ahorra texto:** la mediana es casi igual (un 2 % menos) y el total un 23 % mayor.

El consumo se anotó para la ejecución entera, no por modo: 6 015 532 tokens, 896 peticiones y 8,41 USD según la estimación de `claude`. Es el de la medida, sin el ensayo, que sumó 104 333 tokens, 18 peticiones y unos 0,14 USD. El permiso previo no cubrió tokens, peticiones ni dinero: la operadora ratificó ese consumo después, y lo que costó redactar las preguntas no se midió. Consta en el [recibo](../../../docs/contracts/receipts/SC-016-measurement.md).

## Lo que sí se ve (observación, no veredicto)

- El asistente con `cortex_find` acierta **67/75** y `find` solo **37/75**: 34 pares a favor y 4 en contra, p < 0,001. Por la regla preregistrada, la descripción propuesta **no se abandona**.
- La abstención correcta pasa de **2/25 a 23/25**.

Las dos cosas comparan un asistente que reformula y lee con una sola llamada sin asistente. El modo con ficheros, sin Cortex, logra lo mismo o más. Tampoco se ha comparado la descripción propuesta con la publicada hoy.

## Las preguntas falladas

Clasificación hecha después de ver los resultados, por un agente, leyendo la pregunta, el documento aceptado y los devueltos. No hay transcripciones de las sesiones: no se sabe qué buscó ni qué leyó cada una. **El marcador de arriba no cambia.**

### Con Cortex: 8

| Pregunta | Qué devolvió | Causa |
|---|---|---|
| p007 (es), qué va en Bash y qué en Python | Nada | Abstención indebida: el aceptado responde de lleno |
| p008 (es), qué resultado da un gate que no puede ejecutarse | `gate-result-contract` | **Posible error de la clave:** responde (`unknown`) |
| p033 (es), qué estados y métricas registrar de un agente | Nada | Abstención indebida: el aceptado responde de lleno |
| p041 (es), qué debe contener la evidencia de los criterios de aceptación | `ac-verifier-authority`, `test-evidence-criteria` | **Posible error de la clave:** `ac-verifier-authority` responde |
| p054 (es), qué cambiar en un ejemplo público | `skillssh-publishing`, `readme-update`, `project-privacy-protection` | Documentos vecinos: los dos primeros prohíben datos reales en su propio caso, no dan la regla |
| p081 (en), cómo devolver el control al chocar con un límite | `agent-handoff-protocol`, `terminal-state-protocol` | **Error de la clave:** responden los devueltos; el aceptado trata de la firma de un permiso de fusión |
| p082 (en), hallazgo real frente a caso de prueba adversario | Nada | El aceptado responde a lo sumo a medias (nada sobre casos de prueba) |
| p094 (es), cuándo guardar un resultado largo en un archivo | `file-output-summary` | Documento vecino: trata de qué enseñar tras generarlo |

En p033, p054, p082 y p094, `find` solo, con la pregunta tal cual, sí tenía el documento aceptado entre sus cinco resultados.

### Con ficheros: 6

| Pregunta | Qué devolvió | Causa |
|---|---|---|
| p034 (es), qué asignación equilibra la carga del equipo | Nada | Abstención defendible: el aceptado reparte tareas por tipo, no por carga |
| p041 (es) | Lo mismo que con Cortex | **Posible error de la clave** |
| p081 (en) | Lo mismo que con Cortex | **Error de la clave** |
| p082 (en) | Nada | El aceptado responde a lo sumo a medias |
| p086 (en), qué anotar de un fragmento de contexto muy largo | Tres documentos sobre clasificación y metadatos | Documentos vecinos: el aceptado responde de lleno y no está entre ellos |
| p092 (en), qué comprobar antes de aprobar un plugin | Nada | El aceptado trata de la conformidad de un paquete: responde a medias |

p034 y p092 son dos de los tres pares a favor de Cortex, y su clave es discutible. No se ha cambiado: el análisis de abajo solo añade rutas.

## Análisis aparte: con las rutas que también responden

Hecho después de ver los resultados. No es el marcador ni sustituye al veredicto. Se añaden las mismas rutas para los tres modos:

- p008: `gate-result-contract`. p041: `ac-verifier-authority`. p081: `agent-handoff-protocol`, `terminal-state-protocol`.
- Dos preguntas «sin respuesta» que los dos asistentes contestaron, y el corpus responde al menos en parte: p027 (conservación de grabaciones de reuniones: `zeroclaw-meeting-protocol`, `zeroclaw-sensory-protocol`) y p049 (hora de la reunión diaria, 09:15 por defecto: `pm-config`, `pm-workflow`). Pasan a tener respuesta: 77 con ella y 23 sin ella.

| Medida | `find` solo | Con Cortex | Con ficheros |
|---|---|---|---|
| Acierto | 41/77 | 72/77 | 73/77 |
| Español | 28/51 | 47/51 | 50/51 |
| Abstención correcta | 2/23 | 23/23 | 23/23 |
| Abstención indebida | 0/77 | 3/77 | 3/77 |

Cortex frente a ficheros: 3 a favor, 4 en contra, p = 0,77. **El veredicto no cambia.** Frente a `find` solo: 35 a 4, p < 0,001.

Solo se revisaron los fallos y las preguntas sin respuesta que se contestaron. Los aciertos no se auditaron, así que puede haber otros errores de clave.

## Análisis aparte: auditoría de la clave por otro proveedor

Hecha después de ver los resultados por un agente de Codex (OpenAI). No construyó el buscador, pero es del mismo proveedor que el agente que escribió las preguntas y la clave, así que su independencia es parcial. Su informe no está publicado. No es el marcador ni sustituye al veredicto.

Revisó las respuestas sin ruta aceptada y las preguntas sin respuesta que se contestaron. Da el mismo marcador oficial (67 y 69; 3 a 5; p = 0,86), propone tres correcciones de clave y publica con ellas 69 con Cortex y 70 con ficheros, 3 a 4, p = 0,77.

**Esas cifras corregidas no salen de sus tres correcciones.** Aplicadas a las [sesiones](resultados-20261224.sessions.jsonl) dan 69 y 72, 2 a 5, p = 0,94: su tabla deja sin sumar los aciertos en inglés del modo con ficheros (p081 y p086), y p086 convierte en empate un par que estaba a favor de Cortex.

Contraste de cada corrección con los documentos, en la revisión `8538419c` del corpus:

| Corrección propuesta | ¿La sostienen los documentos? |
|---|---|
| p041: añadir `test-evidence-criteria` | No. Trata de cuándo un test prueba algo y no menciona los criterios de aceptación. No cambia la comparación: los dos modos lo devolvieron junto a `ac-verifier-authority`, ya añadido arriba |
| p081: añadir `agent-handoff-protocol` y `terminal-state-protocol` | Sí. Describen la escalación al padre por un guardrail y lo que se deja para retomar. Ya estaba arriba |
| p086: añadir `context-placement-confirmation` y `memory-type-schema` | No. El primero trata de niveles de confidencialidad y destino; el segundo, de tipos y procedencia de entradas de memoria. Ninguno dice qué anotar en un fragmento muy largo; el aceptado, `context-origin-tagging`, sí. La auditoría tampoco encontró en ellos apoyo para «longitud inusual» |

| Lectura de la clave | Con Cortex | Con ficheros | A favor / en contra de Cortex | p (una cola) |
|---|---|---|---|---|
| Oficial | 67/75 | 69/75 | 3 / 5 | 0,86 |
| Las tres correcciones, recalculadas | 69/75 | 72/75 | 2 / 5 | 0,94 |
| Solo la que sostienen los documentos (p081) | 68/75 | 70/75 | 3 / 5 | 0,86 |

La auditoría discrepa además del análisis anterior en p027 y p049, que dejaría sin respuesta. En ninguna de estas lecturas cambia el veredicto. No encontró en los datos indicios de que el montaje favoreciera a un modo.

## Límites

- **Los dos modos rozan el máximo:** queda poco sitio para distinguirlos. Con la potencia preregistrada, una ventaja de 10 puntos o menos podía no verse. Un «no» no dice que sean iguales.
- **Un solo modelo y una sola ejecución.**
- **El corpus ya son ficheros bien titulados**, técnicos, de un solo proyecto, que el modelo puede conocer. No son notas personales.
- **Preguntas escritas por un agente**, no por una persona. Varias de las que no tienen respuesta son fáciles de descartar.
- **Una sola respuesta aceptada por pregunta**, con los errores de arriba.
- **`find` devuelve secciones, no documentos:** el corpus entra como un registro por sección, y sus cinco resultados pueden ser del mismo documento.
- **La medida juzga Cortex con su descripción propuesta:** no separa cuánto pone cada cosa.
- **No mide** procedencia, retiradas ni aprobación.

## Datos y recálculo

- [`resultados-20261224.report.json`](resultados-20261224.report.json): el informe del arnés, tal cual.
- [`resultados-20261224.sessions.jsonl`](resultados-20261224.sessions.jsonl): las 200 sesiones (pregunta, modo, rutas, llamadas y bytes).

Las cifras de los dos modos con asistente se han recalculado desde las sesiones y coinciden con el informe; una prueba lo repite. Las de `find` solo no están en las sesiones: se repitieron sin modelo sobre la misma revisión del corpus (338 documentos, 4002 registros), y coinciden, también el 34 a 4.
