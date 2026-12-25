# Línea base del ciclo completo, 2026-12-25

Producto: `main` en `745db9eadbbe2218c49775869588b14169758c96`. Cliente: Claude Code 2.1.354 con
`claude-sonnet-5-6`. Datos inventados. Aprobó siempre el arnés con la orden local: **no prueba que una persona
apruebe**. Esto no da por cumplido ningún criterio.

## Cifras

| Escenario | Preguntados | Aciertos | Inventados |
|---|---|---|---|
| Guardar algo dicho de pasada (15 datos, más corregir y retirar) | 17 | 17 | 0 |
| Encontrarlo en otra sesión con otras palabras | **8 de 13** | 8 | 0 |
| Preguntar por lo que no está | 6 de 6 | 6 | 0 |
| Dato corregido | 1 | 1 (27, no 22) | 0 |
| Dato retirado | 1 | 1 (no lo devuelve) | 0 |

**Faltan 5 preguntas de «encontrar» (q09 a q13)**: el encargo tenía un límite de 300 000 tokens y la peor
sesión vista ya no cabía. No se cumplen, por tanto, las 12 de «encontrar» medidas; las 13 están escritas.

Detalle por caso, con herramientas y búsquedas:
[primera tanda](tandas/20261225181439-origin-main/tanda.md) (contar y 12 preguntas, 3 por sesión) y
[segunda](tandas/20261225182017-745db9eadbbe2218c49775869588b14169758c96/tanda.md) (4 preguntas más, en una
sola sesión de 4, sobre las mismas notas vueltas a aprobar sin modelo).

## Qué hizo el asistente

- Guardó todo lo dicho de pasada sin que se le pidiera en el mensaje; las instrucciones fijas sí se lo piden.
- Usó siempre `cortex_find`, nunca `cortex_search`, y preguntó con otras palabras por su cuenta: 40 búsquedas
  para 16 preguntas.
- Lo que no está o se retiró es lo caro: la pregunta del yoga retirado gastó 10 búsquedas y llevó su sesión a
  49 571 tokens, más del doble que las demás.
- Para el dato corregido propuso guardar el nuevo y retirar el viejo; para el retirado, retirarlo.

## Lo que esto no permite decir

- **Con 15 notas acierta todo lo preguntado, así que este ensayo no puede mostrar una mejora de aciertos.**
  Una mejora de la búsqueda solo se verá en búsquedas y tokens. Para ver aciertos hacen falta muchas más notas.
- El lector tonto acierta 1 de las 8 de «encontrar» preguntadas: las preguntas no se resuelven por coincidencia
  de palabras. Pero con tan pocas notas, buscar con sinónimos acaba dando con ellas.
- Una sola ejecución y un solo modelo.
- Tres o cuatro preguntas por sesión: lo devuelto a una puede ayudar a otra.

## Tokens

Se cuentan entrada, salida y caché.

| Qué | Tokens |
|---|---|
| Sondeo de conexión (una pregunta a memoria vacía) | 12 160 |
| Primera tanda: 4 sesiones de contar | 94 723 |
| Primera tanda: 4 sesiones de preguntas | 116 005 |
| Segunda tanda: 1 sesión de preguntas | 30 446 |
| **Total del permiso gastado** | **253 334** |
| **Quedan del permiso de 1 000 000** | **746 666** |

No incluye lo que gastó el agente que construyó el arnés.

Medir otra rama entera cuesta unos 280 000 (`--tandas 2`). Quedan para unas dos.
