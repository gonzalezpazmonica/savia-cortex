# Presupuesto de la fase 3

**Nada de esto está autorizado ni ejecutado.** Las cifras de tokens son una estimación: no se ha llamado a ningún modelo. Lo único contado es lo que sale de correr el arnés con un modelo inventado (llamadas y bytes de texto).

## Cuentas

### Contado sin modelo (3 mundos simulados)

| Por mundo | Cifra |
|---|---|
| Notas | unas 30 |
| Llamadas del producto al modelo, al limpiar | 213 (639 en 3 mundos) |
| Texto de esas llamadas, según el producto (bytes/3) | 59 000 tokens (178 044 en 3) |
| Examen de entrada, una sola vez | 360 llamadas, 81 000 tokens de texto |

### Supuesto, sin medir

| Qué | Bajo | **Central** | Alto | De dónde sale |
|---|---|---|---|---|
| Lo que añade el programa del modelo a cada llamada del producto, además del texto | 300 | **2 000** | 15 000 | Sin medida. Se pide sin herramientas y con una instrucción de sistema de una línea |
| Una sesión de preguntas (unas 23, leyendo la memoria) | 20 000 | **100 000** | 300 000 | La única medida propia, de [confianza](../confianza/PREREGISTRO.md), fue de unos 20 000 por sesión, con muchas menos consultas. Cada vuelta reenvía el contexto |
| La sesión en que el asistente ordena sus ficheros | 60 000 | **150 000** | 400 000 | Sin medida |

Cada llamada del producto cuesta entonces `texto (279) + respuesta (30) + añadido`: unos 610, **2 310** o 15 310 tokens.

### Por versión, 60 mundos, caso central

| Versión | Cuenta | Tokens |
|---|---|---|
| Sin limpiar | 60 × 1 sesión × 100 000 | 6,0 M |
| Solo reglas (dos aprobadoras) | 60 × 2 × 100 000; limpiar cuesta 0 | 12,0 M |
| Reglas y modelo (dos aprobadoras) | limpiar 60 × 213 × 2 310 = 29,5 M; examen 360 × 2 260 = 0,8 M; preguntas 12,0 M | 42,3 M |
| Ficheros ordenados | ordenar 60 × 150 000 = 9,0 M; preguntas 6,0 M | 15,0 M |
| **Total** | | **75 M** |

| | Bajo | Central | Alto |
|---|---|---|---|
| Ensayo, 3 mundos | 1 M | **4,5 M** | 22 M |
| Completo, 60 mundos | 19 M | **75 M** | 330 M |

La horquilla es de 17 veces. Para eso está el ensayo.

## Dinero

