# Ver la página en tu móvil por tu VPN (datos inventados)

Es una prueba de [SC-012](../specs/SC-012-phone-approval-page.md): conexión cifrada y emparejamiento. Las propuestas son inventadas. **No abre tu memoria** ni guarda nada en ella. Esto **no se ha probado en un móvil real**: solo en un navegador de pruebas en el propio ordenador. Tu móvil es justo lo que falta por comprobar.

## Qué no protege

- Un programa o un asistente que funcione en el ordenador con el **mismo usuario** que tú puede emparejar un «móvil» suyo, confirmarlo, o cambiar la página. El emparejamiento no lo impide.
- Quien tenga tu móvil **desbloqueado** puede decidir hasta que lo revoques.
- Quien consiga una **copia de la sesión** puede leer lo pendiente (no decidir).
- Una huella en la pantalla no demuestra que sea un móvil ni que seas tú.
- La VPN no la comprueba el programa: tú eliges la dirección.
- Como **no abre tu memoria**, tampoco prueba nada sobre cómo quedará protegida cuando la abra.
- **No es la opción B de la decisión 2 de SC-008** (una credencial de aprobación separada del asistente). Es una llave en el móvil para una página de prueba.

## Antes de empezar

- Hace falta tu permiso expreso para abrir un puerto en la VPN: SC-012 pide dejarlo por escrito (un contrato de ciclo) y todavía no está escrito.
- El móvil, conectado a la VPN. El ordenador, con Node.js 22.16.0 o posterior, `openssl` y este repositorio en la rama de la prueba.

## Pasos

Cada paso dice quién lo puede hacer. «Orquestadora» es el asistente que tiene una terminal en tu ordenador.

1. **Tú:** di que sí a abrir el puerto para esta prueba.
2. **Orquestadora:** mira la dirección de este ordenador en la VPN, el nombre de su interfaz (`ip -br address`) y el rango de la VPN. **Tú** confirmas que esa interfaz es la VPN.
3. **Orquestadora:** crea el certificado, en una carpeta nueva y fuera del repositorio. Sustituye `DIRECCION` por la del paso 2.

```sh
npm ci --ignore-scripts
sh scripts/phone_certificate.sh ~/cortex-phone-prueba DIRECCION
```

4. **Orquestadora:** escribe `~/cortex-phone-prueba/phone.json` con la dirección, la interfaz y el rango del paso 2 (son ejemplos):

```json
{"address": "10.8.0.1", "interface": "wg0", "port": 8765, "clients": ["10.8.0.0/24"], "cert": "server.crt", "key": "server.key"}
```

5. **Tú, con tu contraseña:** pon una regla del cortafuegos que deje entrar a ese puerto solo desde la VPN. La orquestadora te escribe la orden; con `ufw` es `sudo ufw allow in on wg0 from 10.8.0.0/24 to 10.8.0.1 port 8765 proto tcp`. Esa orden solo **permite**: no cierra nada por sí sola. Comprueba con `sudo ufw status verbose` que pone `Status: active` y `deny (incoming)`; si no, el resto de la red también llega al puerto y solo lo para el filtro de rangos del programa. Activar el cortafuegos afecta a todo el ordenador: decídelo antes de hacerlo.
6. **Orquestadora:** prepara el código y arranca la página. Deja esa ventana abierta.

```sh
npm run cortex -- phone pair --dir ~/cortex-phone-prueba
npm run cortex -- phone serve --dir ~/cortex-phone-prueba
```

7. **Tú:** pasa al móvil el fichero `~/cortex-phone-prueba/authority.crt` (por cable o por un medio tuyo) e instálalo como certificado de autoridad (CA).
   - Android: Ajustes, busca «certificado», «Instalar certificado», «Certificado de CA». El móvil avisa de que quien lo instala puede ver tu tráfico. La clave de esta autoridad se destruye al crearla, así que no puede firmar nada más.
   - iPhone: abre el fichero, instala el perfil en Ajustes y actívalo en «General», «Información», «Ajustes de confianza de certificados».
8. **Tú:** en el navegador del móvil abre `https://DIRECCION:8765`. **Si sale un aviso de seguridad, no pulses «continuar»**: para y cuéntalo. Significa que la prueba no vale.
9. **Tú:** escribe el código del paso 6 (dura 5 minutos; si caduca, la orquestadora saca otro) y ponle nombre al móvil.
10. **Tú:** lee la huella que sale en el móvil (tres grupos de cuatro). **Tú, o la orquestadora con lo que tú le dictes**, la escribís en el ordenador. Comparar es lo importante: no la copies de la pantalla del ordenador.

```sh
npm run cortex -- phone confirm --dir ~/cortex-phone-prueba AB12 CD34 EF56
```

11. **Tú:** pulsa «Ya lo he confirmado». Guarda una propuesta y descarta otra.
12. **Tú:** cierra el navegador, reinicia el móvil y vuelve a abrir la dirección. Tiene que entrar sin pedir código y sin avisos.
13. **Orquestadora:** enseña quién decidió (`phone history`) y los móviles (`phone devices`), siempre con `--dir ~/cortex-phone-prueba`.

Para tener el icono «Memoria», en el menú del navegador elige «Añadir a pantalla de inicio».

## Quitar un móvil y terminar

1. **Orquestadora:** `npm run cortex -- phone revoke --dir ~/cortex-phone-prueba ID` (el `ID` sale en `phone devices`). El móvil queda fuera en su siguiente toque.
2. **Orquestadora:** Ctrl+C en la ventana de la página. No queda ningún puerto abierto.
3. **Tú:** quita la regla del cortafuegos y borra el certificado del móvil (Android: «Credenciales de usuario»; iPhone: el perfil).
4. **Orquestadora:** borra `~/cortex-phone-prueba`.

## Si no se ve

- La página no arranca: el mensaje dice por qué (dirección, certificado, permisos o falta de código). No hay opción para saltárselo.
- No carga en el móvil: VPN conectada, regla del cortafuegos y dirección exacta, con `https`.
- «Este móvil ya no está autorizado»: se revocó, caducó (90 días) o no se confirmó en 10 minutos. Pide otro código.
