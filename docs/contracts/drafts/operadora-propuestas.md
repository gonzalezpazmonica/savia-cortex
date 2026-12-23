# Que Cortex reciba propuestas de recuerdo: lo que tienes que decidir

**BORRADOR SIN FIRMAR. Nada de esto está concedido ni construido.** Hoy Cortex solo deja que un asistente lea.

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
| 5 | La propuesta de cambios #84 (que un texto retirado no vuelva al restaurar) se hizo sin permiso de trabajo registrado | A) Regularizarla diciendo que es a posteriori, tras repetir una prueba sin red: menos de una sesión. B) Rehacerla bajo permiso: una sesión, mismo resultado. C) Cerrarla: el texto retirado puede volver. Regularizar (A o B) exige confirmar los puntos abiertos de [su especificación](../../specs/SC-007-A5-withdrawal-manifest-restore.md#open-points-for-the-operator): si la lista de retiradas omite el registro del motivo (así está redactado) y los detalles del código de control y de los errores | A, y antes de la orden de aceptar |
| 6 | #84 cambia la primera especificación (SC-006) | A) Aprobar la enmienda: solo lectura tuya. B) Dejarla pendiente: el papel dice una cosa y el programa otra. C) Reescribir la especificación: rompe lo que ya aprobaste | A |
| 7 | ¿Apruebas la [enmienda de SC-008](../../specs/SC-008-A1-acceptance-gaps.md), la especificación de las propuestas? Dice que el texto se borra al aceptar o fallar, con qué fichero de permisos e identidad se acepta y que cada cola vale para una sola base. Sin ella el permiso de la decisión 1 no se puede conceder | A) Aprobarla: solo lectura tuya; programarla ya está contado en la decisión 1. B) Pedir cambios: un rato más de redacción antes de conceder nada. C) No: no habrá propuestas, y la decisión 1 queda en No | A |

Con #84, para restaurar una copia tendrás que guardar aparte un código corto y la lista de retiradas; sin ellos no se restaura nada.

Detalle técnico: [permiso propuesto](EC-04-S5-S7-draft.md), [huecos encontrados](G2-proposal-gaps.md), [cobertura de #84](EC-06-A5-coverage-draft.md), [enmienda](../../specs/SC-006-A2-withdrawal-gate-restore.md).
