# Que Cortex reciba propuestas de recuerdo: lo que tienes que decidir

**BORRADOR SIN FIRMAR. Nada de esto está concedido ni construido.** Hoy Cortex solo deja que un asistente lea.

> **Actualización del 24 de diciembre de 2026.** La operadora aprobó la enmienda SC-008 A1 y las reglas de la #87 («Sí, aprobarlas»); ver el [recibo](../receipts/EC-04-S5b-S7-grant.md). Lo que sigue es el texto tal como se preguntó.

## Qué podrá hacer

Un asistente conectado a Cortex podrá **proponer** guardar una nota o retirar una. La propuesta queda en una cola aparte. Tú la ves, y la aceptas o la rechazas con una orden en tu ordenador. Si no haces nada, caduca a los 7 días. El asistente puede preguntar en qué quedó.

## Qué no podrá hacer nadie sin ti

Por la conexión con Cortex, el asistente no puede aceptar, editar ni escribir en tus recuerdos.

**Con una excepción importante:** si ese asistente puede ejecutar órdenes en tu ordenador con tu usuario (Claude Code puede), puede aceptar su propia propuesta, o guardar notas sin proponer nada. Tu aprobación cierra una puerta, no la casa. Ver la decisión 3.

## Un ejemplo, de principio a fin (datos inventados)

1. Le dices al asistente: «apunta que el invernadero de prueba no baja de 12 grados».
2. El asistente lo propone. Cortex contesta «pendiente». Si buscas, todavía no aparece.
3. Tú escribes la orden `proposals list` y después `proposals show` con su número. Ves el texto exacto, de dónde dice que viene y una huella (un código que cambia si cambia el texto).
4. Si está bien, `proposals accept` con el número y la huella. Ahora sí aparece al buscar. Si no, `proposals reject` y el texto se borra.
5. El asistente pregunta y le responden «aceptada».

## Decisiones

Cada «sesión» es un bloque de trabajo de hasta cuatro horas de agente, sin llamadas de pago, más tu revisión.

| # | Pregunta | Opciones y coste | Recomendación |
|---|---|---|---|
| 1 | ¿Concedes las propuestas? | A) Sí, corrigiendo antes los fallos: 4 sesiones como tope, si alguna no cabe se parte y vuelves a decidir. B) Solo la primera mitad (correcciones y proponer): 2 sesiones, pero todavía no podrías aceptar nada. C) No: coste cero, sigues escribiendo tú las notas | A |
| 2 | Al aceptar una propuesta, ¿qué pasa con la copia de la cola? | A) Se borra el texto y queda la huella: incluida en la sesión de correcciones. B) Se borra cuando retires la nota: más trabajo y más formas de fallar. C) Se queda: gratis, y «retirar» deja de borrar | A |
| 3 | ¿Qué haces con la excepción? | A) La aceptas: gratis, sin protección. B) Le prohíbes esas órdenes en los permisos del asistente: un rato de ajuste, frena descuidos pero se puede rodear. C) Usas para Cortex un asistente sin terminal: protege, pierdes comodidad. D) Aprobación con clave propia: protege, varias sesiones más y una clave que puedes perder | B mientras sean datos de prueba; C o D antes de guardar algo que importe |
| 4 | ¿Se prueba con tu asistente real? | A) No: el permiso actual lo deja «sin probar». B) Sí, una prueba a mano con datos inventados: una sesión corta, usa un modelo y red, y necesita permiso aparte | B |
| 5 | La propuesta de cambios #84 (que un texto retirado no vuelva al restaurar) ya está fusionada (23 de diciembre) y se hizo sin permiso de trabajo registrado | A) Regularizarla diciendo que es a posteriori, tras repetir una prueba sin red: menos de una sesión. B) Revertir la fusión y rehacerla bajo permiso: una sesión más la reversión, mismo resultado; mientras tanto el texto retirado puede volver. C) Revertir la fusión y dejarlo así: el texto retirado puede volver. Con B o C, las copias exportadas desde la fusión no se pueden restaurar con el programa anterior: hay que exportarlas de nuevo. Regularizar (A o B) exige confirmar los puntos abiertos de [su especificación](../../specs/SC-007-A5-withdrawal-manifest-restore.md#open-points-for-the-operator): si la lista de retiradas omite el registro del motivo (así está redactado) y los detalles del código de control y de los errores | A, y antes de la orden de aceptar |
| 6 | #84 cambia la primera especificación (SC-006) | A) Aprobar la enmienda: solo lectura tuya. B) Dejarla pendiente: el papel dice una cosa y el programa otra. C) Reescribir la especificación: rompe lo que ya aprobaste | A |
| 7 | ¿Apruebas la [enmienda de SC-008](../../specs/SC-008-A1-acceptance-gaps.md), la especificación de las propuestas? Fija qué se borra, con qué permisos se acepta, para qué base vale cada cola y qué pasa si aceptar se interrumpe a medias. Está contado abajo, en «Qué cambia». Sin ella el permiso de la decisión 1 no se puede conceder | A) Aprobarla: solo lectura tuya; programarla ya está contado en la decisión 1. B) Pedir cambios: un rato más de redacción antes de conceder nada. C) No: no habrá propuestas, y la decisión 1 queda en No | A |

