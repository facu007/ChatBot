# ChatterMate — entorno local

Este proyecto usa como base el repositorio oficial [chattermate.chat](https://github.com/chattermate/chattermate.chat), clonado en `chattermate.chat/`. La aplicación incluye frontend, API, PostgreSQL, Redis y workers.

## Arranque en Windows

1. Instalá e iniciá Docker Desktop para Windows.
2. Desde PowerShell, en esta carpeta, ejecutá:

   ```powershell
   .\start-chattermate.ps1
   ```

3. Abrí [http://localhost:3000](http://localhost:3000).

El primer arranque construye imágenes y puede tardar. El script crea `backend/.env` y `frontend/.env` desde los ejemplos si todavía no existen; no sobrescribe configuraciones locales existentes. Para parar los servicios: `docker compose down` desde `chattermate.chat/`. Para ver los registros: `docker compose logs -f`.

No abras `index.html` con doble clic (`file://`): las llamadas `/api/...` requieren la aplicación servida por HTTP. La dirección correcta de ChatterMate es `http://localhost:3000`, una vez iniciada la pila con Docker.

## Archivos anteriores

Los archivos `index.html`, `app.js`, `server.js` y `widget.js` pertenecen al prototipo Nexo anterior. Se conservan por ahora; el código base que se debe ejecutar y modificar es `chattermate.chat/`.

## Referencia del proyecto

Consultá [chattermate.chat/README.md](chattermate.chat/README.md) para la documentación, configuración y licencia Apache-2.0 del proyecto original.

## Despliegue del prototipo Nexo en Vercel

Vercel debe recibir la carpeta completa del proyecto, no solo `index.html`: el frontend usa `app.js`, `styles.css`, `widget.js` y la API definida en `server.js`. `api/[...path].js` conecta las rutas `/api/...` de Vercel con ese servidor. Configurá `Root Directory` en la carpeta que contiene este `README.md`, `Framework Preset` como `Other`, y dejá vacíos `Build Command` y `Output Directory`. Después, redeployá desde Git o con Vercel CLI desde esta carpeta.

En Vercel, agregá `OPENAI_API_KEY` como variable de entorno para activar respuestas con IA. Sin esa clave, el asistente sigue respondiendo con la información configurada en el negocio. El archivo de datos local no puede usarse como almacenamiento persistente en Vercel: esta adaptación usa `/tmp` para que las rutas API puedan ejecutarse, pero esos datos son temporales y no se comparten entre instancias. Para conservar cuentas y datos de negocio entre despliegues/instancias, hace falta conectar una base de datos persistente antes de usarlo como producción.
"# ChatBot" 
