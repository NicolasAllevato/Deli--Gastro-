import type { ReportData } from "../reports/data.ts";
import type { ExecutiveOrder, ReviewInput } from "../reports/executive.ts";
import type { OrderCoords, ReviewRow } from "../reports/executiveZones.ts";
import type { DeliveryZone } from "../zones.ts";
import type {
  BotStats, CourierStats, FudoSyncStats, InactiveCustomers, LoyaltyStats, OrderHealth, ReclamosStats, SitePublishStats,
  Window,
} from "../data/analyst.ts";

export type { Window };

export interface CatalogProduct {
  id: string;
  name: string;
  price: number;
  active: boolean;
  category: string | null;
}

export interface ExecutiveData {
  orders: Array<ExecutiveOrder & OrderCoords>;
  zones: DeliveryZone[];
  reviews: ReviewRow[];
  truncated: boolean;
}

export type GoogleSummary =
  | { status: "ok"; rating: number | null; totalCount: number; recentAverage: number | null }
  | { status: "unavailable"; reason: string };

/**
 * Todo lo que las herramientas del analista pueden leer. Cada método es perezoso y de solo lectura:
 * en producción lo arma `serverSource.ts`; en los tests se reemplaza por datos fijos.
 */
export interface AnalystSource {
  now: Date;
  report(): Promise<ReportData>;
  executive(): Promise<ExecutiveData>;
  catalog(): Promise<CatalogProduct[]>;
  config(): Promise<Record<string, unknown>>;
  reclamos(w: Window): Promise<ReclamosStats>;
  fudoSync(w: Window): Promise<FudoSyncStats>;
  sitePublish(w: Window): Promise<SitePublishStats>;
  orderHealth(w: Window): Promise<OrderHealth>;
  bot(w: Window): Promise<BotStats>;
  loyalty(w: Window): Promise<LoyaltyStats>;
  couriers(w: Window, days: { from: string; to: string }): Promise<CourierStats>;
  inactive(): Promise<InactiveCustomers>;
  google(): Promise<GoogleSummary>;
}

export type { ReviewInput };

export type SpecialistId = "ventas" | "productos" | "delivery" | "clientes" | "salud";
