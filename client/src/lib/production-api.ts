import i18n from "../i18n";
import type { FilmInput, ProductionRollDetail, ProductionRollRecord, ProductionState, ReceiptInput, ProductionHistoryKind, ProductionHistoryFilter, ProductionHistoryPage, ProductionStateScope } from "../../../shared/production";
import type { FilmMixTracking } from "../../../shared/production-monitoring";

export type ProductionRollLabel = {
  roll: ProductionRollRecord & Partial<Pick<ProductionRollDetail, "printed_actor" | "cut_actor">>;
  qr: { url: string; image: string };
};
export class ProductionRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
/** These responses confirm that the transaction was rejected, not uncertain. */
export const confirmedProductionRejection = (cause: unknown) =>
  cause instanceof ProductionRequestError && [400,403,404,409,422].includes(cause.status);

export async function productionRequest<T>(path: string, body?: unknown, method = "POST"): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/production${path}`, {
      credentials: "include", method: body === undefined ? "GET" : method,
      headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error(i18n.language === "en" ? "Connection interrupted. Retry the same operation; do not enter it again." : "انقطع الاتصال. أعد محاولة العملية نفسها؛ لا تسجلها من جديد.");
  }
  const data = await response.json();
  if (!response.ok) throw new ProductionRequestError(i18n.language === "en" ? data.message_en || "The operation could not be completed." : data.message || "تعذر إكمال العملية.", response.status);
  return data;
}
export const productionApi = {
  state: (scope: ProductionStateScope = "management") => productionRequest<ProductionState>(`/state?scope=${scope}`),
  history: <K extends ProductionHistoryKind>(kind: K, filters: ProductionHistoryFilter = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => { if (value !== undefined && value !== "") params.set(key, String(value)); });
    return productionRequest<ProductionHistoryPage<K>>(`/history/${kind}?${params}`);
  },
  roll: (id: string | number) => productionRequest<ProductionRollDetail>(`/rolls/${encodeURIComponent(id)}`),
  qr: (id: number) => productionRequest<{ url: string; image: string }>(`/rolls/${id}/qr`),
  labelPage: (filters: Pick<ProductionHistoryFilter, "before" | "limit" | "search"> = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => { if (value !== undefined && value !== "") params.set(key, String(value)); });
    return productionRequest<ProductionHistoryPage<"rolls">>(`/labels?${params}`);
  },
  labels: (rollIds: number[]) => productionRequest<{ labels: ProductionRollLabel[] }>("/labels", { roll_ids: rollIds }),
  start: (id: number, request_id: string) => productionRequest(`/orders/${id}/start`, { request_id }),
   film: (id: number, input: FilmInput) => productionRequest<ProductionRollRecord & {mix_tracking?: FilmMixTracking}>(`/orders/${id}/rolls`, input),
  closeFilm: (id: number, request_id: string) => productionRequest(`/orders/${id}/close-film`, { request_id }),
  forceCompleteProductionOrder: (id: number, request_id: string) =>
    productionRequest<{ production_order_id: number; completed: boolean; closed_rolls: number; parent_order_completed: boolean }>(`/orders/${id}/force-complete`, { request_id }),
  forceCompleteRoll: (id: number, request_id: string) =>
    productionRequest<{ roll: ProductionRollRecord; production_order_id: number; forced: boolean }>(`/rolls/${id}/force-complete`, { request_id }),
  forceCompleteCustomerOrder: (id: number, request_id: string) =>
    productionRequest<{ order_id: number; completed: boolean; closed_production_orders: number; closed_rolls: number }>(`/customer-orders/${id}/force-complete`, { request_id }),
  print: (id: number, machine_id: string, request_id: string) => productionRequest(`/rolls/${id}/print`, { machine_id, request_id }),
  cut: (id: number, machine_id: string, net_weight_kg: string, request_id: string) =>
    productionRequest(`/rolls/${id}/cut`, { machine_id, net_weight_kg, request_id }),
  queue: (production_order_id: number, stage: string, machine_id: string, position: number, request_id: string) =>
    productionRequest("/queues", { production_order_id, stage, machine_id, position, request_id }),
  removeQueue: (id: number, request_id: string) => productionRequest(`/queues/${id}/remove`, { request_id }),
  reorderQueue: (first_id: number, second_id: number, first_position: number, second_position: number, request_id: string) =>
    productionRequest("/queues/reorder", { first_id, second_id, first_position, second_position, request_id }),
  receive: (input: ReceiptInput) => productionRequest("/receipts", input),
  location: (input: { name: string; name_ar: string; request_id: string; is_active?: boolean }, id?: number) =>
    productionRequest(id ? `/locations/${id}` : "/locations", input),
};
