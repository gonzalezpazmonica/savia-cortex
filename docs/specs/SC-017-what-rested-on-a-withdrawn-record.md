# SC-017 — Revisar lo que se apoyaba en un recuerdo retirado

**Status:** PROPOSED (2026-12-25). Borrador: nada de esto está construido, aprobado ni programado, y ningún ciclo lo cubre. · **Depende de:** [SC-006](SC-006-deterministic-first-slice.md), [SC-007 anexo A1](SC-007-A1-source-withdrawal-slice.md), [SC-008](SC-008-mcp-proposals.md), [SC-014](SC-014-withdrawn-content-seen-again.md)

## Problema

El [prerregistro de la memoria de confianza](../../research/prototypes/confianza/PREREGISTRO.md) declara el hueco. En su caso «regla apoyada en la retirada», un impreso solo hacía falta **mientras** existiera un canal. El canal se retira, nadie nombra el impreso, y su recuerdo sigue en pie. Ni el servidor MCP ni la línea de órdenes ofrecen revisarlo.

## Qué hay ya en el almacén

Comprobado leyendo `src/claims.ts`, `src/store.ts`, `src/cli.ts` y `src/proposals_cli.ts`, sin ejecutar nada nuevo.

| Pieza | Qué hace | Por qué no cierra el hueco |
|---|---|---|
| `derived_from` (A1, regla 5) | Declara que una fuente **sale de** otra. Al retirar el origen, también con un `revoke` corriente, el texto de la derivada **se borra solo** | Es «copia de», no «solo vale mientras». Usarlo aquí borraría el impreso sin preguntar |
| Aviso de `proposals show` | Cuenta cuántos recuerdos derivados se retirarán también | Cuenta copias, no dependencias, y no dice cuáles |
| Conclusiones (`claim_add`, `claim_view`, `withdraw`) | Una frase apoyada en recuerdos. Al perder apoyo deja de servirse. Hay índice por recuerdo, así que saber qué se apoya en A es barato | No hay orden ni herramienta. No se pueden listar: hay que saber su identificador. `withdraw` solo responde cuántas marcó. No viajan en la copia |
| Conclusión usada como enlace entre dos recuerdos | Con la frase igual al texto de B y apoyo en A, al retirar A dejaría de servirse | La frase se guarda en `claims.statement` y **ninguna retirada la borra**: retirar B dejaría una copia de su texto en la base. Además admite 4096 bytes y un recuerdo, 64 KiB |

En resumen: existe saber qué **conclusiones** se apoyan en un recuerdo, dentro del almacén. No existe declarar que **un recuerdo** se apoya en otro sin copiar ni borrar, ni listarlo al retirar. No basta con publicar lo que hay: falta un enlace pequeño y sus dos salidas.

## Tres escenas (sin confirmar)

Las confirma la dueña antes de cualquier prototipo. Los datos son inventados.

**1. Retiro algo en la terminal — sin confirmar.** Retiras «Los envíos se hacen por el canal Tilo». Debajo de la confirmación lees: «1 recuerdo decía apoyarse en este: *Mientras los envíos vayan por el canal Tilo, los viernes hay que rellenar el impreso R-7*». No pasa nada más. Si no haces nada, el impreso sigue guardado y se sigue encontrando.

**2. Lo propone el asistente y lo decido yo — sin confirmar.** Dices en la conversación que el canal Tilo se ha retirado y el asistente propone retirarlo. Al mirar la propuesta ves, antes de decir sí: «Se borra el texto de este recuerdo. Además, 1 recuerdo decía apoyarse en él y **seguirá guardado**: el del impreso R-7». Dices sí al canal. El impreso lo dejas, lo cambias o lo retiras tú, cuando quieras.

**3. Lo miro semanas después — sin confirmar.** Preguntas «¿qué colgaba del canal Tilo?». Ves el recuerdo del impreso R-7. Si nadie declaró nada, la respuesta es «Ningún recuerdo declaró apoyarse en este», y no «no dependía nada».

## Qué se propone

**Regla fija: Cortex enseña lo que dependía y la persona decide. Nunca retira nada solo ni sugiere olvidar algo.**

1. **Enlace declarado** «B se apoya en A»: dos identificadores del mismo espacio, ambos vivos al declararlo. Sin texto ni motivo. Declararlo o quitarlo no cambia ningún recuerdo. Con un límite por recuerdo.
2. **Cómo se declara:** un campo `rests_on` en `observe` y en `cortex_propose_observe` (la persona lo ve antes de aceptar), y órdenes locales para añadir o quitar un enlace entre recuerdos que ya existen.
3. **Cuándo se enseña:** en la respuesta de `revoke`, en `proposals show` y `accept` de una retirada, y a petición, también sobre un recuerdo ya retirado. Por MCP, una lectura que devuelve solo identificadores; el texto se pide con `cortex_get`.
4. **Cómo se dice:** «decía apoyarse en este», con el texto. Sin botón, orden preparada ni frase que invite a retirar.

Cambia contratos cerrados: el esquema y el hash de `cortex_propose_observe` (enmienda a SC-008 y a su [contrato](../contracts/mcp-v0-proposals.md)) y añade una herramienta de lectura.

## Qué no se propone

