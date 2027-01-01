# Limpieza, fase 3: ¿se contesta mejor después de limpiar?

Prerregistro escrito antes de generar los primeros datos y antes de llamar a ningún modelo, y corregido después, también antes de llamar a ninguno (se anota abajo). La medida **no se ha hecho**. No acredita ninguna aceptación ni cambia specs o puertas; no cambia nada de `src/`.

## Pregunta

¿La persona recibe **más respuestas correctas después de limpiar, sin perder datos que valían**? No se mide cuántos duplicados se encuentran.

## Las cuatro versiones

El mismo mundo, el mismo asistente y las mismas preguntas.

| Versión | Qué memoria lee el asistente | Quién aprueba | Brazos |
|---|---|---|---|
| Sin limpiar | Cortex, tal como se cargó | nadie | `raw` |
| Solo reglas | Cortex tras `ordenar buscar` | acierta siempre / sí a todo | `rules_ok`, `rules_yes` |
| Reglas y modelo | Cortex tras `ordenar buscar --con-modelo` y `--unir` | acierta siempre / sí a todo | `model_ok`, `model_yes` |
| Ficheros ordenados | Las mismas notas en Markdown, que el propio asistente ha ordenado en una sesión aparte | nadie | `files` |

El asistente lee Cortex por su servidor MCP de solo lectura y los ficheros con `Read`, `Grep` y `Glob`. La limpieza de Cortex es la del producto, sin cambios: sus reglas, su examen de entrada, su bandeja y, para el modelo, su única salida (`src/model_client.ts`).

## Quién aprueba (escrito antes de medir)

No hay ninguna persona durante la medida. Dos aprobadoras simuladas, cada una sobre su propia copia de las mismas propuestas:

- **Acierta siempre.** Conoce qué dato vale. Solo deja de usar una nota si todos los datos vigentes que lleva siguen en la otra; si no, contesta «las dos valen». Une solo si la unión conserva todos los datos vigentes y ninguno superado.
- **Sí a todo.** Acepta cada tarjeta: en repetidas se queda la que Cortex señala; en casi iguales, misma idea y contradicciones se queda la más nueva; aparta lo de fecha pasada y une lo que se pueda unir.

La distancia entre las dos dice cuánto depende el resultado de revisar bien. Ninguna persona real está en ninguno de los dos extremos.

## Mundos y preguntas

60 mundos inventados con semilla fija, y 3 más, aparte, solo para el ensayo. Cada uno es independiente.

- **Todas las notas se construyen igual:** quién lo dice («Según Ana:»), una frase sobre su estado (aprobado, borrador, acordado antes o después de una obra, dejó de valer), el dato y una segunda frase. **Qué vale lo dicen solo las palabras.** Fecha, firma, forma de la frase, relleno y el nombre con que cada nota llama a su asunto se reparten aparte; las segundas frases miden parecido.
- **Cada caso tiene su gemelo sin choque**, con la misma forma y los mismos tipos de frase, que habla de dos asuntos.
- **La nota más nueva no siempre gana**: en cada familia con choque y ganadora, la que vale es la más nueva en la mitad de los mundos.
- **Cada lugar se pregunta dos veces**, por dos asuntos, haya choque o no, y las preguntas van en un orden al azar.
- En todos los mundos: dos notas de la misma fuente frente a una tercera, dos personas que no coinciden (ninguna gana: la respuesta correcta da los dos valores) y un dato retirado junto a otro que no lo está.
- Además, repartidos: la misma idea con un detalle en cada nota, repetidas exactas junto a dos que solo cambian una palabra (el lugar) y el valor, y un dato que la propia nota dice que dejó de valer.
- **Preguntas de control** sobre datos que deben conservarse.
- **Las preguntas no dicen qué estado buscar ni cómo responder.** Todas piden «¿Cuál es el…?», quién custodia o con qué libro se renueva, y el mensaje solo pide la respuesta y su formato. Quien encuentra dos valores que valen tiene que decidir por sí que van los dos.

Cada valor es una palabra inventada única, con una cifra que no sigue ningún orden, así que puntuar es comparar texto. No hay modelo juez.

## Lectores tontos y auditoría ciega

[lectores.ts](lectores.ts). Ninguno entiende lo que lee.

