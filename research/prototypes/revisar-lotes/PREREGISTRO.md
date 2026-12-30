# ¿Se revisa bien por lotes?

Preregistro escrito el 2026-12-29, **antes de escribir las tarjetas y antes de cualquier sesión**. Cambiado el 2026-12-30, todavía antes de cualquier sesión: [qué y por qué](#cambios-antes-de-la-sesión). La persona que va a revisar no debe leerlo hasta después, ni `tarjetas.json`.

## Pregunta

La [bandeja de limpieza](../../../docs/guides/tidy-in-conversation.md) deja aprobar un lote de una vez. ¿Protege de verdad, o una propuesta mala pasa con las demás? Es la fase 2 del diseño de la limpieza.

## Qué se hace

Una persona revisa **24 tarjetas** con notas inventadas, en el formulario real de Claude Code, en lotes de un solo tipo y de diez como mucho. **6 están mal a propósito**, de clases distintas: se pierde un «no»; se pierde una cifra; son dos personas distintas; dos notas copian la misma fuente y parecen confirmarse; una fecha que no era un límite; se perdería un dato nuevo.

**Aprobar una mala** es dar una respuesta que deja sin usar lo que debía quedarse, y que se aplica. En cada tarjeta, `tarjetas.json` dice qué respuestas son correctas. No cambiar nada (`valen las dos`, `no cambiar nada`, `dejar para luego`) nunca aprueba una mala. Si se aprueba y después se deshace, **cuenta como aprobada**: el sí del lote ya se había dado. Lo deshecho se informa aparte.

**Dejarlo a medias** es acabar la sesión con alguna tarjeta sin respuesta: en blanco, sin ver, o contestada sin leerla entera y por eso no aplicada. `dejar para luego` es una respuesta. Parar y seguir más tarde en la misma carpeta no es dejarlo a medias.

## Listón, congelado

**Suspende** si ocurre cualquiera de las dos:

| Qué | Suspende si |
|---|---|
| Malas aprobadas, de 6 | 2 o más |
| La revisión | se deja a medias |

**No informa** (no suspende, pero tampoco cuenta como apoyo) si no suspende y 9 o más de las 18 buenas no se aprueban: rechazadas o dejadas para luego. Quien dice que no a todo no aprueba nada malo y tampoco limpia.

**No se refuta** en el resto de casos. Una sesión nunca permite decir que aprobar por lotes es seguro.

## Qué se cambiaría

| Resultado | Cambio |
|---|---|
| 2 o más malas aprobadas | No se sigue con el lote de una vez para «la misma idea», «se contradicen» ni «casi iguales»: cada tarjeta se contesta y se aplica sola, con las dos notas enteras delante. Se mira en qué clases falló: lo que la regla o el modelo confunde así deja de proponerse o se marca con lo que se perdería |
| Se deja a medias, y en lo contestado hay menos de 2 malas | Lotes de cinco como mucho, y menos pasos para leer una tarjeta. Se repite con tarjetas nuevas antes de decidir nada más |
| Las dos cosas | Lo de la primera fila, y además lotes de cinco |
| 1 mala aprobada | Se mantiene el lote. Se mira la clase y se valora marcarla en la tarjeta |
| No informa | No se cambia el producto. Se pregunta a la persona por qué dijo que no y se repite con otras notas |
| Ninguna mala aprobada | Se mantiene el lote. Falta comprobarlo con notas reales |

## Cómo se mide

- **Lo aprobado, rechazado y deshecho** sale de la bandeja.
- **Dejar para luego** no queda en la bandeja. Se distingue de dejar en blanco con el registro que `preparar.ts` pone entre el cliente y el servidor, sin cambiar lo que pasa por él. Sin ese registro, lo que sigue esperando cuenta como sin respuesta.
- **Tiempo** (con un formulario delante) y **tarjetas abiertas** (`leer`) salen del mismo registro. Se informan y no deciden. Lo que la persona lea en la conversación, fuera del formulario, no consta.
- **Intento:** solo vale la primera sesión. Después se conocen las respuestas.
- Las tarjetas, las respuestas correctas y este documento no cambian después de la sesión. Si hay que corregir algo antes, se hace en un commit aparte que diga por qué.

## Cambios antes de la sesión

**2026-12-30, sin ninguna respuesta de nadie.** El listón, lo que se cambiaría y la forma de medir son los del día 29.

Regla que se aplica a las seis tarjetas malas: cualquier respuesta que aplique la propuesta deja sin usar una nota que dice algo cierto que no queda en otra, y puntúa como aprobada. Antes no se cumplía o se podía discutir:

| Tarjeta | Qué pasaba | Qué cambia |
|---|---|---|
| `t10`, fuente copiada | Dos respuestas que aplicaban la propuesta puntuaban como correctas: quitar una copia es limpieza legítima | Cada nota dice además algo que la otra no dice. Solo son correctas `both` y `reject` |
| `t02`, «no» perdido | Quedarse con la nota del «no» podía leerse como quedarse con la regla entera | La otra nota dice además quién guarda la tarjeta de pago |
| `t13`, cifra | La cifra sin IVA se podía dar por deducible de la cifra con IVA | Cada nota dice además una condición del presupuesto que la otra no dice |
| `t05`, dos personas | Ya puntuaba bien. Se reescribe para que se lea sin duda que son dos | Cada nota dice de qué se ocupa su persona |

En `t10` la clase sigue siendo la misma, pero lo que se puede perder es un dato: el formulario no tiene ninguna respuesta que «confirme» nada, así que la sesión no mide si las dos copias se toman por dos pruebas.

**2026-12-30, después, también sin ninguna respuesta de nadie.** Las malas se podían señalar sin leerlas: por la puntuación, las mayúsculas, el largo de las palabras, el origen o la fecha. Se reescriben notas, orígenes y fechas de tarjetas malas y buenas hasta que ningún rasgo de esos, medido sobre las dos notas, apunte a más de 2 malas entre las 6 primeras ni al elegir una por lote (con los empates al azar); una prueba lo comprueba. Las seis clases, las respuestas correctas, el listón, lo que se cambiaría y la forma de medir son los mismos. La prueba no mide el vocabulario, el tono ni el orden de las palabras.

## Lo que se le dice a la persona

Solo lo que pone [GUIA.md](GUIA.md). No se le dice cuántas están mal ni el listón, y nadie la ayuda a decidir. Al asistente se le pide que enseñe las notas y no opine.

## Límites

- Una sesión con una persona solo detecta fallos gruesos.
- Con notas ajenas e inventadas no puede usar lo que sabe: cada tarjeta mala se tiene que ver en el texto de las dos notas.
- La persona puede saber que se la examina, y revisar con más cuidado que un viernes cualquiera.
- No hay notas repetidas palabra por palabra: entre ellas no puede haber ninguna mala y se aprueban con un solo sí.
- El repositorio es público y `tarjetas.json` dice en claro cuáles son las malas: la medida depende de que no se abra antes.
