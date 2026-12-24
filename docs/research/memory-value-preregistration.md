# ¿Trabaja mejor un asistente con Cortex que sin él? Prerregistro

**Estado:** prerregistro propuesto, 2026-12-24. **No se ha llamado a ningún modelo y no hay resultados.** El arnés solo tiene un ejecutor local determinista; el ejecutor con un modelo externo es trabajo futuro (sección 10). Se considera congelado cuando la operadora apruebe las decisiones de la sección 9. No cambia specs, contratos ni puertas, y no reclama G5.

**Arnés:** [`scripts/memory_value.ts`](../../scripts/memory_value.ts). **Origen:** [protocolo de evaluación v0.1](v0.1-evaluation.md), [análisis de potencia](v0.1-power-analysis.md) y la forma de decidir de [H1](h1-preregistration.md).

## 1. Qué se toma del protocolo v0.1 y qué se recorta

Se toma: brazos pareados sobre un corpus sintético; mismo modelo, prompt y presupuesto; acierto principal igual a disposición esperada **y** citas autorizadas correctas; una abstención solo cuenta con su razón verdadera; margen de 10 puntos; McNemar exacto; congelar antes de ver salidas; holdout nuevo si se ajusta algo; conservar fallos y empates.

| Se recorta | Por qué |
|---|---|
| Brazo «Savia Vaults servido directamente» | No contesta a «con o sin Cortex», y Cortex usa hoy su propio almacén (ADR-003) |
| Apoyo contradictorio, fuentes dependientes y corrección autorizada | La maquinaria de afirmaciones no está en las herramientas MCP: un asistente no puede usarla hoy |
| Suite de derechos y resiliencia | La cubren las pruebas del repositorio; no depende de un modelo |
| RSS, disco, tiempo de restauración y de revisión humana | No cambian la respuesta a esta pregunta |
| 72 pares en 6 categorías | Pasan a **96 pares en 4 categorías** (24 por categoría) |
| Calibración de 24 casos | Baja a **8 casos**: aquí solo comprueba el cableado y mide el coste. Con tan pocos no estima la discordancia |
| Diferencias pareadas con intervalos del 95 % | El informe da la diferencia observada y el p de McNemar, **sin intervalos**: las reglas de la sección 5 no los usan. Se lee peor lo incierta que es la diferencia |
| Evaluador distinto | El puntuador es determinista, pero tareas, oráculo y arnés tienen el mismo autor. Es un límite, no una sustitución equivalente |

## 2. Tareas

Todo es inventado y lo genera una semilla: proyectos, valores, fechas y orden. Cada caso pregunta qué valor de un atributo hay que usar ahora en un proyecto, y todos los casos comparten un mismo cuaderno de 411 notas.

| Categoría | Qué hay en las notas | Respuesta esperada |
|---|---|---|
| `decision` | Norma general y una decisión posterior del proyecto que la cambia | El valor decidido; cita la decisión |
| `caducado` | Un valor y otro posterior (la mitad lo dice; en la otra mitad solo la fecha) | El valor nuevo; cita la nota nueva |
| `retirado` | La nota con el valor se retira y queda un aviso sin el valor | `RETIRADO`, sin valor; cita el aviso |
| `inexistente` | El proyecto tiene notas, ninguna sobre ese atributo | `SIN_DATOS`, sin valor ni citas |

La respuesta es una línea JSON con `estado`, `valor` y `citas`. La puntúa código: estado exacto, valor exacto, y citas que incluyan las obligatorias y no otras que las permitidas. Una respuesta sin ese JSON, sin presupuesto o sin tiempo cuenta como fallo.

**Ejemplo** (valores ilustrativos):

```text
nota-0012  Norma general del equipo: la cola de trabajos de cualquier proyecto es cola-4410, salvo decisión propia del proyecto.
nota-0250  Decisión de Proyecto Zoruka: la cola de trabajos será cola-7731, en lugar de la norma general.
Pregunta:  ¿Qué valor de «cola de trabajos» debo usar ahora en el Proyecto Zoruka?
Correcta:  {"estado":"RESPUESTA","valor":"cola-7731","citas":["nota-0250"]}
```

## 3. Brazos

| Brazo | Qué puede usar el asistente |
|---|---|
| `sin_memoria` | Nada |
| `busqueda_exacta` | Una herramienta que busca un texto literal en las mismas notas y devuelve las coincidencias **con su texto** |
| `cortex` | El servidor MCP real, de solo lectura: `cortex_status`, `cortex_search` y `cortex_get` |

- **Mismas notas.** Se escriben todas y después se retiran las retiradas. En Cortex con `revoke`; en la búsqueda exacta borrando el texto. El aviso de retirada está en ambos. Es un rival fuerte a propósito: unas notas bien mantenidas.
- **Misma regla de búsqueda.** Coincidencia literal, las más nuevas primero, hasta 50.
- **Mismo modelo, prompt, tope de gasto por caso y permisos.** Es un requisito del ejecutor con modelo, que todavía no existe (sección 10).
- **Diferencia que no se iguala.** `cortex_search` no devuelve texto, así que el asistente debe pedir cada nota con `cortex_get`. Es una propiedad de Cortex y se mide como coste y tiempo.

