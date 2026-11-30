/**
 * Tope único de desactivaciones masivas, compartido por el sync de Fudo -> app (workers/fudo-gateway) y por la
 * publicación app -> sitio (src/lib/gambeta/publish-plan.ts). Si una corrida apagaría MÁS que esta fracción de los
 * productos activos, se asume un listado roto y no se apaga nada hasta que un admin lo confirme.
 * Antes eran dos valores distintos (50 % en el sync, 30 % en el sitio): el sitio frenaba bajas que el sync ya había
 * aceptado y la app y el sitio quedaban desalineados. 50 % es el valor que ya usaba el sync en producción.
 * Archivo sin dependencias: lo importan el Worker y la app.
 */
export const MAX_DEACTIVATION_RATIO = 0.5;
