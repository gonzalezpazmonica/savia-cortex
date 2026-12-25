# Búsqueda asistida: ¿aporta Cortex frente a buscar en los ficheros?

Preregistro escrito el 2026-12-24, **antes de llamar a ningún modelo**. Es la medida de [SC-016](../../../docs/specs/SC-016-assisted-search.md). No acredita ninguna aceptación, tampoco de SC-009. La lanza la orquestadora, no quien escribió este documento.

Cambiado el mismo día, tras una revisión independiente y también antes de llamar a ningún modelo: permiso de EC-03 con topes de consumo, parada tras tres pares fallidos, recuento en `--out`, qué es terminar en el JSON, mismo consejo a los dos modos y el supuesto de la potencia. La muestra, las medidas y la regla de decisión no cambian.

## Pregunta

Con un asistente que ya entiende el significado, ¿acierta más buscando con `cortex_find` y la descripción propuesta que buscando en los mismos documentos en Markdown con sus herramientas normales? **Si no gana, Cortex no aporta en búsqueda y se publica así.**

## Los tres modos

| Modo | Qué hace | Sesiones de modelo |
|---|---|---|
| `find` solo | La pregunta tal cual, una llamada, `limit` 5 | 0 |
| Con Cortex | El asistente tiene `cortex_find` (descripción de [descripcion.ts](descripcion.ts)), `cortex_search` y `cortex_get`. Sin acceso a ficheros | 1 por pregunta |
| Con ficheros | El asistente tiene `Read`, `Grep` y `Glob` sobre los Markdown. Sin Cortex | 1 por pregunta |

Los dos modos con asistente usan el mismo modelo, la misma instrucción de sistema (salvo la frase que dice dónde están los documentos) y la misma pregunta. Esa instrucción lleva el mismo consejo de estrategia para los dos: hasta seis búsquedas, otras palabras, el otro idioma y leer antes de responder. Sesión nueva por pregunta, sin memoria ni configuración del usuario; el orden de los modos se alterna. La descripción propuesta no está en el producto: la publica [proxy.ts](proxy.ts) delante de `src/mcp.ts`, que responde todas las llamadas.

## Datos

- **Corpus público:** `docs/rules/domain` y `docs/decisions` del repositorio público de Savia en `8538419c619947798e235ac90d9343aa93c9749e` (338 documentos; en Cortex, un registro por sección, 4002, con la ruta como `source_ref`).
- **Preguntas nuevas, escritas por otra persona**, no por un agente, que no haya visto `src/`, las specs SC-009, SC-015 y SC-016, este documento ni las preguntas anteriores. Puede leer el corpus. Anota para cada una los documentos que la responden; las que no tienen respuesta las comprueba buscando en el corpus.
- **Formato:** una línea JSON por pregunta, `{"id","idioma":"es"|"en","pregunta","esperados":[rutas]}`; `esperados` vacío si no hay respuesta.
- El fichero y su SHA-256 se confirman **y se suben** antes de la primera sesión.

## Medidas

De cada pregunta, el asistente termina con hasta cinco rutas o con «nada responde».

| Medida | Definición |
|---|---|
| Acierto | Con respuesta: alguna ruta aceptada entre las cinco |
| Español | El acierto de las preguntas en español |
| Abstención correcta | Sin respuesta: dice que nada responde |
| Abstención indebida | Con respuesta: dice que nada responde |
| Llamadas | Usos de herramienta por pregunta (mediana y máximo) |
| Texto leído | Bytes UTF-8 de los resultados de herramienta (mediana y total) |

Una sesión que falla por motivo técnico se repite una vez. Si vuelve a fallar, o si la respuesta no termina en el JSON pedido, cuenta como fallo: ni acierto ni abstención. «Termina» es que la última línea sea ese JSON; solo se perdonan líneas en blanco, comillas invertidas alrededor y la marca que cierra un bloque de código.

Una sesión que muere antes de listar sus herramientas no se puede comprobar: el arnés **se detiene** sin anotar el par. Al reanudar, ese par recibe intentos de más; la sesión gastada sigue contada en los topes.