Precios de la [página oficial](https://platform.claude.com/docs/en/about-claude/pricing), consultada el 2026-12-29; la página no dice desde cuándo rigen. USD por millón de tokens:

| Modelo | Entrada | Escritura en caché (5 min) | Lectura de caché | Salida |
|---|---|---|---|---|
| Claude Sonnet 5.6 | 2 | 2,50 | 0,10 | 10 |
| Claude Haiku 5.5 (hasta 100 000 de entrada) | 0,10 | 0,125 | 0,01 | 0,50 |

Qué modelo se usa lo dice el permiso. Con Sonnet 5.6, suponiendo que las llamadas del producto son casi todo entrada sin caché (3 USD/M con la salida) y las sesiones casi todo lectura de caché (0,60 USD/M):

| | Cuenta, caso central | USD |
|---|---|---|
| Ensayo | (2,3 M × 3) + (2,25 M × 0,60) | **unos 8** |
| Completo | (30 M × 3) + (45 M × 0,60) | **unos 117** |

Son precios de API. Con una tarifa plana a través de Claude Code no se facturan así: lo que se gasta es cuota, y el tope que importa es el de tokens. Con Haiku 5.5 saldría unas veinte veces menos, pero mediría a Haiku, también como asistente.

## Tiempo

El arnés va de un mundo en uno y el producto pregunta de una llamada en una. Suponiendo 5 segundos por llamada (sin medir), limpiar un mundo son unos 18 minutos: **el ensayo, alrededor de 1,5 horas; el completo, más de un día**, repartible porque sigue donde iba. La caducidad del permiso tiene que dar para ello.

## Propuesta: primero el ensayo

Son 3 mundos que no cuentan en la medida (`w60` a `w62`), con este permiso:

```json
{"provider": "anthropic", "model": "<id exacto del modelo>", "purpose": "ensayo de la medida de limpieza con datos inventados",
 "expires": "<fecha y hora ISO>", "pilot": true, "max_sessions": 40, "max_tokens": 10000000, "max_requests": 2000,
 "currency": "USD", "max_cost": 30, "max_session_cost": 2, "usd_per_million_tokens": 4,
 "worlds_sha256": "6dffeee77fc374ea5878e51adc65515bcdf935ceb5ad5f00c62a965349d021ba"}
```

El completo lleva `"pilot": false`, `"max_sessions": 581` y topes que **se fijan con lo que dé el ensayo**. Como referencia, para el caso central: `max_tokens` 110 M, `max_requests` 30 000 y `max_cost` 300.

Qué comprueba el arnés antes de llamar:

- `provider` solo puede ser `anthropic` (la API propia, en su dirección). Se pregunta al programa con `claude auth status`: si no hay sesión iniciada, si iría por otro proveedor o si hay ajustes de administrador, no se llama.
- El programa se lanza con una lista cerrada de variables. No pasan claves de API ni variables de proxy: hace falta una sesión iniciada en el propio programa y salida directa.
- `model` es el id exacto, no un alias. `pilot` es `true` o `false`, `expires` un texto y las cifras, números y no texto.

`usd_per_million_tokens` es con lo que el arnés pone precio a las llamadas del producto, que no informan de dinero. Las sesiones sí informan del suyo.

Desde la raíz, con `npm ci` hecho y Node 22.16 o posterior, y `--out` fuera del repositorio:

```sh
node --experimental-strip-types research/prototypes/limpieza-fase3/arnes.ts --permit <permiso.json> --claude <ruta de claude> --out <carpeta nueva>
```

Repetir la misma orden sigue donde iba. Al llegar a un tope se para; con un tope mayor en el mismo fichero de permiso, continúa. Si el proceso se mató, hay que borrar antes `<permiso.json>.lock` y `<carpeta>/run.lock`, tras comprobar que no queda nada en marcha, y en la bandeja puede quedar el `.lock` de los recibos junto a `<carpeta>/model.json`. Con `--simulated` en lugar de `--permit` y `--claude` se ensaya sin modelo.

El tope de tokens no es exacto: se mira entre sesiones y entre parejas, así que la última sesión o pareja puede pasarse. **El examen de entrada es una sola entrega de 360 llamadas y no se corta a la mitad:** basta que quepa su estimación (81 000 tokens) para que empiece, y puede gastar unos 0,8 M en el caso central y 5,5 M en el alto.

Si falla la cuenta o el proveedor (cuota, sesión sin iniciar, programa que no responde), el arnés se para con `"stopped": "provider"` en `report.json`, **sin excluir ningún mundo**: con el servicio de vuelta, la misma orden sigue. Lo gastado en los intentos fallidos cuenta para los topes.

## Qué se aprende si se para en el ensayo

- Cuántos tokens cuesta de verdad una llamada y una sesión, y con ello el presupuesto real del completo.
- Si el modelo aprueba el examen, y en qué. Si no aprueba nada, la versión con modelo no propone nada y el completo no tiene sentido.
- Si el montaje funciona con el programa real: herramientas, respuestas legibles, que el asistente pueda editar sus ficheros.
- Si hay margen: si sin limpiar ya se contesta casi todo bien, 60 mundos no van a mostrar nada.
- Cualquier retirado que reaparezca, que es un defecto aunque sea en 3 mundos.

**No se aprende** si limpiar ayuda: 3 mundos no dan veredicto (con 3 de 3 a favor, p = 0,125) y el arnés no lo emite.

Además, **sin gastar nada** se puede saber cuánto pierde «solo reglas» con cada aprobadora, porque no interviene ningún modelo: `--simulated` lo calcula sobre los 60 mundos (las cifras de los demás brazos de esa orden no dicen nada).
