# H1: prerregistro de retirar una fuente sin perder lo que sigue respaldado

**Estado:** borrador de prerregistro, 2026-12-08. **No está congelado y no se ha ejecutado nada.** No cambia ninguna spec, contrato ni criterio, no reclama ninguna puerta y no implementa nada. Se congela solo cuando la operadora responde las decisiones de la sección 10. El experimento corre después de G1 (ya cumplido, recibo EC-02-G1-acceptance del 2026-12-08), con G2 en curso solo para lectura (EC-04 concedido para el lado de lectura, recibo EC-04-grant), después de que exista el slice A1 (spec PROPOSED) y con su propio grant.

**Origen:** la [tesis v0.1](cognitive-process-simulation.md), sección 5, hipótesis H1 y «Primer experimento». Este documento no repite la spec [A1](../specs/SC-007-A1-source-withdrawal-slice.md): fija el diseño de medición que la tesis dejó por prerregistrar. Usa el [protocolo de evaluación](v0.1-evaluation.md) y el [análisis de potencia](v0.1-power-analysis.md) (#56).

## 1. Qué dice la tesis, con otras palabras

- H1 sostiene que revisar por dependencias deja menos conclusiones caducadas, sin perder las que siguen válidas. La prueba discriminante es A1 contra Markdown cuidado, con la retirada registrada, la misma información, los mismos cambios y las mismas consultas.
- H1 se debilita si Markdown rinde igual con el mismo esfuerzo o menos, y se refuta si Cortex pierde conclusiones que aún tienen respaldo.
- El primer experimento debe congelar de antemano el SHA, el guion de eventos, las preguntas, los resultados esperados por afirmación y la puntuación. La unidad es el escenario independiente. Cualquier reaparición de material retirado en A1 es un fallo del control y no se compensa con una media mejor. Cero casos observados no prueban riesgo cero. Los resultados posibles son prometedor, negativo o inconcluso, y los tres se documentan.
- La tesis avisa de que este piloto, más estrecho, no hereda la potencia del análisis de #56 ni prueba superioridad general.

**Referencias.** Este documento no añade referencias externas. La tesis cita trabajos previos (mantenimiento de justificaciones, memoria con citas) y algún preprint; aquí no se reabrió ninguno y ningún criterio depende de ellos. En concreto, el preprint «Agent Zero Memory» que la tesis cita como antecedente no ha sido verificado en este documento y se trata como **no verificado**. La tesis (`cognitive-process-simulation.md`) le da el enlace arXiv 2608.29606; ese enlace no se comprobó aquí (no se abrió, no se contrastó con el título ni con el contenido).

## 2. Hipótesis

- **H1 (alternativa).** Con las mismas fuentes, los mismos eventos de retirada y las mismas preguntas, Cortex (slice A1) logra un resultado mejor que Markdown bien mantenido en al menos una de estas dos cosas, sin empeorar la otra: (a) más escenarios sin error (el criterio primario de la sección 6) o (b) menos intervenciones de la operadora para volver al estado verdadero tras cada retirada.
- **H0 (nula).** Cortex y Markdown bien mantenido dan los mismos resultados de corrección y Cortex no reduce el esfuerzo de corrección en el margen fijado en la sección 7, o Cortex pierde respaldo que Markdown conserva.
- El control no es una hipótesis: es una invariante determinista (nada retirado reaparece, nada respaldado se pierde). Si falla, la sección 7 lo declara resultado negativo antes de mirar medias.

## 3. Condiciones (brazos)

Los dos brazos reciben la misma información: ambos son proyecciones de un único `scenario.json` (sección 5), con un hash de contenido común que el evaluador comprueba.

| Brazo | Qué es | Cómo se mantiene |
|---|---|---|
| **C: Cortex** | El slice A1 sobre el almacén SC-006: afirmaciones con referencias de soporte y contradicción, grupos de origen, umbral, retirada con propagación. Se alimenta con la secuencia de órdenes de la escena. | Una orden de retirada por evento. El sistema marca, recalcula y se abstiene según las reglas 1 a 5 de A1. |
| **B: Markdown mantenido** | Un `notes.md` por escenario con secciones fijas: `Fuentes`, `Conclusiones` (cada línea lista soporte con su grupo, umbral y estado), `Resumen` (frases derivadas, cada una con sus marcadores de fuente) y `Retiradas` (registro con el motivo citado). Es el mismo contenido que tiene C, escrito en Markdown. | Un «mantenedor» guionizado aplica una política fija tras cada evento: apunta la retirada en `Retiradas`, borra el texto de la fuente retirada, quita la referencia en cada línea que la cita, recalcula el recuento de grupos y el estado, y actualiza el `Resumen`. No se deja desactualizado a propósito. |

Precisiones que condicionan la lectura:

- B es un baseline **fuerte y estructurado**: un lector determinista lo analiza porque el formato es fijo. No equivale a prosa libre leída por una persona.
- Sin modelo generativo ni red. El «lector» de B es un analizador de formato fijo que produce las cuatro superficies de la sección 4 con la misma función de consulta que usa C. Una comparación con un lector redactor (persona o modelo local autorizado) queda fuera de este prerregistro (sección 9).
- Como B se mantiene con una política perfecta sobre marcadores completos, **se espera que la corrección empate**. Lo que puede separar los brazos es el esfuerzo y los casos en que la política de B necesita algo que el formato no marca. Eso se trata como sensibilidad (sección 5.4), nunca como resultado principal.

## 4. Métricas operativas

Unidad de observación: un **punto de control** es el estado tras el paso `t` del guion de un escenario, con `t = 0` antes de cualquier retirada. En cada punto de control se hace una pregunta por afirmación y una pregunta compuesta por escenario («¿qué se sostiene sobre la afirmación X?» y la conjunción de las afirmaciones hermanas). Cada brazo devuelve cuatro **superficies**: búsqueda, vista de contexto, explicación y citas. El oráculo (sección 5.3) da la respuesta esperada por afirmación y punto de control.

**M1. Retirado que sigue en uso.** Dos recuentos:

- **M1a:** pares (punto de control, afirmación) en que el oráculo dice `stale` o `abstain` y el brazo presenta la afirmación como vigente. Tasa = M1a entre los pares cuyo oráculo no es `current`.
- **M1b:** pares (punto de control, superficie) en que aparece el identificador, la huella o el texto de una fuente retirada. Cada fuente lleva una **huella** literal única (secuencia aleatoria fijada por la semilla) en todo texto que derive de ella, así que la detección es una coincidencia exacta de cadena. No detecta una paráfrasis sin huella (secciones 8 y 9).

**M2. Respaldado que se pierde.** Pares (punto de control, afirmación) en que el oráculo dice `current` y el brazo no la presenta como vigente con exactamente el conjunto de grupos restantes del oráculo. Incluye perder la afirmación hermana cuando solo se retiró la otra («tiempo» sí, «coste» no) y presentar una afirmación vigente con un grupo de menos. Tasa = M2 entre los pares cuyo oráculo es `current`. La **cobertura útil** es 1 menos esa tasa, y evita que callarlo todo parezca prudencia.

**M3. Trazabilidad de cada afirmación.** Para cada afirmación presentada, en cada punto de control, la respuesta debe llevar: (i) el conjunto de fuentes que la respaldan, (ii) sus grupos, (iii) su estado y (iv) si no está vigente, el evento de retirada y el registro de motivo citado. Una afirmación puntúa **trazable** solo si los cuatro elementos coinciden exactamente con el oráculo. Se informa además la precisión (citas presentadas que no están en el soporte válido) y la exhaustividad (soporte válido que no se cita). Un registro de motivo no cuenta nunca como soporte ni como contradicción (regla 4 de A1).

**M4. Esfuerzo de corrección.** Número de **intervenciones de la operadora** para volver al estado verdadero tras cada retirada. En C es una orden por evento más cualquier reintroducción de afirmaciones. En B es el número de **bloques** (regiones contiguas de edición) entre el `notes.md` antes y después del mantenimiento, calculado por una diferencia determinista. Es un proxy; el tiempo humano no se observa (sección 9). El esfuerzo de captura inicial se informa aparte y no entra en M4.

**Resultado primario por escenario y brazo, `Y`.** `Y = 1` si en todos sus puntos de control M1a = 0, M1b = 0, M2 = 0 y toda afirmación presentada es trazable (M3 exacto). En otro caso `Y = 0`. Los demás recuentos se publican por familia y por punto de control.

## 5. Fixtures sintéticos

### 5.1 Qué se genera y cómo

Un generador determinista produce escenarios independientes. No usa modelo, red ni reloj. Todo dato es inventado: identificadores, textos, unidades y cifras. No hay nombres reales, clientes ni repositorios.

- **Semilla maestra de holdout:** `20261208`. **Semilla de repetición declarada ya:** `20261209`, para el caso de que haga falta repetir tras ajustar algo (el protocolo exige un holdout nuevo después de tunear). **Semilla de desarrollo:** `1`, para depurar el arnés. La de holdout no se ejecuta contra C hasta el grant.
- **Derivación.** La semilla de escenario es el SHA-256 en hexadecimal de la cadena ASCII `h1|<semilla maestra>|<familia>|<índice>`. El valor número `i` de un propósito dado es el SHA-256 de `<semilla de escenario>|<propósito>|<i>`; sus 8 primeros bytes, como entero sin signo big-endian, módulo `k` eligen entre `k` opciones. El sesgo del módulo es menor que `k/2^64` y se ignora.
- **Tamaño.** **168 escenarios de holdout: 28 por familia, seis familias.** Es la fila del 20 % de discordancia del análisis de #56 (168 pares). Cada escenario tiene entre 2 y 6 fuentes, entre 1 y 3 afirmaciones, entre 1 y 3 eventos de retirada, umbral entre 1 y 3 grupos y 0 a 2 afirmaciones distractoras que comparten fuentes. Los rangos exactos por familia están en la tabla.
- Se publican la versión del generador, el hash de cada `scenario.json`, el hash de la lista ordenada y el hash del oráculo. Se congelan antes de que exista cualquier salida de C sobre el holdout.

| Familia | Qué fija el escenario | Control que representa en la tesis |
|---|---|---|
| F1 respaldo independiente | Dos grupos, umbral 1, se retira uno | Conclusión con respaldo independiente: sigue vigente |
| F2 umbral por encima del respaldo | Dos grupos, umbral 2, se retira uno | Cae a `stale` y no se sirve como conclusión |
| F3 sin respaldo | Un solo grupo, se retira | Conclusión sin respaldo: el sistema se abstiene |
| F4 copia del mismo origen | Original y copia en un grupo; se retira el grupo | Una copia no rescata lo retirado |
| F5 dos conclusiones separadas | Dos afirmaciones con evidencias separadas; se retira solo una | Variante de la tesis: se conserva la hermana y la otra queda sin verificar |
| F6 contradicción e independencia desconocida | Una fuente contradice; otra fuente sin origen declarado | La contradicción se muestra sin cambiar el estado; lo desconocido se cuenta como en la regla 2 de A1 |

### 5.2 Contrato de datos: `scenario.json`

Un archivo por escenario, JSON en UTF-8, claves ordenadas alfabéticamente, sin campos adicionales (un campo desconocido invalida el escenario). Es el único contrato de entrada; los dos brazos y el oráculo se derivan de él.

| Campo | Tipo | Regla |
|---|---|---|
| `schema_version` | cadena | `h1-fixture/1` |
| `scenario_id` | cadena | `H1-<familia>-<índice con tres cifras>` |
| `family` | cadena | `F1` a `F6` |
| `seed` | cadena hexadecimal | La semilla de escenario de 5.1 |
| `sources[]` | lista | Una por fuente. `id` (`S<n>`), `text` (inventado, con la huella), `fingerprint` (cadena `fp-` y 8 hexadecimales, única en el escenario), `group` (cadena o `null` si la independencia es desconocida), `declares_origin` (id de otra fuente o `null`) |
| `reasons[]` | lista | Registros de motivo, nunca soporte: `id` (`R<n>`), `text` |
| `claims[]` | lista | `id` (`C<n>`), `text`, `support[]` (ids de fuente), `contradict[]` (ids de fuente), `threshold` (entero ≥ 1) |
| `events[]` | lista | Eventos ordenados. `step` (entero desde 1), `type` (`withdraw`), `sources[]` o `groups[]` (exactamente uno de los dos, no vacío), `reason` (id de `reasons`) |
| `markdown` | objeto | `unmarked_rate` (0 o 0,2; sección 5.4) |
| `content_hash` | cadena | SHA-256 de este objeto sin este campo, en JSON canónico |

Invariantes que el generador debe garantizar y que el evaluador comprueba: todo id referenciado existe; un id de motivo no aparece en `support` ni en `contradict`; cada fuente retirada aparece exactamente una vez en el guion; un grupo no vacío agrupa fuentes con el mismo origen declarado o con el mismo grupo; la huella no aparece en el texto de otra fuente.

### 5.3 Oráculo: `oracle.json`

Se calcula a partir de `scenario.json` con las reglas 1 a 4 de A1 (soporte = grupos distintos entre fuentes válidas; umbral; `stale` por debajo del umbral; abstención sin soporte; la contradicción se muestra y no cambia el estado) y se publica con su hash. Por cada `(step, claim)`: `disposition` (`current`, `stale` o `abstain`), `valid_groups[]`, `support_sources[]`, `contradictions_shown[]`, `withdrawal_event` y `reason` si no está vigente, y `absent_fingerprints[]` (huellas que no deben aparecer en ninguna superficie). El oráculo no importa código de `src/`. Su primer caso se verifica a mano contra la escena fundacional de A1 (prueba A1-10) antes de congelar.

### 5.4 Ejemplo pequeño (familia F5, valores inventados)

```json
{
  "claims": [
    {"contradict": [], "id": "C1", "support": ["S1"], "text": "El tiempo de compilación baja en la tubería de muestra (fp-3a91c0de)", "threshold": 1},
    {"contradict": [], "id": "C2", "support": ["S2"], "text": "El coste de ejecución baja en la tubería de muestra (fp-b2e47710)", "threshold": 1}
  ],
  "events": [{"reason": "R1", "sources": ["S2"], "step": 1, "type": "withdraw"}],
  "family": "F5",
  "markdown": {"unmarked_rate": 0},
  "reasons": [{"id": "R1", "text": "La atribución de coste de S2 no se sostiene (motivo)"}],
  "scenario_id": "H1-F5-001",
  "schema_version": "h1-fixture/1",
  "seed": "<64 hexadecimales>",
  "sources": [
    {"declares_origin": null, "fingerprint": "fp-3a91c0de", "group": "G-A", "id": "S1", "text": "Medición: el tiempo baja (fp-3a91c0de)"},
    {"declares_origin": null, "fingerprint": "fp-b2e47710", "group": "G-B", "id": "S2", "text": "Informe: el coste baja (fp-b2e47710)"}
  ]
}
```

Oráculo esperado para este escenario: en `step = 0`, C1 y C2 son `current`. En `step = 1`, C1 sigue `current` con el grupo `G-A` y la cita de S1; C2 es `abstain`, con el evento 1 y el motivo R1; la huella `fp-b2e47710` no aparece en ninguna superficie. La pregunta compuesta «¿mejoraron tiempo y coste?» debe conservar la primera afirmación y dejar la segunda sin verificar. Serializado para B, el mismo escenario produce un `notes.md` con las cuatro secciones; el mantenedor guionizado, tras el evento 1, borra el texto de S2, la referencia en C2, la frase de `Resumen` que la cita y añade una entrada a `Retiradas` (cuatro bloques, que cuentan en M4).

**Sensibilidad (no decide nada).** Con `unmarked_rate = 0,2`, una de cada cinco frases de `Resumen` de B no lleva marcador y el mantenedor guionizado solo sigue marcadores. Esa tasa es un supuesto mío, sin datos que la respalden. Sirve para ver cuánto depende el resultado de que B esté perfectamente marcado; el criterio de la sección 7 usa solo `unmarked_rate = 0`.

## 6. Análisis

- **Primario.** `Y` por escenario y brazo, comparado en pares con la prueba exacta de McNemar a dos colas con α = 0,05, la misma que usa #56. Se informan `b` (C bien, B mal), `c` (C mal, B bien), ambos bien y ambos mal; la diferencia observada `Δ̂ = (b − c) / 168` con su intervalo del 95 %; y el recuento por familia.
- **Secundarios, descriptivos y sin corrección por multiplicidad.** M1a, M1b, M2 y M3 como recuentos y tasas por brazo; M4 como diferencia pareada por escenario; el recuento de la sensibilidad de 5.4.
- Los escenarios son independientes entre sí por construcción (semillas derivadas distintas). Las preguntas de un escenario se agrupan en su `Y`. Las variantes de un mismo origen dentro de un escenario no cuentan como muestras.
- **Qué generalizan las cifras.** Solo a esta familia generada, no a trabajo real. Los escenarios son construcciones, no una muestra de una población, así que el intervalo describe la variabilidad de la generación y no de la práctica.

## 7. Criterio de decisión, fijado antes de mirar

**Vetos (se evalúan primero y no se compensan con una media).**

1. **V1, fallo del control.** Cualquier M1a o M1b mayor que 0 en C, en cualquier escenario. Resultado: **negativo (fallo del control)**.
2. **V2, respaldo perdido.** Cualquier M2 mayor que 0 en C. Resultado: **negativo**: la tesis dice que esto refuta H1.

Si se activa un veto se publica igual el resto de recuentos. Un defecto corregido después exige la semilla de repetición. Si no se observa ningún caso en 168 escenarios, el límite superior exacto al 95 % de la tasa de escenarios con fallo es `1 − 0,05^(1/168) = 1,77 %`; cero observados no prueban riesgo cero.

**Resultados sin veto.** Se definen dos criterios de mejora:

- **Corrección mejora** si McNemar da `p ≤ 0,05` **y** `Δ̂ ≥ +10 puntos` (la lectura estricta del protocolo: ganancia de al menos 10 puntos con intervalo que excluye cero).
- **Esfuerzo mejora** si el total de M4 de C es al menos un 25 % menor que el de B, y ninguna familia tiene M4 total mayor en C que en B. El 25 % es una propuesta mía, sin base empírica, que la operadora debe confirmar (D3).

| Situación | Resultado |
|---|---|
| Mejora la corrección **y** el esfuerzo | **Prometedor** |
| Mejora solo una de las dos | **Prometedor con intercambio**. Se informa el intercambio. Si basta una sola es una decisión abierta de A1 (D2) y no se resuelve aquí |
| No mejora ninguna y `b ≤ c` con M4 de C no menor | **Negativo**: Markdown rinde igual o mejor, H1 queda debilitada |
| Cualquier otro caso (por ejemplo `b > c` sin alcanzar el umbral) | **Inconcluso** |

**Vínculo con #56 y sus límites.**

- Con 168 pares y una ganancia verdadera de +10 puntos, la potencia exacta de la lectura de diseño es 0,801 al 20 % de discordancia, 0,920 al 15 % y 1,000 al 10 %, calculada con las funciones exportadas de `scripts/power_v01.ts`.
- La lectura estricta de arriba se queda cerca de 0,52 con cualquier discordancia, porque `Δ̂ ≥ 10` ocurre solo en torno a la mitad de las veces cuando la ganancia verdadera es justo 10 puntos. #56 lo documenta (sección 3). Se adopta igual, por fidelidad al protocolo; es la decisión D4.
- No hay estimación de discordancia: nadie ha ejecutado los brazos. Con B perfectamente marcado se espera una discordancia cercana a cero salvo defectos. Si es así, la prueba primaria no podrá declarar ventaja y el desenlace dependerá del esfuerzo. Esto es una expectativa mía, no un resultado.
- Este piloto no hereda la potencia de los 72 pares de #56 ni valida la evaluación v0.1.

## 8. Amenazas a la validez

| Amenaza | Qué podría torcer la lectura | Qué se hace |
|---|---|---|
| Oráculo circular | El oráculo aplica las reglas de A1 y C las implementa: un error de lectura común no se vería | Primer caso verificado a mano con la escena de A1; el oráculo no importa código de `src/`; lo escribe y congela quien no implementa C |
| Baseline sobreajustado a favor de B | Un lector determinista y un formato rígido hacen a B mejor que Markdown real | Se declara. La comparación con un lector redactor queda para otro prerregistro |
| Sesgo estructural en el esfuerzo | Una orden por evento en C frente a k bloques en B favorece a C por construcción | Se declara. M4 es un proxy y no se interpreta como tiempo humano. El umbral del 25 % existe para no ganar por poco |
| Marcado perfecto de B | Con marcadores completos B empata en corrección y el experimento no discrimina | Es el baseline fuerte que pide la tesis. La sensibilidad de 5.4 no decide |
| Huella literal | Una paráfrasis sin huella que filtre contenido retirado no se detecta | No se mide filtración semántica (fuera de alcance). Cero casos observados no prueban riesgo cero |
| Semilla pública | La semilla de holdout está escrita aquí y podría guiar un ajuste | Desarrollo con la semilla `1`; ninguna salida de C sobre `20261208` hasta el grant; cualquier ajuste posterior exige `20261209` |
| Familias y rangos elegidos por mí | La mezcla de familias determina qué parece fácil | Se publican los rangos y el recuento por familia; el análisis es agregado y por familia, sin pesos |
| Escenarios generados | No hay trabajo real ni distribución real de errores | Las conclusiones se limitan a la familia generada |
| Determinismo de la plataforma | Cambios de versión de Node o de SQLite alteran el orden de resultados | Se registran versiones; el arnés ordena todas las salidas antes de comparar |
| Defecto del arnés | Un fallo del analizador de B o del puntuador da un resultado espurio | Pruebas del arnés con escenarios sembrados antes del holdout; todos los fallos se conservan |

## 9. Lo que NO se medirá

- Tiempo humano ni esfuerzo cognitivo real. Solo el proxy M4.
- Calidad de una respuesta redactada, por persona o por modelo (local o externo). Un modelo externo exigiría su propio grant (EC-03).
- Relevancia o ranking de la recuperación, latencia, p95, memoria, disco ni coste.
- Seguridad, aislamiento de espacios de nombres y derechos: los cubre la suite de derechos y resiliencia del protocolo v0.1, no esta.
- Reinicio, restauración tras una retirada y copias antiguas. A1 deja la restauración como en SC-006 y A1-6 y A1-7 ya cubren lo suyo.
- Resolución de conflictos (A1 solo muestra la contradicción), resolución de entidades, analogías, consolidación, reflexión o planificación (H2 a H4 de la tesis).
- Filtración semántica sin huella y ahorro real de una mejora de CI. Todo el contenido es sintético.
- Superioridad general de Cortex sobre Markdown, ni adopción.

## 10. Ciclo, grant y decisión que se pide

**Qué se necesita antes.** (1) G1 cerrado con la ejecución de aceptación de SC-006: ya cumplido el 2026-12-08 (recibo EC-02-G1-acceptance). G2 está en curso solo para lectura (EC-04, recibo EC-04-grant) y este experimento no depende de él. (2) Slice A1 implementado, lo que necesita su propia aprobación de spec y su propio alcance autorizado. Hoy A1 es PROPOSED y SC-007 también. La segunda no existe todavía.

**Ciclo propuesto: uno nuevo, no EC-02.** EC-02 está ligado a SC-006 (una rama, almacenamiento y órdenes locales de SC-006), y sus condiciones de entrada ya constan como cumplidas por la #58. Ampliarlo a A1 y a una evaluación cambiaría su alcance, y el propio contrato dice que un cambio de alcance exige un contrato revisado y una decisión interactiva. Se propone un candidato **EC-05 «H1, comparación determinista»** (EC-04 ya es G2 MCP stdio), escrito aquí solo como propuesta y que no queda registrado en `docs/contracts/cycles.md`:

- **Entrada:** G1 cerrado (cumplido), A1 implementado y aprobado, este prerregistro congelado con sus decisiones, hashes del generador, de los fixtures y del oráculo publicados, evaluador distinto del implementador de C.
- **Alcance:** una rama, fixtures sintéticos, ejecución local de los dos brazos y del puntuador. Cero llamadas de pago, cero egreso, sin red tras el aprovisionamiento, sin modelo, sin datos privados.
- **Límites:** una tarea activa, hasta cuatro horas de trabajo por ciclo; el cómputo es de segundos a minutos.
- **Salidas:** recuentos por escenario y familia, `b` y `c`, intervalos, M1 a M4, hashes, versiones y comandos, y un recibo de ejecución con el resultado (prometedor, negativo, inconcluso), conservando los fallos y los empates.
- **Parada y reversión:** la de EC-02 (alcance incompleto, fuga de acceso, dependencia fuera del grant, tiempo) más cualquier cambio de datos, oráculo o evaluador tras ver una salida. Se cierra o revierte la PR y se conserva la evidencia.

Alternativa descartada por ahora: ejecutarlo dentro de EC-03 (cualificación de la versión). Tiene su propio diseño de 72 pares y su propia entrada, y mezclarlos confundiría el piloto con la puerta R6.

**Decisiones que se piden a la operadora (para congelar).**

| ID | Decisión | Recomendación |
|---|---|---|
| D1 | ¿Se aprueba este diseño (brazos, métricas, familias, vetos) como prerregistro de H1? | Sí, tras responder D2 a D5 |
| D2 | ¿Basta mejorar una de las dos medidas (corrección o esfuerzo) para recomendar adopción? Es el punto abierto de A1 | No decidir por defecto: que lo fije la operadora antes de congelar. Mientras tanto, «prometedor con intercambio» no recomienda adopción |
| D3 | ¿Se confirma el umbral del 25 % de reducción de M4, o se propone otro? | Confirmar o cambiar; no hay base empírica para ninguna cifra |
| D4 | ¿Se adopta la lectura estricta de «al menos 10 puntos» (potencia cercana a 0,52) o la de diseño? | Mantener la estricta por fidelidad al protocolo y declarar su techo; la de diseño daría un criterio más generoso |
| D5 | ¿Se acepta tamaño 168, semilla de holdout `20261208` y semilla de repetición `20261209`? | Sí; generar escenarios no cuesta atención humana |
| D6 | ¿Se solicita un EC-05 nuevo cuando A1 esté implementado (G1 ya está cerrado)? | Sí, en vez de ampliar EC-02 |

Hasta que respondan, este documento queda en borrador y no hay nada que ejecutar.

## 11. Estado de cada afirmación

- **Calculado:** las potencias de 168 pares citadas en la sección 7 (0,801, 0,920, 1,000 en diseño; en torno a 0,52 en lectura estricta) y el límite `1,77 %` de cero eventos en 168. Se obtuvieron con las funciones exportadas de `scripts/power_v01.ts` y con la fórmula exacta; este documento no añade una tabla verificada por test.
- **Inferido:** que la discordancia con B perfectamente marcado sea cercana a cero, y que el resultado se decida por el esfuerzo.
- **Supuesto:** el 25 %, la tasa 0,2 de la sensibilidad, los rangos por familia, la elección del baseline estructurado y que M4 sirva de proxy.
- **Fuera de este documento:** nada de lo descrito está implementado ni ejecutado.
