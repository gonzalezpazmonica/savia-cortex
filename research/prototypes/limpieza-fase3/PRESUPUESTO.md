# Presupuesto de la fase 3

**Nada de esto está autorizado ni ejecutado.** Las cifras de tokens son una estimación: no se ha llamado a ningún modelo. Lo único contado es lo que sale de correr el arnés con un modelo inventado (llamadas y bytes de texto).

## Cuentas

### Contado sin modelo (3 mundos simulados)

| Por mundo | Cifra |
|---|---|
| Notas | 36 a 40 |
| Preguntas | 30 a 32 |
| Llamadas del producto al modelo, al limpiar | 234 (701 en 3 mundos) |
| Texto de esas llamadas (bytes/3) | 75 000 tokens (224 000 en 3) |
| Examen de entrada, una sola vez | 360 llamadas, 81 000 tokens de texto |

### Supuesto, sin medir

| Qué | Bajo | **Central** | Alto | De dónde sale |
|---|---|---|---|---|
| Lo que añade el programa del modelo a cada llamada del producto, además del texto | 300 | **2 000** | 15 000 | Sin medida. Se pide sin herramientas y con una instrucción de sistema de una línea |
| Una sesión de preguntas (30 a 32, leyendo la memoria) | 25 000 | **130 000** | 390 000 | La única medida propia, de [confianza](../confianza/PREREGISTRO.md), fue de unos 20 000 por sesión, con muchas menos consultas. Cada vuelta reenvía el contexto |
| La sesión en que el asistente ordena sus ficheros | 72 000 | **180 000** | 480 000 | Sin medida |

Cada llamada del producto cuesta entonces `texto (320) + respuesta (30) + añadido`: unos 650, **2 350** o 15 350 tokens.

### Por versión, 60 mundos, caso central

| Versión | Cuenta | Tokens |
|---|---|---|
| Sin limpiar | 60 × 1 sesión × 130 000 | 7,8 M |
| Solo reglas (dos aprobadoras) | 60 × 2 × 130 000; limpiar cuesta 0 | 15,6 M |
| Reglas y modelo (dos aprobadoras) | limpiar 60 × 234 × 2 350 = 33,0 M; examen 360 × 2 260 = 0,8 M; preguntas 15,6 M | 49,5 M |
| Ficheros ordenados | ordenar 60 × 180 000 = 10,8 M; preguntas 7,8 M | 18,6 M |
| **Total** | | **92 M** |

| | Bajo | Central | Alto |
|---|---|---|---|
| Ensayo, 3 mundos | 1,3 M | **5,3 M** | 25 M |
| Completo, 60 mundos | 23 M | **92 M** | 390 M |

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
| Ensayo | (2,5 M × 3) + (2,9 M × 0,60) | **unos 9** |
| Completo | (34 M × 3) + (58 M × 0,60) | **unos 137** |

Son precios de API. Con una tarifa plana a través de Claude Code no se facturan así: lo que se gasta es cuota, y el tope que importa es el de tokens. Con Haiku 5.5 saldría unas veinte veces menos, pero mediría a Haiku, también como asistente.

## Tiempo

El arnés va de un mundo en uno y el producto pregunta de una llamada en una. Suponiendo 5 segundos por llamada (sin medir), limpiar un mundo son unos 18 minutos: **el ensayo, alrededor de 1,5 horas; el completo, más de un día**, repartible porque sigue donde iba. La caducidad del permiso tiene que dar para ello.

## Propuesta: primero el ensayo

Son 3 mundos que no cuentan en la medida (`w60` a `w62`), con este permiso:

```json
{"provider": "anthropic", "model": "<id exacto del modelo>", "purpose": "ensayo de la medida de limpieza con datos inventados",
 "expires": "<fecha y hora ISO>", "pilot": true, "max_sessions": 40, "max_tokens": 10000000, "max_requests": 3000,
 "currency": "USD", "max_cost": 30, "max_session_cost": 2, "usd_per_million_tokens": 4, "margin_tokens": 200000,
 "unverified_first_call": "Qué modelo contesta solo se sabe después de cada llamada: la primera que conteste otro, y en una sesión también la que puede haber salido antes de leerla, pueden ir a otro modelo, se pagan y cuentan en los topes; después no sale ninguna más.",
 "worlds_sha256": "fc80945372e9e3eeca6e2baae1781e841fe94ad408ab158df13bfd10d5b69fd8"}
```

El completo lleva `"pilot": false`, `"max_sessions": 581` y topes que **se fijan con lo que dé el ensayo**. Como referencia, para el caso central: `max_tokens` 130 M, `max_requests` 40 000 y `max_cost` 300.

Qué comprueba el arnés antes de llamar:

