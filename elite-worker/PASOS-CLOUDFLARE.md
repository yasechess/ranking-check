# Activar el candado de la clase Elite (unos 10 minutos, gratis)

1. Crea una cuenta gratis en https://dash.cloudflare.com/sign-up (no pide tarjeta).
2. En el menú de la izquierda: **Storage & Databases → Workers KV → Create a namespace**. Nombre: `ELITE`. Crear.
3. Menú: **Compute (Workers) → Workers & Pages → Create → Start with Hello World**. Nombre del Worker: `check-elite`. Pulsa **Deploy**.
4. Pulsa **Edit code**. Borra todo el código que trae y pega el contenido de este archivo:
   https://raw.githubusercontent.com/yasechess/ranking-check/main/elite-worker/worker.js
   Pulsa **Deploy** (arriba a la derecha).
5. Vuelve al Worker → pestaña **Settings → Bindings → Add → KV namespace**.
   - Variable name: `ELITE` (exactamente así, en mayúsculas)
   - KV namespace: `ELITE`
   Guardar / Deploy.
6. Copia la dirección del Worker (algo como `https://check-elite.TU-USUARIO.workers.dev`) y pégamela en el chat.

Yo la conecto a la web y lo pruebo.

## Cómo se usa cada domingo
- Entra en la web → **Clase Elite → Entrar con Lichess** con tu cuenta YasseQuesada.
- Verás el **Panel del entrenador**: pega el link de la clase y pulsa **Publicar link**.
- Solo los ganadores de esa semana lo ven al entrar con su Lichess. El lunes deja de mostrarse solo.
