# Revisar la limpieza por lotes

Las notas son inventadas y van a una carpeta temporal: tu memoria no se toca. No abras antes los demás ficheros de esta carpeta.

**Empezar.** En la raíz del repositorio, con Node 22.16 o posterior (en una copia recién bajada, antes `npm ci --ignore-scripts`):

```sh
node --experimental-strip-types research/prototypes/revisar-lotes/preparar.ts
```

Lanza la orden `bash .../abrir.sh` que te da, confía en la carpeta y escribe «enséñame la limpieza pendiente».

**Qué vas a ver.** 24 tarjetas, en cuatro lotes. Cortex abre un formulario; cada número es una tarjeta, con una o dos notas. Si faltan líneas, elige «leer». Contesta lo que harías si fuera tu memoria; si no quieres decidir, elige «dejar para luego». Contesta todas: una en blanco deja la revisión a medias. `Accept` aplica lo contestado. Después pide «el siguiente tipo».

**Parar.** `Esc` cierra el formulario sin cambiar nada (se pierde lo marcado en él). `/exit` sale. Para seguir, lanza el mismo `abrir.sh`; no vuelvas a preparar.

**Después.** Cuando hayas terminado:

```sh
node --experimental-strip-types research/prototypes/revisar-lotes/puntuar.ts <carpeta>
```

Verás el resultado en pantalla. Luego puedes borrar la carpeta.
