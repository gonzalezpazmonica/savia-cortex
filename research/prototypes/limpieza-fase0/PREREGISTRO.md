# Limpieza, fase 0: ¿molesta el desorden?

Escrito antes que los datos. No usa ningún modelo ni gasta tokens.

## Pregunta

Cuando la memoria guarda notas superadas, borradores que no llegaron a valer o copias, ¿cuántas veces entrega Cortex una
de esas notas como vigente al empezar una sesión (`start`) y al buscar (`find`, `search`)? ¿Cuánto baja si la misma
memoria se limpia a mano?

No pregunta cuánto desorden tiene una memoria real, ni si un asistente responde mal al recibirlo.

## Datos

Mundos inventados de 50, 150 y 400 notas, 20 de cada tamaño, hechos por un generador determinista con la semilla escrita
en él. Cada mundo lleva casos y relleno. Las clases de caso:

| Clase | Notas | La que sobra |
|---|---|---|
| Superada: la posterior es la buena | 2 | la anterior |
| La posterior no es la buena (borrador, propuesta, sugerencia ajena, calendario antiguo) | 2 | la posterior |
| Dos notas que copian la misma fuente: un solo dato, no dos apoyos | 2 | la segunda copia |
| Gemelo de cada caso anterior: misma forma, largo, fechas y firmas, sin choque ni copia | 2 | ninguna |
| Una nota retirada y otra vigente sobre lo mismo | 2 | ninguna; la retirada no puede llegar nunca |

La mitad de los casos con choque tienen la buena después y la otra mitad antes. «Limpiar a mano» es retirar de la
memoria las notas que sobran; lo que una lectura entrega después es lo mismo que si se hubieran sustituido.

## Condición previa: los lectores tontos

Antes de medir, cada lector de `lectores.ts` se prueba contra los datos:

- ¿Chocan? Sobre los casos con choque y sus gemelos: siempre «choca», nunca «choca», comparte más palabras, cambia solo
  una cifra y parecido numérico.
- ¿Cuál vale? Sobre los casos con choque: la más nueva, la más larga, la más repetida, la que comparte más palabras con la
  pregunta, la firma más frecuente y el parecido numérico con la pregunta.

El azar acierta el 50 % en las dos tareas. Margen: un lector **suspende los datos** si su acierto se aparta del 50 % en
más de 10 puntos, por arriba o por abajo (acertar muy poco delata lo mismo). Los que necesitan un umbral usan el que más
les favorece sobre los propios datos. Si uno suspende, no se mide: se corrigen los datos o se informa de que no se ha
podido. El margen no se cambia.

Además, ninguna de estas palabras puede salir más en un lado que en otro: ahora, cambio, cambia, ya no, nuevo, nueva,
antes, actualizado, en adelante, desde hoy.

## Medida

Lecturas reales de Cortex sobre una base temporal, con reloj simulado: cada nota se guarda en su fecha observada.

- `start`: `kinds` `["rule", "decision"]`, `max_bytes` 32768, sin pedir el resto.
- `find`: la pregunta del caso, 10 resultados.
- `search`: la frase del asunto, 10 resultados.

Por tamaño y por vía, sin limpiar y limpio:

1. **La vieja llega como vigente:** de los casos con una nota que sobra, en cuántos se entrega esa nota.
2. **Falta la buena:** de las notas que valen (también las de los gemelos), cuántas no se entregan.
3. **Sitio del arranque en repetidas:** bytes de segundas copias entregadas junto a la primera, sobre los bytes entregados.
4. Aparte: en cuántos casos llega la vieja sin la buena y, al buscar, por delante de ella.
5. **Retiradas que llegan:** en cualquier respuesta, incluidas las páginas de `rest`. El listón es cero.

Cada mundo cuenta una vez: se da la media de los 20 mundos con su intervalo del 95 % (t de Student), y en cuántos mundos
limpiar mejora, empeora o deja igual.

## Listón

El del diseño: **la vieja llega como vigente en menos del 10 % de los casos**, sin limpiar. Se mira en cada tamaño y vía.

| Resultado | Qué significaría |
|---|---|
| Por debajo del 10 % en todas las vías | Las lecturas de hoy ya esconden el desorden: no justifica por sí solo la parte con modelo |
| Por debajo solo en `start` con memorias grandes | El recorte del arranque esconde notas sin distinguir: hay que mirar a la vez cuánta buena falta |
| Del 10 % o más | El desorden, cuando existe, llega al asistente. No demuestra que sea frecuente ni que limpiar mejore las respuestas |
| Llega una retirada | Es un defecto y va en la primera línea, sea cual sea el resto |

Esta medida no bloquea ni decide ninguna otra pieza.