Si **tres pares seguidos** (pregunta y modo) fallan por motivo técnico en sus dos intentos, lo probable es un límite de uso agotado: el arnés para **sin anotar** esos tres pares y lo dice en `report.json` (`"stopped": "failures"`). Al reanudar se vuelven a lanzar, así que esos pares reciben más de dos intentos; las seis sesiones ya gastadas siguen contadas en los topes.

## Regla de decisión

**«Cortex aporta»** solo si se cumplen las tres, comparando con el modo de ficheros:

1. Gana en acierto: McNemar exacto de una cola sobre las preguntas con respuesta, p < 0,05.
2. La abstención correcta no queda más de 2 por debajo (de 25).
3. La abstención indebida no queda más de 4 por encima (de 75).

En cualquier otro caso: **«no se ha mostrado que Cortex aporte en búsqueda»**, y se escribe en SC-016 y en la guía. Empatar en acierto leyendo menos texto se informa como ahorro, pero no cambia el veredicto. Si fallan más del 5 % de las sesiones, o la ejecución no se completa, no hay veredicto.

Aparte: si el modo con Cortex no gana a `find` solo (misma prueba), la descripción propuesta se abandona. Los umbrales de SC-009 (70 %, español 60 %, abstención 60 %) se citan al lado de las cifras, sin aceptar nada.

## Muestra

**100 preguntas: 75 con respuesta (50 en español, 25 en inglés) y 25 sin ella.**

Cálculo: McNemar para pares, una cola, α = 0,05, potencia 0,80. Se quiere detectar una diferencia de 15 puntos con un 25 % de pares discordantes (Cortex solo acierta en el 20 %, los ficheros solo en el 5 %). La aproximación `n = (1,645·√0,25 + 0,842·√(0,25 − 0,15²))² / 0,15²` da 67; la prueba exacta, más estricta, tiene potencia 0,76 con 67 y **0,81 con 75** (función `power` de [arnes.ts](arnes.ts)).

Con una diferencia real de 10 puntos la potencia es solo 0,54 con un 20 % de pares discordantes (15 % y 5 %), y 0,46 con el 25 % (17,5 % y 7,5 %). Un «no» significa que no se ha visto una ventaja grande, no que los dos modos sean iguales. El español (50) y la abstención (25) se informan, sin prueba propia.

## Sesiones y tope

| Uso | Sesiones |
|---|---|
| Ensayo del mando real: 2 preguntas que no sean del examen, 2 modos | 4 |
| Medida: 100 preguntas, 2 modos | 200 |
| Margen para repetir fallos técnicos | 16 |
| **Tope total** | **220** |

## Consumo estimado y permiso

