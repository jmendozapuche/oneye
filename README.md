# OnEYE

Un evento en vivo, muchas cámaras. Los asistentes transmiten con su teléfono y cada
espectador elige desde qué ángulo mirar.

Es un prototipo para responder una pregunta en un evento real: **¿la gente cambia de cámara?**

## Qué hace

- **Organizador:** crea el evento y recibe un QR para las cámaras y un enlace para el público. Puede retirar cámaras, borrar comentarios, terminar el evento y ver los resultados.
- **Cámara:** escanea el QR y transmite desde el navegador, sin instalar nada.
- **Público:** ve todas las cámaras, cambia de ángulo y comenta, sin registrarse.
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

1. Crea el evento y guarda la dirección del panel: es la única forma de volver a él.
2. Consigue de 5 a 10 personas en puntos distintos, con batería y datos móviles.
3. Comparte el enlace del público con gente que **no** esté en el lugar.
4. Mira "Cambian de cámara" en el panel. Solo cuenta a quienes tuvieron 2 o más cámaras a la vez.
5. Anota los resultados ese día: los eventos se borran a las 24 horas de crearse.

## Configuración

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | 3000 | Web y señalización |
| `RTC_PORT` | 44444 | Video y audio (UDP y TCP) |
| `ANNOUNCED_IP` | IP local | Dirección a la que se conectan los navegadores |
| `MAX_CAMERAS` / `MAX_VIEWERS` | 12 / 100 | Límites por evento |
| `DATA_FILE` | `data/events.json` | Eventos, comentarios y métricas |
| `TLS_CERT` / `TLS_KEY` | | HTTPS sin Caddy |

## Cómo funciona

El servidor (Node + [mediasoup](https://mediasoup.org)) recibe un solo envío de cada teléfono
y lo reparte. Cada cámara manda tres calidades: el espectador recibe en alta la que eligió y
en miniatura las demás, y por eso el cambio es inmediato. El video no se graba.

- `server/store.js`: eventos y métricas
- `server/room.js`: sala, permisos y reparto de video
- `client/link.js`: conexión y reconexión
- `client/watch.js`, `client/camera.js`, `client/main.js`: pantallas

`npm test` recorre todo con navegadores reales y cámaras simuladas (la primera vez:
`npx playwright install chromium`).

## Límites conocidos

- Todo corre en un solo proceso de medios. Los límites por defecto son prudentes, no medidos: falta una prueba de carga.
- Las cámaras no están sincronizadas entre sí; puede haber una pequeña diferencia al cambiar.
- Cualquiera puede crear eventos, y todos aparecen en la lista pública.
- Retirar una cámara bloquea ese navegador, no a la persona: con el QR podría volver desde otro.
- No hay cuentas, grabación, moderación automática ni canales de TV.
