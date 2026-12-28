# Contribuir a OnEYE

Todo se desarrolla y prueba en tu computadora. No necesitas Google Cloud ni ninguna clave.

```sh
npm install
npx playwright install chromium   # solo para las pruebas
npm run dev                       # http://localhost:3000
npm test
```

Para probar sin varios teléfonos, abre el enlace de cámara y el del público en pestañas distintas.

## Cómo proponer un cambio

1. Abre un issue si el cambio es grande, para acordar la idea antes de programar.
2. Haz un fork, crea una rama y envía un pull request pequeño, con un solo tema.
3. Añade o ajusta las pruebas y comprueba que `npm test` pase.

4. Acepta el [acuerdo para contribuir](CLA.md) en el pull request. Conservas tus derechos, y permites
   que tu aporte se incluya también en las licencias comerciales de OnEYE.

Cuenta qué viste al probarlo con teléfonos reales (modelo y navegador): es lo que más ayuda.

## Servidores

El repositorio no da acceso a ningún servidor. Si despliegas OnEYE, usas tu propia cuenta y
pagas tu propio consumo. No publiques direcciones, códigos ni archivos `.env` en issues o
pull requests.

## Dónde ayudar

- Pruebas en iPhone y en distintos Android, sobre todo la brújula y el sonido.
- Sincronización más precisa entre cámaras.
- Prueba de carga para medir cuánta gente soporta un servidor.
- Traducciones.