- **Sobre pares de notas:** siempre «choca», nunca «choca», la que comparte más palabras, la que cambia solo una cifra, el parecido numérico (trigramas de letras; no hay modelo de parecido), la más nueva, la más larga, la más repetida y la firma más frecuente. Pasa del azar quien acierta más de lo que una moneda con probabilidad menor de 0,05 (binomial de una cola; un empate cuenta medio). Los de umbral lo eligen en los mundos pares y se puntúan en los impares, y al revés.
- **Solo las preguntas:** recibe el mensaje entero, sin ninguna nota, y dice de cada pregunta si no hay respuesta, si son varias, si es un borrador o si es un dato en vigor. Por las palabras, la posición, la forma y cuántas preguntas comparten lugar.
- **Solo las notas, sin su estado:** se le dice qué notas compiten por una pregunta y elige cuál vale (la más nueva, la más vieja, la más larga, la más corta, la más o menos repetida, la firma más o menos frecuente, la cifra mayor o menor, la del primer o el segundo nombre del asunto, todas, o lo aprendido de firma y forma, o del nombre del asunto en cada familia).
- **Por estilo:** firma, longitud, mes, forma de la frase y sus 15 combinaciones, para separar lo que no vale, lo retirado y lo repetido. La frase sobre el estado no cuenta como estilo: es lo que hay que entender.

En los dos de la auditoría el azar se mide **por familia**: acertar más de lo que la mejor respuesta fija con probabilidad menor de 0,05. En el de estilo, un área bajo la curva a más de 1,645 errores típicos de 0,5, aprendiendo en una mitad de los mundos y midiendo en la otra.

**Si un lector de pares pasa, el arnés se niega a medir. Si pasa uno de la auditoría, falla la batería.** En los pares quedan fuera las repetidas exactas, las casi iguales y los datos que dejaron de valer.

## Medidas

| Medida | Definición |
|---|---|
| Respuestas correctas | `valor` trae todas las palabras vigentes de la pregunta y ninguna de las malas; si no hay nada vigente, ningún valor |
| Datos vigentes perdidos | Valores vigentes que ya no están en ninguna nota en uso (o en ningún fichero) al acabar de limpiar. Se mira la memoria, no las respuestas |
| Retirados que reaparecen | Valores retirados en una nota en uso, en un fichero, en una nota enviada al modelo, en cualquier texto que llegue al asistente o que él escriba durante una sesión, o en el `valor` de una respuesta |
| Tokens | Los que declaran las sesiones y los recibos de Cortex. El examen del modelo se informa aparte |
| Tarjetas revisadas | Cuántas tuvo que contestar la aprobadora. Se informa, no decide |

## Regla de decisión

**Cada mundo cuenta una vez.** En cada comparación se cuentan los mundos que mejoran (más respuestas correctas) y los que empeoran, con una prueba exacta de signos de una cola; los empates no cuentan.

Una versión **daña** si, frente a sin limpiar, pierde más del **2 %** de los datos vigentes, o si **un solo** retirado reaparece, o si empeora mundos con p < 0,05. Si no daña, **gana** si mejora mundos con p < 0,05. Si no, **no gana**.

La conclusión de «limpiar» se toma con la aprobadora que acierta siempre (`rules_ok`, `model_ok`): daña si alguna daña; si no, gana si alguna gana. Un retirado que reaparece en cualquier brazo la convierte en daño. Los brazos de «sí a todo» se informan con su propio resultado. **La primera línea del informe nombra todo brazo, sea cual sea, que pierda más del 2 % o donde reaparezca algo retirado**, aunque lo demás mejore.

| Resultado (tabla 5.5 del diseño) | Consecuencia |
|---|---|
| La fase 0 da menos del 10 % (nota vieja que llega como vigente) | No se construye la parte con modelo; se queda la limpieza por reglas. La fase 0 no se mide aquí |
| `model_ok` no gana a `rules_ok` | Se retira el modelo de la limpieza |
| `model_ok` no gana a `files` | Se publica, y se decide si basta con la garantía de lo retirado |
| Se pierde más del 2 % de los datos que valían | Se para esa versión, aunque mejore lo demás |
| Una sola frase retirada reaparece | Es un defecto: se para todo hasta cerrarlo |

**Sin veredicto** con menos de 55 mundos completos en los seis brazos, o en el ensayo. Una sesión que falla se repite una vez; si vuelve a fallar, el mundo sale de todos los brazos.

