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
"# ChatBot" 