## Qué cambia si apruebas la enmienda (decisión 7)

1. Al aceptar una propuesta, su texto se borra de la cola. La nota queda en tus recuerdos.
2. También se borra si la propuesta falla (caducidad de tu permiso, la nota cambió entretanto o restauraste). Rechazada o caducada ya se borraba.
3. Para aceptar usas el mismo fichero de permisos con el que arrancaste el asistente. Si ese permiso ha caducado, la propuesta queda «fallida».
4. El cambio se guarda siempre a nombre de quien lo propuso, no con otro nombre tuyo.
5. Cada cola vale para una sola base de recuerdos. Si mueves o copias la base a otro sitio, necesitas una cola nueva. Si Cortex no puede leer la base, la cola no hace nada hasta que pueda.
6. Si restauras una copia en el mismo sitio, todo lo que estaba pendiente en la cola se da por fallido, también lo de otros espacios de permisos que la usen, aunque no le indiques dónde está la cola. Para eso Cortex guarda una marca interna en la base, nueva en cada restauración. Restaurar en otro sitio sigue funcionando como hasta ahora.
7. Si aceptar se interrumpe a medias (se apaga el ordenador), la siguiente vez que Cortex toque la cola (también si es el asistente al proponer o preguntar) mira si la nota llegó a guardarse. Si se guardó, la propuesta dice «aceptada», aunque hayan pasado los 7 días, y ya no se puede rechazar (para quitar la nota la retiras). Si no se guardó, sigue pendiente y caduca o se rechaza como cualquier otra. Mientras se está aceptando una, las demás órdenes sobre la cola esperan unos segundos o piden que lo intentes luego.
8. Si tu base es de antes de este cambio, todavía no tiene la marca. Ejecuta una orden de Cortex sobre ella (por ejemplo una búsqueda) y vuelve a arrancar el asistente antes de que el asistente pueda proponer. Sin eso, las órdenes de proponer no aparecen.

**Ejemplo (inventado).** Aceptas la nota del invernadero y el ordenador se apaga justo después de guardarla. Diez días más tarde pides la lista: la propuesta aparece como «aceptada», no como «caducada», porque la nota está en tus recuerdos.

Dos casos raros que quedan sin cubrir:

- Si además se pierde la base justo entre el apagón y la siguiente consulta, y restauras una copia, la propuesta dirá «fallida por restauración» aunque la copia traiga la nota.
- No se detecta que pongas a mano una copia antigua del fichero de la base en el mismo sitio, sin usar la restauración de Cortex.

Desde que se fusionó #84, para restaurar una copia tendrás que guardar aparte un código corto y la lista de retiradas; sin ellos no se restaura nada.

Detalle técnico: [permiso propuesto](EC-04-S5-S7-draft.md), [huecos encontrados](G2-proposal-gaps.md), [cobertura de #84](EC-06-A5-coverage-draft.md), [enmienda](../../specs/SC-006-A2-withdrawal-gate-restore.md).