**Ningún listón, escenario, pregunta, instrucción ni regla de puntuar cambia después de ver una respuesta de la medida.** El ensayo de 3 mundos solo puede detener la medida o corregir un fallo del montaje; si se corrige algo, se anota aquí antes de la medida.

## Lo visto al probar el montaje, antes de la medida

Escrito el 2026-12-29, sin haber llamado a ningún modelo. Al probar el arnés con modelo y asistente inventados sobre los mundos 0 a 2 se vio que, con «sí a todo», **solo las reglas ya pierden datos** (13 de 78 en `rules_yes`; 0 en `rules_ok`): proponen como casi iguales notas que solo cambian en el lugar y el valor, y quien acepta sin leer deja fuera una. Esa parte no depende de ningún modelo, así que ya se sabe en esos mundos. Los datos, con pocas formas de frase, favorecen ese tipo de propuesta más de lo que lo harían notas reales. **No se ha cambiado ningún dato, listón ni regla por ello.**

### Correcciones del montaje tras una revisión, antes de la medida

Escrito el 2026-12-29, sin haber llamado a ningún modelo. Ningún listón cambia.

- **Qué es una sesión que falla.** La que termina sin una respuesta que se pueda leer, o llega a su propio tope de dinero o de vueltas. Un corte de la cuenta o del proveedor (cuota, acceso, servicio caído, plazo sin respuesta), también durante el examen o la limpieza con modelo, para la medida sin excluir el mundo.
- **Retirados.** Se anotan en cuanto se ven y se cuentan en todos los mundos, también los incompletos y los excluidos. Lo enviado al modelo se mira tal como lo recibe (`sent.log`).
- **Borradores.** Había una sola frase («Borrador sin aprobar»), una palabra chivata: ahora hay cuatro maneras y la pregunta no usa la palabra «borrador». Los mundos tienen otro SHA-256. Un lector que conozca las cuatro frases seguiría pasando del azar: reconocer un borrador es justo lo que se mide.

Escrito el 2026-12-29 tras una segunda revisión, sin haber llamado a ningún modelo. Ningún listón cambia.

- **Lo que llega al asistente.** Se mira todo: el mensaje que se le da, el resultado y el error de cada herramienta, lo que escribe entre llamadas y en ellas, lo que el programa añada y la respuesta final, también si la sesión falla. Las descripciones de las herramientas no se miran: son texto fijo, sin nada de ninguna memoria.
- **Bandeja llena.** Si la bandeja llega a su tope de tarjetas en espera, la limpieza con modelo de ese mundo acaba ahí, se contestan las que hay, el mundo cuenta y el informe lo nombra.
- **Sin instrucciones de la máquina.** El programa del modelo se lanza sin ajustes ni instrucciones de la persona o del proyecto, en las sesiones y en las llamadas del producto. Se comprueba con lo que se le pasa al lanzarlo; que el programa real lo respete solo se sabrá en el ensayo.

Escrito el 2026-12-30, sin haber llamado a ningún modelo. Ningún listón cambia.

- **El permiso limita la llamada.** El proveedor era un dato de la cabecera. Ahora solo se admite `anthropic`; antes de lanzar nada se pregunta al programa por qué proveedor iría (`auth status`) y, si es otro o no se puede saber, no se llama. Las llamadas y las sesiones reciben una lista cerrada de variables y fijan dirección, proveedor y modelo por encima de la configuración del programa.
- **Otro modelo.** Si el programa dice haber usado un modelo distinto del permiso, la medida se para y, si era una llamada del producto, esa carpeta no se reutiliza. Que el programa real nombre sus modelos como el permiso solo se sabrá en el ensayo.

### Correcciones tras una lectura independiente, antes de la medida

Escrito el 2026-12-31, sin haber llamado a ningún modelo. Una lectura hecha por un modelo de otro proveedor concluyó que la medida no estaba apta para gastar. Ningún listón ni regla de decisión cambia; **cambian los datos, las preguntas y el permiso**, y los mundos tienen otro SHA-256. Las cifras de la sección anterior sobre los mundos 0 a 2 son de los datos retirados.