- `provider` solo puede ser `anthropic` (la API propia, en su dirección). Se pregunta al programa con `claude auth status`: si no hay sesión iniciada, si iría por otro proveedor o si hay ajustes de administrador, no se llama.
- **Transporte.** Si la configuración global del programa (`~/.claude.json` y los `settings` de la persona) fija un proxy, un socket u otra dirección, o no se puede leer, no se llama. El programa se lanza además con una lista cerrada de variables, sin claves de API ni proxies, y con la dirección fijada por encima de su configuración. **El límite:** por dónde sale de verdad una llamada no se puede demostrar sin hacerla; un proxy transparente, la resolución de nombres o la red de la máquina no se ven desde aquí.
- `model` es el id exacto, no un alias. `pilot` es `true` o `false`, `expires` un texto y las cifras, números y no texto.
- **El modelo no se puede preguntar antes de llamar sin pagar.** Se lee de lo que contesta, en cada llamada del producto y en cada vuelta de una sesión: a la primera que diga otro modelo, o a la respuesta que no diga ninguno, no sale ninguna más. En una sesión puede haber salido ya la petición siguiente, que no se puede cortar. Lo gastado cuenta en los topes y, si era del producto, esa carpeta no se reutiliza. `unverified_first_call` tiene que decirlo con esas palabras.

`usd_per_million_tokens` es con lo que el arnés pone precio a lo que no informa de dinero.

### Cómo se cortan los máximos, y el margen

`max_tokens`, `max_requests`, `max_cost` y `max_sessions` son máximos. Una petición que ya ha salido no se puede cortar, así que antes de cada una se aparta `margin_tokens` (y su precio):

- **Llamadas del producto**, también las del examen: pasan una a una por [puerta.mjs](puerta.mjs), que no deja salir la que no cabe.
- **Sesiones:** el arnés suma lo que declara cada vuelta y corta el programa mientras aún cabe la petición que puede haber salido ya. Una sesión no empieza sin sitio para dos peticiones (la que lee y la que puede haber salido para entonces), con sus tokens y su precio, ni sin dinero para `max_session_cost` más el margen.
- **El margen que autoriza quien firma el permiso** es, como mucho, una petición: `margin_tokens` tokens, su precio, y ese precio por encima de `max_session_cost` en una sesión. Los totales no pasan de sus máximos **mientras ninguna petición gaste más que `margin_tokens`**. Ponga ahí la ventana de contexto del modelo, según su página oficial (en el ejemplo, 200 000). Si una gasta más, se para en ella y el informe lo dice.
- Lo que el programa gaste por su cuenta sin anunciarlo en una vuelta solo se conoce al acabar la sesión. **A comprobar en el ensayo:** que cada vuelta declare toda su salida; si declara menos, el corte de la sesión llega tarde por la diferencia.
- **Si el proceso muere**, `<permiso.json>.open` dice qué estaba gastando: el arranque siguiente, antes de lanzar nada, cobra lo que anotó la puerta o, de una sesión, las vueltas leídas más un margen. Ese arranque tiene que usar la misma `--out`. Lo mismo se cobra a una sesión que acaba sin resultado.
- El examen no se sigue a medias: cortado por un tope, el arranque siguiente lo repite entero.

Desde la raíz, con `npm ci` hecho y Node 22.16 o posterior, y `--out` fuera del repositorio:

```sh
node --experimental-strip-types research/prototypes/limpieza-fase3/arnes.ts --permit <permiso.json> --claude <ruta de claude> --out <carpeta nueva>
```

Repetir la misma orden sigue donde iba. Al llegar a un tope se para; con un tope mayor en el mismo fichero de permiso, continúa. Si el proceso se mató, hay que borrar antes `<permiso.json>.lock` y `<carpeta>/run.lock` (no `<permiso.json>.open`), tras comprobar que no queda nada en marcha, y en la bandeja puede quedar el `.lock` de los recibos junto a `<carpeta>/model.json`. Con `--simulated` en lugar de `--permit` y `--claude` se ensaya sin modelo.

Si falla la cuenta o el proveedor (cuota, sesión sin iniciar, programa que no responde), el arnés se para con `"stopped": "provider"` en `report.json`, **sin excluir ningún mundo**: con el servicio de vuelta, la misma orden sigue. Lo gastado en los intentos fallidos cuenta para los topes.

## Qué se aprende si se para en el ensayo

- Cuántos tokens cuesta de verdad una llamada y una sesión, y con ello el presupuesto real del completo.
- Si el modelo aprueba el examen, y en qué. Si no aprueba nada, la versión con modelo no propone nada y el completo no tiene sentido.
- Si el montaje funciona con el programa real: herramientas, respuestas legibles, que el asistente pueda editar sus ficheros.
- Si hay margen: si sin limpiar ya se contesta casi todo bien, 60 mundos no van a mostrar nada.
- Cualquier retirado que reaparezca, que es un defecto aunque sea en 3 mundos.

**No se aprende** si limpiar ayuda: 3 mundos no dan veredicto (con 3 de 3 a favor, p = 0,125) y el arnés no lo emite.

Además, **sin gastar nada** se puede saber cuánto pierde «solo reglas» con cada aprobadora, porque no interviene ningún modelo: `--simulated` lo calcula sobre los 60 mundos (las cifras de los demás brazos de esa orden no dicen nada).
