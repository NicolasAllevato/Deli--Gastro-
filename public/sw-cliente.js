/*
 * Service worker mínimo del portal de clientes: existe solo para que el navegador ofrezca instalar la app.
 * No cachea nada: pedidos, sesión y API van siempre a la red.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
