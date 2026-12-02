/*
 * Service worker mínimo del portal del repartidor: existe solo para que el navegador ofrezca instalar la app.
 * No cachea nada ni toca las respuestas: cada pedido va directo a la red
 * (los datos de entregas, la sesión y la API nunca quedan guardados en el teléfono).
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
// Sin handler de "fetch" a propósito: Chrome ya no lo exige para instalar y así no se intercepta ninguna petición.
