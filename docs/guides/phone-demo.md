# Ver la primera pantalla en el móvil (datos inventados)

Es una prueba de [SC-012](../specs/SC-012-phone-approval-page.md): las escenas 1 y 2, ver una propuesta inventada y guardarla o descartarla.

**Qué no hace todavía**

- No guarda nada en ninguna memoria ni abre ninguna base de datos. Al parar, todo se olvida.
- Esta forma **no tiene cifrado (TLS) ni emparejamiento.** Por eso solo escucha en `127.0.0.1` y se niega a escuchar en cualquier otra dirección, también por la VPN. No la uses con datos reales. Para verla por la VPN, con cifrado y emparejamiento, sigue [la otra guía](phone-vpn.md).
- No tiene «Anotar algo» (el final de la escena 2), ni buscar, ni historial.
- Mientras está en marcha, cualquier programa del ordenador puede usarla. Con el cable puesto como se explica abajo, también cualquier aplicación del móvil.

## Qué necesitas

- Un móvil **Android** con Chrome y un cable USB de datos.
- En el ordenador: Node.js 22.16.0 o posterior, este repositorio en la rama de la prueba, y `adb` (paquete «Android SDK Platform-Tools»). Cortex no lo instala.

Con un iPhone no hay un camino equivalente por cable: usa [la guía por VPN](phone-vpn.md).

## Pasos

1. En el móvil, activa las opciones de desarrollador (Ajustes, «Acerca del teléfono», pulsa siete veces «Número de compilación») y dentro de ellas activa «Depuración por USB». Los nombres cambian un poco según la marca.
2. Conecta el móvil al ordenador con el cable y acepta en el móvil «¿Permitir depuración por USB?».
3. En el ordenador, dentro de la carpeta del repositorio:

```sh
npm ci --ignore-scripts
npm run cortex -- phone serve
```

4. Deja esa ventana abierta. En otra ventana, comprueba que el móvil aparece y une los dos puertos:

```sh
adb devices
adb reverse tcp:8765 tcp:8765
```

5. En Chrome del móvil abre `http://127.0.0.1:8765`. Tiene que ser esa dirección exacta: con `localhost` no responde.
6. Para tener el icono «Memoria»: menú de Chrome (⋮), «Añadir a pantalla de inicio».
7. Escena 1: toca la propuesta, «Guardar», «Sí, guardar».
8. Escena 2: «Poner otra propuesta inventada», tócala, «Descartar», «Sí, descartar».

## Al terminar

1. En el ordenador, `adb reverse --remove tcp:8765`.
2. Pulsa Ctrl+C en la ventana del paso 3.
3. En el móvil, desactiva «Depuración por USB» y borra el icono «Memoria» si no lo quieres.

## Si no se ve

- «No se puede abrir tu memoria» o error de conexión: comprueba que la ventana del paso 3 sigue abierta y repite el paso 4 (se pierde al desconectar el cable).
- `adb devices` dice `unauthorized`: acepta el aviso en la pantalla del móvil.
- El puerto está ocupado: usa otro número en los dos sitios, por ejemplo `npm run cortex -- phone serve --port 8766` y `adb reverse tcp:8766 tcp:8766`. El número debe ser el mismo en el ordenador y en el móvil.

## Qué comprobar y decir

Si al leer cada pantalla sabes qué se va a guardar y de dónde dice que viene, si los botones quedan a mano con el pulgar y si algo sobra o falta. Las capturas automáticas no sustituyen a un móvil real ni a TalkBack.
