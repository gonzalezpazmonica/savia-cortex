# Relevancia v2: sinónimos aprobados y callarse sin un primero claro

Preregistro escrito el 2026-12-24, **antes de ejecutar nada**. Es un experimento desechable para [SC-015](../../../docs/specs/SC-015-approved-synonyms-and-silence.md): no toca `src/`, no es producto y **no acredita ninguna aceptación**. Todos los datos son inventados.

## Las dos ideas

- **A, sinónimos.** Una lista pequeña de grupos de palabras equivalentes, en español e inglés ([sinonimos.json](sinonimos.json), versión 1). Amplía la pregunta; lo guardado no cambia.
- **B, callarse.** Si el primer documento no destaca sobre el segundo, no se ofrece respuesta.

## Cómo se implementa en el experimento

Réplica de `find` sobre una tabla FTS5 en memoria, con las reglas de términos, prefijo, suelo por documento y pesos de `src/relevance.ts`. Antes de medir se comprueba que, sin A ni B, devuelve lo mismo que `find` en todas las preguntas; si no, no se publica nada.

- **A:** cada término de la pregunta es un hueco. El hueco casa si casa el término o cualquier miembro de un grupo que lo active. Activa un grupo el término igual a un miembro o, con miembros de 5 caracteres o más, el que empieza por la raíz del miembro y difiere de él en 3 caracteres como mucho en longitud. El suelo sigue contando huecos: un grupo nunca cuenta dos veces.
- **B:** con `s` la puntuación bm25 (en positivo) de la mejor sección de cada `source_ref` que pasa el suelo, `margen = (s1 − s2) / s1`. Con un solo documento el margen es 1. Se calla si `margen < τ`.
- **τ** se elige solo en diseño, entre 0, 0,02, 0,05, 0,10, 0,15, 0,20, 0,30 y 0,50: el que más suma «sin respuesta calladas» y «con respuesta acertadas» callando como mucho el 10 % de las que tienen respuesta; en empate, el menor. Se elige aparte para B sola y para A+B.

## Particiones

| Fichero | Quién lo escribe | Contenido |
|---|---|---|
| [diseno.json](diseno.json) | quien implementa | 25 documentos, 50 preguntas |
| [reserva.json](reserva.json) | otro agente, sin ver la lista, el código ni este documento | otros conceptos, 50 preguntas |
| [ruido.ts](ruido.ts) | quien implementa | 1.200 secciones de relleno con palabras corrientes, semilla fija, comunes a las dos |

Cada partición: 20 preguntas con **sinónimo** (otra palabra u otro idioma que la nota), 10 con **las mismas** palabras, 15 **sin respuesta** y 5 **trampa** (una palabra con dos sentidos; solo un documento responde). Se fijan en un commit anterior a la primera ejecución.

La lista lleva palabras de los conceptos de diseño y vocabulario corriente de trabajo. Por eso **diseño mide el mecanismo** (¿sirve si la palabra está en la lista?) y **reserva mide la cobertura** (¿acierta una lista precargada con palabras que no ha visto?).

## Medidas

- **Acierto:** documento aceptado entre los cinco primeros y sin callarse.
- **Callada:** `nothing_relevant`, `no_searchable_terms` o el silencio de B.
- **Daño:** preguntas que acertaban sin el cambio y dejan de acertar.

## Cuándo se abandona cada idea

Reserva se ejecuta una vez. Si un fallo del guion obliga a repetir, se dice y se cuenta qué cambió.

| Idea | Se abandona si |
|---|---|
| A, mecanismo (diseño) | las preguntas con sinónimo no ganan al menos 4 aciertos de 20 |
| A, lista precargada (reserva) | las preguntas con sinónimo no ganan al menos 3 de 20; o las de «mismas palabras» pierden más de 1; o las trampa pierden más de 1; o las sin respuesta calladas bajan en más de 2 |
| B (reserva) | τ elegido es 0; o las sin respuesta calladas no suben al menos 3 de 15; o calla más de 3 de las 35 con respuesta; o los aciertos bajan en más de 2 |
| A+B (reserva) | alguna de las dos se abandona; o los aciertos quedan por debajo de no hacer nada; o calla más de 3 de las 35 con respuesta |

Abandonar «A, lista precargada» no abandona el mecanismo: deja abierta una lista que la persona va llenando con sus propios fallos, que estos datos **no pueden medir**.

## Límites conocidos de antemano

- Datos inventados, cortos y en número pequeño; una pregunta son 5 a 10 puntos.
- Quien implementa escribe diseño; la independencia de reserva es la de un agente del mismo modelo, no la de una persona.
- El ruido no imita la prosa real.
- No se mide sobre el corpus ni las 100 preguntas anteriores.
