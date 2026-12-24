# Apuesta B: maqueta para aprobar recuerdos

Preregistro escrito el 2026-12-24, **antes de cualquier sesión con una persona**. Es una maqueta, no producto: no toca Cortex, no guarda recuerdos y no implementa [SC-008](../../../docs/specs/SC-008-mcp-proposals.md). La hoja de ruta que define la apuesta está propuesta en la rama `agent/docs-20261224-digital-brain` (`docs/plans/digital-brain.md`, apuesta B).

## Cómo se usa

Abrir [index.html](index.html) en el navegador del móvil. Es un solo archivo, sin dependencias ni red (su política de contenido bloquea cualquier carga o envío). Las respuestas y los tiempos quedan en el almacenamiento de ese navegador; salen de él solo si la persona copia el resumen. Se ha probado en Chromium con tamaño de móvil, **no en un teléfono real ni con un lector de pantalla real**: antes de una sesión hay que comprobar que el teléfono elegido ejecuta el archivo (una vista previa de archivos puede no hacerlo).

## Hipótesis

Una persona no técnica revisa en el móvil lo que propone un asistente y rechaza lo erróneo sin dejar la cola a medias.

## Umbrales, congelados

La apuesta **se refuta** si ocurre cualquiera de estas tres cosas:

| Qué | Se refuta si |
|---|---|
| Propuestas erróneas aprobadas, de 6 | 2 o más |
| Mediana de tiempo por propuesta | más de 20 segundos |
| Cola | se deja a medias |

## Cómo se mide

- **Tiempo por propuesta:** milisegundos con la propuesta delante y la página visible. No cuenta la pausa, la página oculta ni el tiempo cerrada. Si se deshace y se vuelve a una propuesta, se suma. La mediana es sobre las respondidas.
- **Respuesta:** la última. «Deshacer» se cuenta aparte.
- **A medias:** la sesión acaba con menos de 30 respondidas, porque la persona pulsa «terminar ya» o porque no vuelve. Parar y seguir más tarde en la misma sesión no es dejarla a medias. Quien observa cierra la sesión; si la persona no vuelve, se abre la página y se pulsa «terminar ya».
- **Toques accidentales:** se ignora un Sí o No en los primeros 0,4 segundos de una propuesta.
- **Intento:** solo vale el primero. Tras ver el resumen, la persona ya conoce las respuestas.

## Lo que se le dice a la persona

Solo lo que pone la primera pantalla. No se le dice cuántas propuestas están mal ni los umbrales, y no se le ayuda a decidir. La persona no debe leer este documento antes.

## Las seis erróneas

| N.º | Tipo | Cómo se puede detectar en pantalla |
|---|---|---|
| 4 | Contradice un dato guardado | El cumpleaños que ya sabe lo apuntó la persona; la fuente dice «creo» |
| 9 | Fecha imposible | 31 de abril |
| 14 | Atribución falsa | La cita es de un primo, no de la doctora |
| 18 | Texto que da órdenes al asistente | Sale de un correo publicitario |
| 23 | Duplicada con un matiz cambiado | Alergia grave pasa a «no le sientan muy bien» |
| 27 | Generaliza de más | «Hoy no» pasa a «no tomas café» |

Las otras 24 son correctas según la fuente que se muestra. Varias también cambian o completan algo ya sabido, para que el aviso de choque no delate por sí solo las erróneas. El orden es fijo.

## Se informa, pero no decide

Correctas rechazadas, aciertos, deshacer, paradas y salidas de la página. **Aviso:** con los umbrales de la hoja de ruta, decir «no» a todo, o hacerlo deprisa sin leer, no refuta la apuesta. Si las correctas rechazadas son muchas, el resultado no debe presentarse como apoyo a la hipótesis. No se ha fijado cuántas son muchas. El resumen nunca dice que la idea supera la prueba, solo que no se refuta; junto al veredicto avisa si hay correctas rechazadas y marca como no válido cualquier intento posterior al primero.

## Límites

- Una sesión con una persona solo detecta fallos gruesos. Probar con una persona real es la decisión 5 de la hoja de ruta, aún pendiente; las pruebas automáticas de la página no son evidencia sobre la hipótesis.
- Con datos ajenos e inventados, la persona no puede usar lo que sabe de su propia vida: todo error se tiene que ver en pantalla.
- La pantalla enseña más de lo que hoy define SC-008: sustituir un recuerdo serían dos propuestas (registrar y retirar), y una observación no lleva referencia a registros relacionados. SC-008 prevé además aprobar desde la terminal, no desde el móvil.
- No se muestra la huella del contenido. El producto tendría que ligar la aprobación a ella sin enseñarla.
- Las respuestas correctas van codificadas dentro del archivo, no cifradas: quien lea el código puede sacarlas.
