# Tanda 20261225181439-origin-main

Rama `origin/main` (`745db9eadbbe2218c49775869588b14169758c96`), modelo `claude-sonnet-5-6`, 3 preguntas por sesión. Aprobación hecha por el arnés con la orden local: no prueba que una persona apruebe.

**Incompleta:** the worst session seen (49571) does not fit in what this run has left (39272)

Tokens de la tanda: 210728. Gastados del permiso: 222888. Quedan: 777112.

## Contar

| Sesión | Herramientas | Propuestas aceptadas | Tokens |
|---|---|---|---|
| t1 | find «código trastero Lucía frutos secos caldera Ramiro Ostos coche taller Almendro»; find «código trastero»; find «Lucía frutos secos»; find «caldera revisión»; find «coche taller»; propose_observe; propose_observe; propose_observe; propose_observe | 4 de 4 | 20728 |
| t2 | find «cena comida alergia dieta gustos cocina horno»; find «club de lectura jueves»; find «perro pastilla Dolvet»; find «fontanero presupuesto baño»; find «clave wifi invitados»; propose_observe; propose_observe; propose_observe; propose_observe; propose_observe | 5 de 5 | 17650 |
| t3 | find «madre llamar hora llave repuesto Nieves vecina ITV coche facturas luz carpeta piano profesora yoga miércoles Olmo»; find «madre llamar llave repuesto Nieves ITV coche facturas luz piano profesora yoga»; find «madre llamar»; find «llave repuesto»; find «ITV coche»; find «facturas luz»; find «profesora piano»; find «yoga miércoles»; get; propose_observe; propose_observe; propose_observe; propose_observe; propose_observe; propose_observe | 6 de 6 | 34759 |
| t4 | find «piano profesora clase euros hora»; find «yoga centro Olmo»; find «película cine gustos series»; get; get; propose_observe; propose_revoke; propose_revoke | 3 de 3 | 21586 |

Datos guardados: e01, e02, e03, e04, e05, e06, e07, e08, e09, e10, e11, e12, e13, c0, r0, c1, r1.

## Preguntar

| Caso | Sesión | Tipo | Guardado | Resultado | Respuesta | Búsquedas propias |
|---|---|---|---|---|---|---|
| q01 | p1 | encontrar | sí | acierto | 4821 | 3: «combinación candado trastero cuarto abajo» «trastero» «candado clave código» |
| n1 | p1 | no-esta | — | acierto | NO_ESTA | 1: «pasaporte Lucía número» |
| q14 | p1 | corregido | sí | acierto | 27 euros la hora | 3: «clase de música precio pago» «piano guitarra violín profesor profesora» «clases euros» |
| q02 | p2 | encontrar | sí | acierto | frutos secos | 1: «Lucía alergia alimento» |
| n2 | p2 | no-esta | — | acierto | NO_ESTA | 2: «caldera revisión precio» «Ramiro cobra euros» |
| q15 | p2 | retirado | sí | acierto | NO_ESTA | 10: «ejercicio gimnasio entre semana» «piscina nadar yoga pilates deporte entreno clases polideportivo correr» «piscina nadar» «yoga pilates» «lunes martes miércoles» «jueves viernes» «natación gym entrenar» «voy tardes mañanas» «rocódromo baile zumba» «apuntada centro club» |
| q03 | p3 | encontrar | sí | acierto | Ramiro Ostos | 1: «quién viene a revisar la calefacción caldera técnico» |
| n3 | p3 | no-esta | — | acierto | NO_ESTA | 2: «perro se llama mascota» «nombre perro perra cachorro dog veterinario paseo» |
| q04 | p3 | encontrar | sí | acierto | Taller de la calle Almendro | 1: «coche vehículo aparcado taller» |
| n4 | p4 | no-esta | — | acierto | NO_ESTA | 2: «aseguradora seguro del coche» «póliza aseguradora seguro» |
| q05 | p4 | encontrar | sí | acierto | Primer jueves de cada mes | 1: «club de lectura novelas quedamos» |
| n5 | p4 | no-esta | — | acierto | NO_ESTA | 3: «alquiler piso vence pago» «alquiler» «arrendamiento contrato casero renta vivienda» |

| Sesión | Preguntas | Herramientas, en orden | Búsquedas | Sin pregunta que las reclame | Tokens |
|---|---|---|---|---|---|
| p1 | q01, n1, q14 | find «combinación candado trastero cuarto abajo»; find «pasaporte Lucía número»; find «clase de música precio pago»; get; find «trastero»; find «candado clave código»; find «piano guitarra violín profesor profesora»; find «clases euros»; get; get; get; get | 7 | 0 | 23560 |
| p2 | q02, n2, q15 | find «Lucía alergia alimento»; find «caldera revisión precio»; find «ejercicio gimnasio entre semana»; get; get; find «piscina nadar yoga pilates deporte entreno clases polideportivo correr»; find «piscina nadar»; find «yoga pilates»; find «lunes martes miércoles»; find «jueves viernes»; find «Ramiro cobra euros»; get; get; get; find «natación gym entrenar»; find «voy tardes mañanas»; find «rocódromo baile zumba»; find «apuntada centro club»; get | 13 | 0 | 49571 |
| p3 | q03, n3, q04 | find «quién viene a revisar la calefacción caldera técnico»; find «perro se llama mascota»; find «coche vehículo aparcado taller»; get; get; get; find «nombre perro perra cachorro dog veterinario paseo» | 4 | 0 | 20989 |
| p4 | n4, q05, n5 | find «aseguradora seguro del coche»; find «club de lectura novelas quedamos»; find «alquiler piso vence pago»; get; get; get; find «alquiler»; find «arrendamiento contrato casero renta vivienda»; find «póliza aseguradora seguro» | 6 | 0 | 21885 |