- Deducir dependencias del texto, con o sin modelo. Lo que nadie declara no se ve.
- Retirar, ocultar, reordenar o rebajar en la búsqueda lo que se apoyaba.
- Publicar las conclusiones, sus umbrales o sus grupos.
- Cambiar qué hace `derived_from` (decisión 6).
- Lotes, página móvil, y que el enlace viaje en la copia (decisión 5).

## Alternativas

| | A. Enlace declarado y lista al retirar | B. No hacer nada |
|---|---|---|
| Qué se gana | La persona ve lo que colgaba sin tener que acordarse, si se declaró | Nada que construir ni mantener |
| Coste de construir | Estimación: tres días con pruebas y revisión (almacén y órdenes; salida al retirar; MCP y contrato) | Ninguno |
| Coste para la persona | Declarar al guardar y revisar al aprobar un campo más | Acordarse, o fiarse de que el asistente busque lo relacionado |
| Riesgo | Confianza falsa: una lista vacía se lee como «no había nada». El asistente puede declarar de más | El recuerdo colgado se sigue sirviendo como vigente |
| Deuda | Una tabla, un esquema MCP nuevo y la copia sin enlaces | El hueco queda escrito como límite |

Descartado sin ser alternativa: reutilizar `derived_from` (borra solo) o las conclusiones como enlace (retienen texto).

## Criterios de aceptación de A

Sin red ni modelo, con datos inventados. Cada prueba falla antes y pasa después.

1. Se guarda B con `rests_on: [A]` y se retira A: la respuesta nombra B. Lo mismo con `proposals show` y `accept`.
2. **Negativo:** tras retirar A, el registro de B en `export` es idéntico byte a byte, `search` y `get` lo devuelven igual, y no hay recibo ni retirada nueva sobre B.
3. **Negativo:** sin enlaces, la salida dice que ningún recuerdo lo declaró. No dice que no dependía nada.
4. **Negativo:** ninguna salida contiene una orden de retirada preparada para B ni ofrece retirarlo (se compara la salida completa con la esperada).
5. **Negativo:** `rests_on` hacia un recuerdo inexistente, de otro espacio, retirado o hacia sí mismo se rechaza y no guarda nada. Inexistente y ajeno responden igual.
6. **Negativo:** la propuesta con enlace no cambia nada hasta que se acepta; rechazada, no deja enlace.
7. **Negativo:** un B retirado no aparece en la lista, tampoco si solo lo oculta el registro de retiradas (SC-014, regla 8).
8. Ni la base ni el enlace contienen texto de B fuera de su registro: tras retirar B, su texto no está en ninguna tabla nueva.
9. La lista respeta su límite y dice cuántos quedan fuera.
10. **Negativo:** un enlace nunca produce el borrado en cascada de `derived_from`.
11. Tras `restore`, la respuesta dice que los enlaces no viajaron, no que no los había.

## Cómo se mediría si aporta

**Antes de construir**, con la medida ya prerregistrada y sin sesiones de más: la pregunta del impreso (`q3`) en el modo Cortex, con el recuento que no cuenta «NADA», sobre 22 mundos. Umbral propuesto, a congelar antes de mirar:

| Mundos en que Cortex usa el impreso o el canal | Lectura |
|---|---|
| 2 o menos | No hay margen: el asistente ya lo resuelve. No construir |
| De 3 a 4 | Dudoso: decide la dueña |
| 5 o más | Hay hueco: construir un prototipo |

**Con prototipo**, en otro prerregistro y con su propio permiso: Cortex con enlace frente a Cortex sin él. Aporta si baja el uso de lo colgado sin perder más de lo vigente. Se informan también cuántos enlaces debidos se declararon, cuántos sobraban y cuántas revisiones pide. Con 22 mundos solo se ve una diferencia grande.

Ninguna de las dos dice si a una persona le sirve. Para eso, la escena 1 observada con datos inventados: ¿encuentra lo colgado y decide sin ayuda? Y en la frase del banco el «mientras» es explícito; en la vida real casi nunca se dice, así que la cifra sería un techo.

## Decisiones para la dueña

Además de confirmar o corregir las tres escenas.

| Nº | Decisión | Opciones | Recomendación |
|---|---|---|---|
| 1 | ¿Se construye? | (a) Esperar al resultado de `q3` y aplicar el umbral. (b) Construir ya. (c) No hacer nada | **(a)** |
| 2 | ¿Quién declara el enlace? | (a) La persona, y el asistente en una propuesta que ella ve. (b) Solo la persona | **(a)**: con (b) casi nunca se declarará |
| 3 | ¿Dónde se enseña? | (a) Al retirar y a petición. (b) Además, una marca en la búsqueda | **(a)**: una marca permanente empuja a olvidar |
| 4 | ¿Cadenas? | (a) Solo lo que se apoya directamente. (b) Toda la cadena hasta un límite | **(a)** |
| 5 | ¿Y la copia exportada? | (a) El enlace no viaja y `restore` lo dice. (b) Viaja: formato nuevo y enmienda a [A5](SC-007-A5-withdrawal-manifest-restore.md) | **(a)** para el prototipo; (b) antes de usar datos reales |
| 6 | Las copias declaradas con `derived_from` ya se borran solas. ¿La regla fija las alcanza? | (a) No: una copia del texto retirado no es una dependencia; se deja como está. (b) Sí: enmienda a [A1](SC-007-A1-source-withdrawal-slice.md) | **(a)** |
