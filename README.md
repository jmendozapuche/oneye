# OnEYE

Un evento en vivo, muchas cámaras. Los asistentes transmiten con su teléfono y cada
espectador se mueve entre ellos como si fuera una sola escena.

![Una persona desliza para girar entre las cámaras de un partido y se acerca hasta las que están junto a la cancha](docs/demo.gif)

*OnEYE en funcionamiento con cinco cámaras. El partido es simulado.*

Es un prototipo para responder una pregunta en un evento real: **¿la gente cambia de cámara?**

## Qué hace

- **Organizador:** crea el evento y recibe un QR para las cámaras y un enlace para el público. Puede retirar cámaras, borrar comentarios, terminar el evento y ver los resultados.
- **Cámara:** escanea el QR y transmite desde el navegador, sin instalar nada. Solo dice si está cerca o lejos; la brújula deduce de qué lado graba.
- **Público:** desliza para girar entre las cámaras, pellizca para acercarse y comenta, sin registrarse.
- **Inicio:** lista los eventos en vivo por tema o cercanía.

## Probarlo en tu computadora

Requiere Node 22.12 o superior.

```sh
npm install
npm run dev
```

Abre http://localhost:3000. La cámara funciona en `localhost`; desde un teléfono hace falta
HTTPS, así que para eso usa el despliegue de abajo.

## Probarlo con teléfonos

Necesitas un servidor Linux con IP pública, Docker y un dominio que apunte a él. Abre los
puertos 80/tcp, 443/tcp, 44444/udp y 44444/tcp.

```sh
cp .env.example .env   # pon tu dominio y la IP pública
docker compose up -d --build
```

Caddy obtiene el certificado HTTPS solo. Las plataformas que solo publican HTTP (Vercel,
Netlify, Render) no sirven, porque el video usa el puerto 44444.

### En Google Cloud

Desde [Cloud Shell](https://shell.cloud.google.com), con un proyecto que tenga facturación activa:

```sh
./deploy-gcp.sh          # crea el servidor, con HTTPS y sin comprar dominio
./deploy-gcp.sh borrar   # lo elimina todo y deja de cobrar
```

### Guion para la prueba de campo

1. Crea el evento. Vuelves al panel desde el inicio, en el mismo navegador.
2. Consigue de 5 a 10 personas en puntos distintos, con batería y datos móviles.
3. Pide a las cámaras que apunten a la acción. Si alguna queda en el lado equivocado, corrígela en el panel.
4. Comparte el enlace del público con gente que **no** esté en el lugar.
5. Mira "Cambian de cámara" en el panel. Solo cuenta a quienes tuvieron 2 o más cámaras a la vez.
6. Anota los resultados ese día: los eventos se borran a las 24 horas de crearse.

## Contribuir

Lee [CONTRIBUTING.md](CONTRIBUTING.md). Todo se desarrolla y prueba en tu computadora, sin cuentas en la nube.

## Configuración

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | 3000 | Web y señalización |
| `RTC_PORT` | 44444 | Video y audio (UDP y TCP) |
| `ANNOUNCED_IP` | IP local | Dirección a la que se conectan los navegadores |
| `MAX_CAMERAS` / `MAX_VIEWERS` | 12 / 100 | Límites por evento |
| `CREATE_CODE` | | Si se define, se pide para crear eventos |
| `SOURCE_URL` | este repositorio | Código fuente que se enlaza en la página |
| `DATA_FILE` | `data/events.json` | Eventos, comentarios y métricas |
| `TLS_CERT` / `TLS_KEY` | | HTTPS sin Caddy |

## Cómo funciona

El servidor (Node + [mediasoup](https://mediasoup.org)) recibe un solo envío de cada teléfono
y lo reparte. Cada cámara manda tres calidades: el espectador recibe en alta la que mira, en
media las vecinas y en miniatura el resto, y por eso el paso es inmediato. El video no se graba.

**La escena.** Si todos apuntan a la acción, la brújula de cada teléfono dice de qué lado está; sin
brújula, el servidor le asigna un lado libre. El lugar de cada cámara da su ángulo y su distancia a la acción. Al girar, dos
videos vecinos se desplazan y se funden. Si hay un grupo de cámaras claramente más cercano
(1,5 veces o más), el zoom pasa a ellas; si no, solo amplía la imagen. No se generan vistas
intermedias: a mitad de camino se ve una mezcla de dos videos reales.

- `server/store.js`: eventos y métricas
- `server/room.js`: sala, permisos y reparto de video
- `client/link.js`: conexión y reconexión
- `client/compass.js`: de la brújula al lugar
- `client/scene.js`: geometría del giro y el zoom
- `client/watch.js`, `client/plan.js`, `client/sound.js`: escena, plano y mezcla de sonido
- `client/camera.js`, `client/main.js`: demás pantallas

`npm test` recorre todo con navegadores reales y cámaras simuladas (la primera vez:
`npx playwright install chromium`).

## Límites conocidos

- Todo corre en un solo proceso de medios. Los límites por defecto son prudentes, no medidos: falta una prueba de carga.
- La sincronización entre cámaras es aproximada: compensa la red de cada teléfono, pero no lo que tarda en capturar y comprimir, ni los navegadores sin `jitterBufferTarget`.
- La escena supone que todos apuntan a la acción. Si alguien apunta a otro lado o camina, el paso se nota más.
- Todos los eventos aparecen en la lista pública. Sin `CREATE_CODE`, cualquiera puede crearlos.
- Retirar una cámara bloquea ese navegador, no a la persona: con el QR podría volver desde otro.
- No hay cuentas, grabación, moderación automática ni canales de TV.

## Licencia

Copyright (C) 2026 jmendozapuche y colaboradores.

[AGPL-3.0](LICENSE): puedes usar, modificar y desplegar OnEYE libremente. Si ofreces una versión
modificada, incluso solo como servicio en internet, debes dar su código fuente a quienes la usen.
El pie de página ya enlaza al código; en tu versión, define `SOURCE_URL` con tu repositorio.

Para usarlo sin esas obligaciones hay una [licencia comercial](LICENSE-COMMERCIAL.md).
