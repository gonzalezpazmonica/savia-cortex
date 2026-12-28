**Retiradas que llegan: 0** (en ninguna respuesta de ningún mundo; la nota vigente sobre lo mismo siempre se pudo obtener).

# Limpieza, fase 0: resultados

Medida descrita en [PREREGISTRO.md](PREREGISTRO.md). 60 mundos inventados, sin modelo y sin gastar tokens. Semilla
20261228. Todo en `resultados.json`.

## En llano

- **No se queda por debajo del 10 %.** Sin limpiar, la nota que sobra llega como vigente siempre que se busca (`find` y
  `search`), en los tres tamaños. Al empezar la sesión llega el 100 % de las veces con 50 notas, el 77,5 % con 150 y el
  22,9 % con 400. Limpio, 0 en todas las vías. Por clase de caso, lo único por debajo del 10 % son las copias al
  empezar con 400 notas (9,4 %).
- **En las búsquedas el 100 % sale de cómo está hecha la medida:** las dos notas hablan de lo mismo y Cortex no tiene con
  qué distinguirlas, así que entrega las dos. Lo que la medida aporta es que nada en las lecturas de hoy lo evita.
- **La cifra baja del arranque grande no es mejora.** Con 400 notas no caben: falta el 68,8 % de las buenas sin limpiar y
  el 66,3 % limpio. El recorte deja fuera notas sin saber cuáles sobran, y en el 14,8 % de los casos llega la vieja sin la
  buena.
- Con 150 notas, limpiar baja además lo que falta al empezar (de 16,4 % a 7,8 %) en los 20 mundos.
- Las copias ocupan poco del arranque (como mucho un 4,1 %), y eso depende de cuántas copias se han puesto en los datos.

## Qué sugiere, sin decidir

Cuando el desorden existe, llega al asistente, así que la medida no da motivo para dejar la idea. No dice cuánto
desorden hay en una memoria de verdad, que es lo que más pesa; ni si el asistente responde mal al recibir las dos notas.
Con memorias grandes, el recorte del arranque parece un problema mayor que las copias.

## La vieja y la buena

Media de 20 mundos ± intervalo del 95 %, en tanto por ciento.

| Notas | Vía | Vieja como vigente, sin limpiar | Limpio | Falta la buena, sin limpiar | Limpio |
|---|---|---|---|---|---|
| 50 | start | 100,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 |
| 50 | find | 100,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 |
| 50 | search | 100,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 |
| 150 | start | 77,5 ± 3,1 | 0,0 ± 0,0 | 16,4 ± 2,2 | 7,8 ± 1,5 |
| 150 | find | 100,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 |
| 150 | search | 100,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 |
| 400 | start | 22,9 ± 2,4 | 0,0 ± 0,0 | 68,8 ± 1,4 | 66,3 ± 1,6 |
| 400 | find | 100,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 |
| 400 | search | 100,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 | 0,0 ± 0,0 |

Mundos en que limpiar mejora «vieja como vigente»: 20 de 20 en cada tamaño y vía. En «falta la buena» solo cambia en el
arranque: mejora en 20 de 20 con 150 notas y en 19 de 20 con 400 (empeora en 1).

## Por clase de caso, sin limpiar

| Notas | Vía | Superada | Borrador o sugerencia | Copia | Vieja sin la buena | Vieja por delante de la buena |
|---|---|---|---|---|---|---|
| 50 | start | 100,0 ± 0,0 | 100,0 ± 0,0 | 100,0 ± 0,0 | 0,0 ± 0,0 | — |
| 50 | find | 100,0 ± 0,0 | 100,0 ± 0,0 | 100,0 ± 0,0 | — | 32,5 ± 3,1 |
| 50 | search | 100,0 ± 0,0 | 100,0 ± 0,0 | 100,0 ± 0,0 | — | 33,3 ± 0,0 |
| 150 | start | 83,3 ± 6,2 | 82,5 ± 7,8 | 66,7 ± 5,7 | 10,8 ± 3,5 | — |
| 150 | find | 100,0 ± 0,0 | 100,0 ± 0,0 | 100,0 ± 0,0 | — | 33,6 ± 0,6 |
| 150 | search | 100,0 ± 0,0 | 100,0 ± 0,0 | 100,0 ± 0,0 | — | 33,3 ± 0,0 |
| 400 | start | 30,9 ± 5,9 | 28,4 ± 4,2 | 9,4 ± 3,2 | 14,8 ± 2,5 | — |
| 400 | find | 100,0 ± 0,0 | 100,0 ± 0,0 | 100,0 ± 0,0 | — | 32,9 ± 0,8 |
| 400 | search | 100,0 ± 0,0 | 100,0 ± 0,0 | 100,0 ± 0,0 | — | 33,3 ± 0,0 |

| Notas | Sitio del arranque en copias, sin limpiar | Limpio |
|---|---|---|
| 50 | 4,1 ± 0,0 | 0,0 ± 0,0 |
| 150 | 3,4 ± 0,3 | 0,0 ± 0,0 |
| 400 | 1,3 ± 0,4 | 0,0 ± 0,0 |

## Los lectores tontos

Los once quedan entre 49,3 % y 54,2 % (margen: 40 a 60), sobre 1920 pares para «¿chocan?» y 960 para «¿cuál
vale?».

La primera tanda de datos **no** pasó: «parecido con la pregunta» acertaba el 38,1 %, porque cada palabra de estado
(«Borrador», «Propuesta», «Sugerencia») compartía distintas letras con la pregunta. No se midió nada con ella. Se
corrigieron los datos, con las mismas dos palabras en orden inverso («Acordado, no propuesto» / «Propuesto, no
acordado»); los lectores y el margen son los que se subieron antes que cualquier dato.

## Límites

- Datos inventados, con un desorden puesto a propósito y en proporción elegida: de cada 14 notas de caso, 3 sobran.
- Las notas, las preguntas y los lectores los ha escrito la misma autora, en ficheros separados. El diseño pedía otra
  persona u otro modelo para los lectores.
- Notas de dos o tres frases cortas. Con notas largas caben menos al empezar y las cifras del arranque cambian.
- Un solo ajuste de arranque (32 KiB, `rule` y `decision`) y 10 resultados por búsqueda. No se pide el resto del arranque.
- «Limpio» es retirar lo que sobra. Apartar y recuperar todavía no existe.
- Se cuenta lo que se entrega, no lo que un asistente hace con ello. Un borrador dice en su texto que no está acordado.
- El reloj es simulado: cada nota consta guardada el día en que se observó.

## Repetirlo

```
node --experimental-strip-types research/prototypes/limpieza-fase0/medir.ts
```

O los tres tamaños a la vez, con `--size 50`, `--size 150` y `--size 400`, y después `--join`. Dos pasadas dan el mismo
fichero. Con la máquina muy cargada las tres a la vez tardaron unos tres minutos y medio (dos de procesador).
