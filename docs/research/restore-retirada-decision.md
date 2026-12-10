# Restore de un bundle anterior a la retirada: parada por decisión pendiente

Estado: sin arreglo de código. Necesita decisión de la operadora antes de implementar.
Origen: auditoría de Codex sobre `main` tras #74 (P1: «un bundle exportado antes de la retirada restaura el contenido retirado»).

## Qué ocurre

1. Se observa una fuente y se exporta el bundle.
2. Se retira la fuente (SC-007 A1).
3. Se restaura el bundle anterior en una base nueva: `get` devuelve el texto original.

## Por qué no hay arreglo mínimo

- La retirada vive en las tablas `withdrawals` y `withdrawal_sources` de la base de origen (`src/claims.ts:49-55`). La visibilidad sale de `hiddenRow`, que consulta esas tablas.
- El bundle lleva solo `schema_version`, `namespace`, `records`, `record_hashes` y `sha256` (`src/store.ts:520`). No lleva retiradas.
- `restoreLocked` solo admite un destino vacío (`TARGET_NOT_EMPTY`, `src/store.ts:567`). En la base nueva no existe registro de retiradas que consultar, así que no hay función de visibilidad con la que reconciliar.

## Cita de la spec (SC-007 A1)

- Regla 5: «Restore is unchanged from SC-006 and keeps withdrawals». Cubre un bundle exportado después de la retirada (`tests/sc007_a1_withdrawal.test.ts:340`).
- Fuera de alcance: «restoring a withdrawn item with a withdrawal mark». Nada sobre un bundle anterior a la retirada.

Tal como está escrita, esa restauración es una copia de seguridad antigua en una instancia nueva; la spec no la prohíbe.

## Opciones

- (a) Anexo A2 que amplíe el bundle con un manifiesto de retiradas, exportadas y restauradas, y fije qué pasa con los v1 antiguos (rechazar, o restaurar con advertencia). Toca SC-006 («Reject unsupported versions», `SC-006-deterministic-first-slice.md:23`). Un v1 ya exportado seguiría sin retiradas, así que no cierra el caso para bundles existentes.
- (b) Documentar que la retirada vale por instancia y que un bundle anterior no la hereda; cerrar el P1 como aceptado.
- (c) Registro de retiradas fuera de la base, compartido entre instancias: la spec no lo define; es decisión de arquitectura.

No se implementa ninguna hasta que se elija.
