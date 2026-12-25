# Ensayo del ciclo completo con Claude Code

Cuenta cosas de pasada a Claude Code con Cortex conectado, aprueba las propuestas y pregunta en otras
sesiones. Sirve para comparar una rama con otra. Datos inventados. No es código del producto.

## Repetirlo sobre una rama

```sh
node --experimental-strip-types research/prototypes/ciclo-completo/arnes.ts --rama <revisión> --tandas 2
```

El ciclo entero cuesta unos 280 000 tokens y una tanda admite 250 000: `--tandas 2` autoriza dos, cada una con
su tope y anotada aparte. Sin ella se hace una sola y quedan preguntas sin hacer.

Para terminar una tanda cortada: `--completar tandas/<tanda>`. Vuelve a meter sus notas aprobadas, sin modelo,
y pregunta solo lo que faltó. Sirve también `--tope <n>` para bajar (nunca subir) el tope de la tanda.

Hace falta `npm ci --ignore-scripts` una vez y la orden `claude` con sesión iniciada. La rama se desempaqueta
aparte; su `package-lock.json` tiene que ser el de esta copia. El arnés y las preguntas son siempre los de esta
copia, así que solo cambia el producto.

El registro de gasto está en `~/.savia-cortex-ensayo/gasto.log` (`--registro <fichero>` para otro) y se crea
una sola vez con `--iniciar-registro`. Sin él no se lanza ninguna sesión. Otras opciones: `--sondeo` (una
pregunta a una memoria vacía), `--por-sesion <n>`, `--modelo`, `--salida <carpeta>`, `--claude <ejecutable>`.

## Qué hace

1. Instala un Cortex nuevo en una carpeta temporal con `scripts/install_local.sh --proposals` de la rama.
2. Lanza `claude -p` con `--mcp-config` y `--strict-mcp-config` hacia ese `mcp.json`, sin herramientas propias
   y sin leer ajustes ni instrucciones de la máquina.
3. Cuatro sesiones de contar: 15 datos dichos de pasada, y en la última se corrige uno y se retira otro.
4. Tras cada una, **el arnés** acepta todas las propuestas con `cortex proposals accept`. Esto no prueba que
   una persona apruebe ni que entienda lo que aprueba.
5. 21 preguntas en 7 sesiones de 3: 13 de encontrar con otras palabras, 6 de cosas que nunca se dijeron, la
   del dato corregido y la del retirado.

Deja en `tandas/<tanda>/` el informe (`tanda.md`) y los datos (`tanda.json`).

## Tope de gasto

El permiso está en `registro.ts`: 1 000 000 de tokens en total, 250 000 por tanda, hasta el 27-12-2026 a las
23:00. Se cuentan entrada, salida y caché. Antes de cada sesión se comprueba que la peor sesión vista quepa en
lo que queda. Un registro ausente, vacío o ilegible bloquea. Una sesión sin cifra cuenta como su reserva, y
una que pasa de 60 000 se corta en marcha.

## Cómo se puntúa

`acierto`; `callo` (dice que no está y sí se le dijo); `viejo` (da el valor corregido o retirado);
`equivocado` (un valor dicho para otra cosa); `invento` (un valor que nadie dijo, o cualquier valor para lo
que no se contó); `sin_respuesta`. La columna «Guardado» separa el fallo al guardar del fallo al buscar.

Las búsquedas de cada pregunta son las que el asistente declara como suyas y coinciden con una llamada real.

## Lector tonto

Antes de gastar se pasaron las preguntas a un lector que solo cuenta palabras comunes con cada frase contada,
y que se da por acertado aunque empate. Acierta 1 de 13 de encontrar, se calla en 2 de 6 de las que no están,
y falla las de corregido y retirado. Una prueba fija esas cifras.

## Límites

- Pocas notas: con más, buscar será más difícil.
- Tres preguntas por sesión: lo que devuelve una búsqueda puede ayudar a otra pregunta.
- Las instrucciones del asistente son fijas y cortas, y le piden proponer lo que se cuente de pasada. No le
  dicen cómo buscar.
- Sin pantalla: no prueba lo que ve la persona, ni un formulario de aprobación dentro de la conversación.
- El arnés no escribe en `~/.claude.json` ni registra nada con `claude mcp add`; lo que Claude Code anote por
  su cuenta al arrancar queda fuera de su control.