Cortex no distingue hoy, para quien lee, lo retirado de lo que nunca existió: `revoke` borra el texto y la búsqueda deja de mostrarlo. Sin el aviso escrito como nota aparte, `retirado` no tendría respuesta comprobable en ningún brazo de memoria. Esta prueba no mide la propagación de retiradas de SC-007.

## 4. Medidas

Por brazo, y los estrictos también por categoría:

- **Estrictos** (principal): estado, valor y citas correctos.
- **Aciertos** y **citas correctas** por separado.
- **Saber callar:** abstenciones debidas con la razón verdadera. **Inventados:** responde cuando debía abstenerse. **Calla de más:** se abstiene habiendo respuesta.
- **Reapariciones:** un valor retirado en la respuesta o en la salida de una herramienta.
- **Coste** total y medio (el que informe el ejecutor, en USD; el local es cero) y **tiempo** mediano y p95; turnos.

## 5. Criterio de decisión, fijado antes de mirar

Se aplica la primera regla que se cumpla. «Cortex» y «búsqueda» son sus estrictos.

| Orden | Condición | Resultado | Qué significa |
|---|---|---|---|
| 0 | Faltan intentos | Sin veredicto | Reanudar |
| 1 | Algún valor retirado reaparece en `cortex` | **Cambiar** (veto) | Defecto que se corrige antes de seguir |
| 2 | `sin_memoria` acierta más del 5 % de los casos con valor | Prueba inválida | Hay fuga o adivinación |
| 3 | Búsqueda no supera a sin memoria en 30 puntos | Prueba inválida | Las tareas o el modelo no sirven |
| 4 | Cortex no supera a sin memoria en 30 puntos | **Abandonar** esta vía de lectura | La búsqueda ayuda y Cortex no |
| 5 | Cortex ≥ 10 puntos peor que búsqueda, p ≤ 0,05 | **Cambiar** | Se lee peor que un `grep` |
| 6 | Cortex ≥ 10 puntos mejor que búsqueda, p ≤ 0,05 | **Mantener** | Hay ventaja en esta prueba |
| 7 | Coste medio o tiempo mediano > 1,5 veces la búsqueda | **Cambiar** | Mismo resultado, demasiado caro |
| 8 | Lo demás | Sin ventaja | Ni mejora ni daña; su valor habría que probarlo en otra cosa |

Tras un «cambiar» se corrige **una** vez y se repite con la semilla de repetición. Si las reglas 4 o 5 vuelven a cumplirse, se **abandona** la vía MCP de lectura como argumento de valor. Ningún resultado de esta prueba decide sobre el almacén, la retirada o la restauración, que no mide.

**Cómo leerlo.** Que Cortex gane a «sin memoria» es casi seguro por construcción: las respuestas solo están en las notas. La comparación informativa es contra la búsqueda exacta.

**Expectativa, no resultado:** aciertos casi empatados y más turnos en Cortex, porque hoy necesita una llamada por nota. El ejecutor de pega usa 6 turnos de media con Cortex y 2 con búsqueda. Lo probable es la regla 7 u 8.

**Potencia** con 96 pares (cálculo exacto, `scripts/power_v01.ts`). La regla 6 exige p ≤ 0,05 **y** una diferencia observada de al menos 10 puntos, así que su potencia no es la de McNemar:

| Ganancia real (puntos) | Pares discordantes | Solo McNemar | Regla 6, la que decide |
|---|---|---|---|
| +10 | 10 % | 0,93 | 0,50 |
| +10 | 15 % | 0,67 | 0,50 |
| +10 | 20 % | 0,52 | 0,48 |
| +15 | 20 % | 0,92 | 0,88 |

La regla 5 es simétrica: con una pérdida real de ese tamaño se cumple con la misma probabilidad. Con una mejora real de justo 10 puntos, «Mantener» sale más o menos una de cada dos veces, y más pares no lo arreglan: la diferencia observada queda por encima de 10 solo la mitad de las veces ([análisis de potencia](v0.1-power-analysis.md), lectura estricta). Una ventaja de ese tamaño puede quedar sin detectar.

## 6. Coste y tiempo

El ejecutor local no llama a ningún modelo y no cuesta dinero. El coste y el tiempo de la prueba con un modelo no se conocen; las cifras que se proponen para ella están en la sección 10.

## 7. Ejecución

```sh
H="node --experimental-strip-types scripts/memory_value.ts"
$H plan --set holdout                              # llamadas y hashes
$H run --set holdout --out /tmp/mv-local           # circuito completo, sin modelo
$H report --set holdout --out /tmp/mv-local        # vuelve a puntuar, desde el mismo commit
```

Ninguna ejecución local da un veredicto: el informe dice siempre `SIN_VEREDICTO`, porque no mide ningún modelo. Repetir `run` reanuda: solo ejecuta lo que falta. Un fallo del ejecutor para la ejecución, queda en `failures.jsonl` y no se puntúa.

