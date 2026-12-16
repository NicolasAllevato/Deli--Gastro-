export interface Category {
  id: string;
  name: string;
  description: string;
  is_active: boolean;
  /** Puntos por cada $100 de sus platos. `null` = la categoría no da puntos. */
  points_per_100: number | null;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
  image_url: string;
  /** Cadena vacía = sin categoría. */
  category_id: string;
  is_active: boolean;
  /** Interruptor del admin "Visible en el portal". Los productos nuevos de Fudo entran ocultos. */
  show_in_portal?: boolean;
  /** Interruptor «Mostrar en el sitio web» (separado del portal). El sitio publica activo Y esto prendido. */
  show_in_site?: boolean;
  /** Apto celíacos; lo marca el admin, también en productos de Fudo. */
  sin_tacc?: boolean;
  /** El bot lo ofrece solo para retirar por el local; lo marca el admin, también en productos de Fudo. */
  solo_retiro?: boolean;
  /** Puntos por cada $100 del plato; pisa los de la categoría. `null` = hereda. */
  points_per_100: number | null;
  /** Id en Fudo. Si está, Fudo manda en nombre, precio, disponibilidad y categoría (solo lectura acá). */
  fudo_id?: number | null;
}
