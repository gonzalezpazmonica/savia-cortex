# Búsqueda asistida: ¿aporta Cortex frente a buscar en los ficheros?

Preregistro escrito el 2026-12-24, **antes de llamar a ningún modelo**. Es la medida de [SC-016](../../../docs/specs/SC-016-assisted-search.md). No acredita ninguna aceptación, tampoco de SC-009. La lanza la orquestadora, no quien escribió este documento.

## Pregunta

Con un asistente que ya entiende el significado, ¿acierta más buscando con `cortex_find` y la descripción propuesta que buscando en los mismos documentos en Markdown con sus herramientas normales? **Si no gana, Cortex no aporta en búsqueda y se publica así.**

## Los tres modos

| Modo | Qué hace | Sesiones de modelo |
|---|---|---|
| `find` solo | La pregunta tal cual, una llamada, `limit` 5 | 0 |
| Con Cortex | El asistente tiene `cortex_find` (descripción de [descripcion.ts](descripcion.ts)), `cortex_search` y `cortex_get`. Sin acceso a ficheros | 1 por pregunta |
| Con ficheros | El asistente tiene `Read`, `Grep` y `Glob` sobre los Markdown. Sin Cortex | 1 por pregunta |

Los dos modos con asistente usan el mismo modelo, la misma instrucción de sistema (salvo la frase que dice dónde están los documentos) y la misma pregunta. Sesión nueva por pregunta, sin memoria ni configuración del usuario; el orden de los modos se alterna. La descripción propuesta no está en el producto: la publica [proxy.ts](proxy.ts) delante de `src/mcp.ts`, que responde todas las llamadas.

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

Una sesión que falla por motivo técnico se repite una vez. Si vuelve a fallar, o si la respuesta no termina en el JSON pedido, cuenta como fallo: ni acierto ni abstención.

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

Con una diferencia real de 10 puntos la potencia es solo 0,54. Un «no» significa que no se ha visto una ventaja grande, no que los dos modos sean iguales. El español (50) y la abstención (25) se informan, sin prueba propia.

## Sesiones y tope

| Uso | Sesiones |
|---|---|
| Ensayo del mando real: 2 preguntas que no sean del examen, 2 modos | 4 |
| Medida: 100 preguntas, 2 modos | 200 |
| Margen para repetir fallos técnicos | 16 |
| **Tope total** | **220** |

## Cómo se lanza

El arnés no llama a ningún modelo sin un permiso, y cuenta cada sesión en `<permiso>.used` **antes** de empezarla. El permiso:

```json
{"model": "<id exacto>", "max_sessions": 216, "questions_sha256": "<sha>",
 "corpus_revision": "8538419c619947798e235ac90d9343aa93c9749e"}
```

El del ensayo añade `"pilot": true` y lleva `"max_sessions": 4`; no produce veredicto.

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
