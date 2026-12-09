# Activar el aviso del viernes (5 minutos)

1. Crea el token en Lichess (con tu cuenta YasseQuesada):
   https://lichess.org/account/oauth/token/create?scopes[]=msg:write&description=Check%20avisos%20del%20viernes
   Pulsa **Create**. Copia el token (empieza por `lip_`). No lo pegues en ningún chat.
2. En Cloudflare → Worker **check-elite1** → **Settings** → **Variables and secrets** → **Add**:
   - Type: **Secret**
   - Variable name: `LICHESS_TOKEN`
   - Value: pega el token → **Deploy**.
3. En **Settings** → **Trigger events** → **Add** → **Cron triggers**:
   - Expresión: `0 15 * * 5`  (viernes 15:00 UTC = 9:00 AM de Chicago)
   - Guardar.
4. Actualiza el código del Worker (Edit code → pegar el nuevo worker.js → Deploy).

Para comprobarlo: entra en la web → Clase Elite → Entrar con Lichess. En tu panel debe decir "Aviso del viernes por Lichess · activo", con la lista y el mensaje.
