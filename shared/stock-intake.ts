export type CompletedStage = "cutting" | "printing" | "film" | "required";

export type StageTotals = {
  quantity_kg: string; film_closed: boolean; is_printed: boolean; is_roll_product: boolean;
  rolls: number; uncut: number; unprinted: number; film_kg: string; cut_kg: string;
};

/** Owner rule: the latest fully completed stage is what the warehouse shortfall is measured against. */
export function completedStage(totals: StageTotals): { basis: CompletedStage; basis_kg: string } {
  if (totals.film_closed && totals.rolls > 0) {
    if (!totals.is_roll_product && totals.uncut === 0) return { basis: "cutting", basis_kg: totals.cut_kg };
    if (totals.is_printed && totals.unprinted === 0) return { basis: "printing", basis_kg: totals.film_kg };
    return { basis: "film", basis_kg: totals.film_kg };
  }
  return { basis: "required", basis_kg: totals.quantity_kg };
}

export type IntakeOrder = StageTotals & {
  id: number; production_order_number: string; order_number: string; customer_name: string | null;
  customer_name_ar: string | null; item_name: string | null; item_name_ar: string | null; size_caption: string | null;
  final_quantity_kg: string; received_kg: string; basis: CompletedStage; basis_kg: string;
};
export type IntakeCustomer = { id: string; name: string | null; name_ar: string | null };
export type IntakeProduct = {
  id: number; item_name: string | null; item_name_ar: string | null; size_caption: string | null;
  thickness: string | null; color: string | null; color_ar: string | null; open_orders: number;
};
export type OpeningBalance = {
  id: number; voucher_number: string; line_number: number; voucher_date: string; quantity_kg: string; notes: string | null;
  created_at: string; created_by_name: string | null; voided_at: string | null;
  customer_id: string; customer_name: string | null; customer_name_ar: string | null; item_name: string | null;
  item_name_ar: string | null; size_caption: string | null; thickness: string | null; color: string | null;
  color_ar: string | null; voidable: boolean;
};
export type DirectReceiptResult = {
  production_order_id: number; voucher_number: string | null; closed: boolean;
  basis: CompletedStage | null; basis_kg: string | null; waste_kg: string | null;
};