La medida es inferencia externa real: necesita **su propio permiso**, el de [EC-03](../../../docs/contracts/cycles.md#ec-03--release-qualification) (Entry), con proveedor, finalidad, plazo, tokens máximos, peticiones y moneda. Ni aprobar SC-016 ni fusionar esta rama lo dan. Salen de la máquina la instrucción, las preguntas y lo que el asistente lee del corpus público.

**Estimación por supuestos, sin medir nada:** el corpus son 1,38 MB en 338 documentos (mediana 3,6 KB, el mayor 39 KB). Se supone que una sesión gasta como mucho unas 20 peticiones y 250 000 tokens: 210 000 leídos de caché, 35 000 escritos en caché y 5 000 de salida. Con 220 sesiones son 55 000 000 tokens y 4400 peticiones. A los precios publicados el 2026-12-24 ([tarifas](https://platform.claude.com/docs/en/about-claude/pricing), USD por millón: Sonnet 5.6 2,50 / 0,10 / 10 y Opus 5.6 5 / 0,20 / 20, por escritura en caché, lectura y salida) salen unos 35 USD o 70 USD. Sin caché serían bastante más. El ensayo da las cifras reales: el permiso de la medida se escribe después de él.

## Cómo se lanza

El arnés no llama a ningún modelo sin un permiso. El de la medida, propuesto:

```json
{"provider": "<proveedor>", "purpose": "medida de SC-016 sobre el corpus público", "model": "<id exacto>",
 "expires": "<fecha y hora ISO, como mucho siete días después>", "max_sessions": 216,
 "max_tokens": 55000000, "max_requests": 4400, "currency": "USD", "max_cost": 100, "max_session_cost": 1,
 "questions_sha256": "<sha>", "corpus_revision": "8538419c619947798e235ac90d9343aa93c9749e"}
```

El del ensayo añade `"pilot": true` y lleva `"max_sessions": 4`, `"max_tokens": 1000000`, `"max_requests": 80`, `"max_cost": 4`; no produce veredicto.

Qué acota cada campo:

- `max_sessions` y `expires`: no empieza una sesión de más ni después de la fecha, y una sesión en marcha se corta al llegar la fecha o a los 10 minutos.
- `max_cost`: no empieza una sesión si no queda sitio para otra de `max_session_cost`, que se pasa a `claude` como `--max-budget-usd`. La cifra es la estimación que da `claude`, no la factura.
- `max_tokens` y `max_requests`: se cuentan al terminar cada sesión, así que **la última puede pasarlos**; después no empieza ninguna.
- Una sesión que no informa de su consumo se cuenta como su parte entera de los topes.

El arnés anota cada sesión **antes** de empezarla, y su consumo al terminar, en `<permiso>.used` y en `<out>/sessions.used`; vale la cifra mayor. Así una copia del permiso con otro nombre no estrena topes sobre la misma `--out`. **No impide** empezar de cero a quien copie el permiso y además use otra `--out`: el permiso lo respeta quien lanza.

```sh
node --experimental-strip-types research/prototypes/busqueda-asistida/arnes.ts \
  --corpus-repo <copia de savia> --revision 8538419c619947798e235ac90d9343aa93c9749e \
  --questions <preguntas.jsonl> --out <carpeta nueva> --permit <permiso.json> --claude <ruta de claude>
```

Con `--simulated` en lugar de `--permit` y `--claude` se ensaya sin modelo; sus cifras no dicen nada.

Antes de la medida: **el mando que arranca `claude` no se ha probado con un `claude` real**, solo con un sustituto. El ensayo debe confirmar que arranca, que las herramientas de cada sesión son las previstas (si no, el arnés se detiene) y que se leen llamadas y respuesta. Si hay que corregir el arnés, se dice, antes de la medida.

## Límites conocidos de antemano

- Una sola ejecución; el mismo asistente puede responder distinto otra vez.
- El modelo puede conocer el corpus público por su entrenamiento; pesa en los dos modos.
- Documentos técnicos de un proyecto, no notas personales.
- Buscar en ficheros solo sirve si las notas **son** ficheros: la medida no dice nada sobre retiradas, permisos ni procedencia, que Cortex hace y una carpeta no.
- Los dos modos pueden rozar el máximo y no distinguirse.
- El consejo de estrategia es común, pero la descripción de `cortex_find` añade lo suyo (que compara palabras, tres por llamada) y las herramientas de ficheros solo traen su descripción normal. La medida juzga Cortex **con** esa descripción: no separa cuánto pone cada cosa.

## Cambios antes de la primera sesión de la medida (2026-12-24)

- **Autoría de las preguntas.** Este documento pedía una persona, no un agente. La operadora decidió, al autorizar la medida, que las escribiera un agente de otro proveedor que no ha construido el buscador. Trabajó en cuatro lotes, cada uno con una cuarta parte de los documentos, con la orden de no mirar más que el corpus en su revisión. No se ha comprobado de forma independiente que no mirara nada más.
- **Preguntas:** [preguntas-20261224.jsonl](preguntas-20261224.jsonl), SHA-256 `de6ee1ae3f959fd9b6d74e606d20733c170bd17b96e12840629814f5efb73e2e`, mezcladas con semilla fija. Todas las que tienen respuesta aceptan un solo documento: si otro también respondiera, contaría como fallo en los dos modos.
- **Límite nuevo:** varias preguntas sin respuesta tratan temas lejanos al corpus y son fáciles de descartar. La abstención correcta saldrá alta en los dos modos y distinguirá poco.
- **Modelo:** `claude-sonnet-5-5` en los dos modos. **Permiso:** 216 sesiones y 4 de ensayo, hasta las 22:15 del mismo día.
- **Ensayo con `claude` real:** 4 sesiones, herramientas previstas en las dos ramas, sin corregir el arnés. Unos 26 000 tokens por sesión, muy por debajo de lo supuesto.
