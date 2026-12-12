# Activar el cobro del «Análisis GM» con Stripe (unos 15 minutos)

## A. Stripe
1. Entra en https://dashboard.stripe.com (o crea la cuenta en https://stripe.com y completa los datos de tu negocio y tu cuenta bancaria).
2. Menú **Payment Links → + New** (o "Crear enlace de pago").
   - Producto nuevo: **Análisis de mi juego · Check!** · precio **4.99 USD** · pago único.
   - Pestaña **After payment** ("Después del pago"): elige **Don't show confirmation page / Redirect customers to your website** y pega:
     `https://yasechess.github.io/ranking-check/?pago=ok#analisis`
   - Crear el enlace. Copia el link (empieza por `https://buy.stripe.com/`) y pásamelo en el chat.
3. Menú **Developers → Webhooks → + Add endpoint** (en la versión nueva: "Event destinations → Add destination → Webhook endpoint").
   - URL: `https://check-elite1.yasechess.workers.dev/stripe/webhook`
   - Eventos: `checkout.session.completed` y `checkout.session.async_payment_succeeded`.
   - Guardar. Abre el endpoint y en **Signing secret** pulsa **Reveal**: copia el texto que empieza por `whsec_`.

## B. Cloudflare (Worker check-elite1)
4. **Workers & Pages → check-elite1 → Settings → Variables and Secrets → + Add**, tipo **Secret**:
   - `STRIPE_WEBHOOK_SECRET` = el `whsec_...` del paso 3
   - `COLA_KEY` = la clave que te di en el chat
5. **Edit code**: borra todo, pega el contenido de
   https://raw.githubusercontent.com/yasechess/ranking-check/main/elite-worker/worker.js y pulsa **Deploy**.

Listo. Prueba: entra en la web → **Análisis GM** → Entrar con Lichess (YasseQuesada). Verás el panel del entrenador
con "Stripe conectado" y "proceso de informes conectado". Puedes regalarte un análisis para probar el circuito completo.