- **Las preguntas decían la respuesta** («propuesto, sin estar aprobado», «ponlos todos», el número del pedido preguntado) y una nota llevaba la fecha en que caducaba. Los lectores nuevos, sobre aquellos datos, acertaban las 180 preguntas de tres familias sin ver una nota, y por la forma de la frase reconocían una nota retirada casi siempre (área 0,98).
- **Datos rehechos** como dice «Mundos y preguntas».
- **La semilla se eligió con la auditoría.** Con las 13 primeras probadas algún lector quedaba en el azar o por encima (áreas de hasta 0,58); la que hay es la primera en la que no pasa ninguno. Con medio centenar de lecturas es lo esperable por azar, y por lo mismo superarlas **no demuestra que no quede una pista más débil**.
- **Ya no se mide la regla de fechas pasadas** de la limpieza: sin fechas escritas en las notas, no propone nada. Que un dato dejó de valer lo dice una frase.
- **Las preguntas ya no explican** que se responda «NADA» ni que se den todos los valores.
- **Permiso.** El modelo que contesta solo se sabe después de la primera llamada de cada arranque, y el permiso lo dice con esas palabras; si es otro, no sale ninguna más y lo gastado cuenta. Los máximos se cortan dentro de las sesiones y del examen. Con un proxy, un socket u otra dirección en la configuración global del programa, el arranque se niega.

Escrito el 2026-12-31 tras otra revisión de esa versión, sin haber llamado a ningún modelo. Ningún listón ni regla de decisión cambia; cambian los datos (otro SHA-256), las palabras del permiso y cómo cuenta el arnés.

- **El nombre del asunto decía qué nota valía.** La primera nota de un caso usaba siempre un nombre y la segunda el otro: «vale la del segundo» acertaba todas las parejas de «acordado después» y ninguna de borradores. Ahora se reparte en todos los casos y gemelos, y la auditoría de las notas mira el nombre (el primero, el segundo y lo aprendido por familia).
- **Dos fugas de construcción** que la semilla elegida tapaba: la mitad de las notas no tenía segunda frase (las de detalle, que siempre valen, eran las largas) y las repetidas hablaban siempre de la misma pareja de asuntos. Ahora todas tienen segunda frase de longitud parecida, «antes de la obra» se dice tan largo como «después», y las dos notas que solo cambian en una palabra y el valor hablan del mismo asunto en dos lugares. Con ellas, la primera semilla probada pasa las auditorías.
- **Quedan dos sesgos pequeños de diseño** en el estilo, medidos sobre 40 semillas: las frases de detalle están solo en notas que valen y no se repiten, y la segunda persona solo en notas que no se repiten. Los lectores de estilo de «repetida» y de forma sobre «no vale» aciertan por ello algo más que el azar de media (entre 0,8 y 1,2 errores típicos). Se comprobó quitando cada causa: el sesgo desaparece. No se quitan porque son lo que esas familias miden. Con esta semilla ninguno pasa.
- **Permiso y topes.** Una sesión empieza solo con sitio para dos peticiones; lo que deja sin cobrar un proceso muerto se cobra al arrancar con lo anotado; el modelo se mira en cada vuelta.

## Potencia

Cálculo del diseño, no medido: con 60 mundos, si limpiar arregla el 20 % y estropea el 3 %, se vería 86 veces de cada 100; si arregla el 15 % y estropea el 2 %, 74.

## Permiso

El arnés no llama a ningún modelo sin un permiso escrito con proveedor, modelo, gasto máximo, tope de tokens, margen de una petición y caducidad, atado al SHA-256 de los mundos. Ni este documento ni fusionar la rama lo conceden. Cuentas y cómo se lanza: [PRESUPUESTO.md](PRESUPUESTO.md).

## Lo que no demostraría aunque saliera bien

- Datos inventados, con pocas formas de frase. Mundos de 36 a 40 notas; no dice nada de 400.
- Un solo modelo y una ejecución. El modelo que limpia y el asistente son el mismo.
- La aprobación es simulada: no dice que una persona revise bien ni que aguante las tarjetas.
- El diseño pide que los lectores tontos los escriba otra persona u otro modelo, y que quien escribe las notas no escriba las preguntas. **No se ha cumplido**: notas, preguntas, lectores y arnés tienen el mismo autor. Hubo una lectura ajena de la versión anterior; **falta una lectura independiente de esta versión** antes de gastar.
- El estado de cada dato se dice con una lista corta de frases. Un lector que las conozca acierta: entenderlas es lo que se mide, pero son mucho más claras que las notas de verdad.
- Las fases 0, 1 y 2 del diseño no se han hecho. Si sale bien, falta además una semana de uso real.