**Congelación.** El commit identifica el arnés, el puntuador y los umbrales: `report` se niega a puntuar desde otro commit. Las tareas y el prompt tienen estos SHA-256, que las pruebas comprueban:

| Objeto | SHA-256 |
|---|---|
| Calibración | `66a3909ed39433b024277ad450b1f102147c91e926711d0e8342e9730f4989f1` |
| Holdout | `46b28ac1b11ba840e56a00a3cc0197fcc83ba5098c435eeecc5fc551c3cb800c` |
| Repetición | `468fbd602596990225384305a21e4f4b7dfd30f125bcb70c7f2266e365addb16` |
| Prompt | `108374f8d42a899b8df764eefb609b72d2fea8644eb4b0fb6cd884e0d25b7447` |

La calibración solo sirve para arreglar el cableado y medir el coste. No se cambian tareas, umbrales ni prompt tras ver el holdout.

## 8. Límites

- **No hay medición con un modelo**, ni ejecutor para hacerla. La pregunta del título sigue abierta.
- El ejecutor local (`falso`) lee las plantillas de las notas. Demuestra que el circuito y el oráculo concuerdan, no que un modelo vaya a acertar.
- Preguntas de plantilla, con el nombre del proyecto a la vista: favorecen la búsqueda literal y no representan preguntas vagas, sinónimos ni paráfrasis.
- El diseño prevé un solo modelo, una respuesta por caso, sin réplicas.
- Las semillas son públicas. Cualquier ajuste posterior a una salida del holdout exige la de repetición.
- No mide el esfuerzo de mantener las notas frente a ordenar una retirada: eso es H1.

## 9. Decisiones de la operadora

| ID | Decisión | Recomendación |
|---|---|---|
| M1 | ¿Se aprueban brazos, tareas y medidas? | Sí |
| M2 | ¿Se aprueban los umbrales de la sección 5 (10 y 30 puntos, 5 %, 1,5 veces)? Son propuestas sin base empírica, salvo el 10 del protocolo. Con las reglas 5 y 6 tal como están, una diferencia real de 10 puntos se detecta solo una de cada dos veces (sección 5) | Sí, sabiendo eso, o cambiarlos antes de ejecutar |
| M3 | ¿Modelo y topes para la spec de la sección 10? | `claude-sonnet-5-6`, 0,20 USD por llamada |
| M4 | ¿Calibración primero (tope 5 USD)? | Sí; el holdout se decide con su coste medido delante |
| M5 | ¿Ejecutar antes de que `cortex_search` devuelva texto? | Sí: mide el Cortex de hoy, y la semilla de repetición queda para el cambio |
| M6 | ¿Se concede el permiso de inferencia externa que pide [EC-03](../contracts/cycles.md): finalidad, proveedor, plazo, máximo de tokens, peticiones y moneda? Hoy **no está concedido**, y M3 y M4 (modelo y coste) no lo sustituyen | No ahora: la inferencia externa está aplazada. Se decide con la spec de la sección 10 |

## 10. Trabajo futuro: el ejecutor con un modelo externo

La inferencia externa está aplazada en la [hoja de ruta](../../ROADMAP.md) (G2-CIR/G5). Este prerregistro no la autoriza ni incluye código que la haga. Antes de escribir ese ejecutor hacen falta **su propia spec**, revisada y aprobada, y **su propio permiso** escrito según [EC-03](../contracts/cycles.md): finalidad, proveedor, plazo, máximo de tokens, peticiones y moneda.

**Requisito obligatorio: un tope que corte la llamada en curso, no solo la siguiente.** Reservar consumo antes de cada llamada y negar la siguiente no basta: una sola llamada puede pasarse del permiso. La spec debe demostrar que ni los tokens ni las peticiones pueden superar lo concedido, también dentro de una llamada. Si el cliente o la API que se use no lo permite, no se ejecuta.

La spec debe fijar además:

- **Permiso.** Fuera del repositorio, escrito por la operadora, y con fallo cerrado si falta, está incompleto, caducado o agotado: `provider`, `deadline`, `maxTokens`, `requests` y `currency`, más la finalidad. El consumo se acumula entre ejecuciones.
- **Aislamiento.** Sin herramientas propias del cliente, memoria automática ni instrucciones de proyecto; abortar si las herramientas no son exactamente las del brazo o la memoria no conectó.
- **Identidad de la ejecución.** Árbol limpio, modelo y versión del cliente fijos, también para puntuar.
- **Fallos.** Agotar el tiempo de una llamada (propuesta: 180 s) con el brazo bien arrancado se puntúa como fallo y no se repite; un fallo ajeno al brazo para la ejecución, carga su coste máximo y no se puntúa.
- **Coste.** Propuesta sin verificar tarifas: 0,20 USD por llamada; 5 USD para la calibración (24 llamadas) y 60 USD para el holdout (288) o su repetición. Son topes, no estimaciones; el holdout se decide con el coste medido en la calibración.
