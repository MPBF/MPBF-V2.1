// Read-only synthetic lookups for the open-dialog language regression suite.
module.exports = ({ url, customer, product, employee, order }) => {
  if (url.pathname === "/api/customers/sales-representatives") return [employee];
  if (url.pathname === `/api/customers/${customer.id}/detail`) return { customer, products: [product] };
  if (url.pathname === `/api/orders/${order.id}/with-items`) return {
    order, items: [{ id: 8, customer_product_id: product.id, quantity_kg: "100",
      production_order_number: "JO0008", status: "pending", batch_number: null }],
  };
  if (url.pathname === "/api/hr/data") return {
    shifts: [], history: [], users: [{ ...employee, is_active: true }],
  };
  if (url.pathname === "/api/hr/attendance-calendar") return { leaves: [] };
  if (url.pathname === "/api/production/state") return {
    orders: [{
      id: 8, order_id: 7, customer_product_id: product.id, production_order_number: "JO0008",
      order_number: "ORD123", quantity_kg: "100", final_quantity_kg: "100",
      status: "completed", stage: "done", ready_kg: "100", received_kg: "0", remaining_kg: "100",
      product: { ...product, customer_name: customer.name, customer_name_ar: customer.name_ar },
    }],
    rolls: [{
      id: 9, production_order_id: 8, roll_number: "R-FIXTURE", weight_kg: "100",
      net_weight_kg: "100", stage: "done", cut_completed_at: "2026-11-01T06:00:00Z",
    }],
    machines: [], queues: [], locations: [], inventory: [], movements: [], receipts: [],
  };
};
