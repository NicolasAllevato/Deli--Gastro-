import type {
  DeliveryTimes, Indicators, NewVsReturning, RecurringCustomer, ReviewsSummary, SalesGroup, SalesRow, SalesSummary,
} from "@/lib/reports/analytics";
import type { RangeKey } from "@/lib/reports/range";

/** Respuesta de GET /api/admin/reports. */
export interface Snapshot {
  range: RangeKey;
  label: string;
  indicators: Indicators;
  sales: SalesSummary;
  channels: SalesGroup[];
  topCombos?: SalesRow[];
  topProducts: SalesRow[];
  recurring: RecurringCustomer[];
  customers: NewVsReturning;
  times: DeliveryTimes;
  reviews: ReviewsSummary;
}
