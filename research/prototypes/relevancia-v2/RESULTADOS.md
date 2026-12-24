# Relevancia v2: resultados (2026-12-24)

Experimento del [preregistro](PREREGISTRO.md), sobre datos inventados. **No acredita ninguna aceptación.** Se repite con `node --experimental-strip-types research/prototypes/relevancia-v2/experimento.ts` (Node 22.23.2). La réplica dio lo mismo que `find` en 50 de 50 preguntas de cada partición.

La reserva se ejecutó más de una vez, aunque el preregistro decía una: tras ver los resultados se añadió al guion la mirada posterior y se volvió a ejecutar entero, reserva incluida; se repitió además en la revisión y al unir la base SC-009 corregida. Las particiones no cambiaron entre los dos commits, las repeticiones posteriores dieron las cifras de la tabla y no se cambió ningún veredicto.

## Tabla

| Partición | Variante | Sinónimo /20 | Mismas /10 | Trampa /5 | Aciertos /35 | Sin respuesta calladas /15 | Calladas con respuesta /35 |
|---|---|---|---|---|---|---|---|
| diseño | nada | 0 | 10 | 5 | 15 | 3 | 12 |
| diseño | A, sinónimos | 17 | 10 | 5 | 32 | 3 | 0 |
| diseño | B, callarse (τ = 0) | 0 | 10 | 5 | 15 | 3 | 12 |
| diseño | A+B (τ = 0) | 17 | 10 | 5 | 32 | 3 | 0 |
| **reserva** | **nada** | **1** | **10** | **3** | **14** | **5** | **18** |
| **reserva** | **A** | **2** | **10** | **4** | **16** | **4** | **16** |
| **reserva** | **B (τ = 0)** | **1** | **10** | **3** | **14** | **5** | **18** |
| **reserva** | **A+B** | **2** | **10** | **4** | **16** | **4** | **16** |

## Veredicto según el preregistro

| Idea | Veredicto |
|---|---|
| A, mecanismo | **Sobrevive**: gana 17 de 20 en diseño (pedía 4) |
| A, lista precargada | **Abandonada**: gana 1 de 20 en reserva (pedía 3) |
| B, callarse | **Abandonada**: la regla de elección en diseño dio τ = 0 |
| A+B | **Abandonada** |

## Lo que salió mal

- **La lista no anticipa las palabras de otra persona.** Con 80 grupos, ensanchó muchas preguntas de reserva y rescató dos (una de ellas, trampa). El 17 de 20 de diseño está inflado: la lista y esas preguntas las escribí juntas.
- **El preregistro tenía un límite imposible.** «Callar como mucho 3 de las 35 con respuesta» cuenta todo lo callado, y sin cambiar nada ya se callan 12 y 18. Para B sola ningún τ lo cumplía, ni siquiera 0; el guion cayó en 0, el primero de la lista, cosa que el preregistro no decía. Debí limitar solo lo que B **añade**. El veredicto no se cambia a posteriori.
- **Sin sinónimos, la búsqueda falla casi todo lo que se pregunta con otras palabras:** 0 de 20 y 1 de 20.
- **En inglés sobre notas en español:** 0 de 4 en reserva, con y sin lista.
- **A baja en uno** las preguntas sin respuesta calladas en reserva (de 5 a 4).

## Mirada posterior a B (no preregistrada, no decide nada)

Aciertos perdidos: ninguno en las filas de la tabla.

| τ | diseño: sin respuesta calladas /15 | reserva, sin lista | reserva, con lista |
|---|---|---|---|
| 0 (hoy) | 3 | 5 | 4 |
| 0,05 | 11 | 7 | 6 |
| 0,15 | 15 | 8 | 6 |
| 0,30 | 15 | 8 | 7 |

Parece prometedor, pero **no me lo creo todavía**: el relleno usa muy pocas palabras, así que sus secciones puntúan casi igual entre sí y el margen de una pregunta sin respuesta sale artificialmente pequeño. En diseño, además, callarse con lista hace perder aciertos (3 con τ = 0,05). En reserva, con lista, solo calla 2 o 3 más que sin τ. Para saber algo haría falta un preregistro nuevo sobre texto real no visto.

## Qué no se midió

El corpus real y las 100 preguntas anteriores; una lista que la persona vaya llenando con sus propios fallos; tiempos; una persona usando las escenas.
