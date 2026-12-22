// Supplement the existing build fixture. Never contacts an application server.
module.exports = function createInterfaceFixture({ customer, product, order, employee }) {
  const customers = [{ ...customer, phone: "0500000000", is_active: true }];
  const writes = [];
  let customerFailure = false;
  const shift = { id: "audit-shift", name_ar: "وردية صباحية تجريبية", name_en: "Fixture morning shift",
    start_time: "08:00", end_time: "16:00", early_checkin_minutes: 15, late_checkout_minutes: 15,
    break_minutes: 30, geofence_enabled: false, geofence_center_lat: null, geofence_center_lng: null,
    geofence_radius_meters: 200, is_active: true, assigned_users: 1 };
  const settings = { enabled: false, waba_id: "", phone_number_id: "", graph_version: "v25.0",
    has_app_secret: false, has_verify_token: false, app_secret_source: null, verify_token_source: null };
  const now = "2026-11-27T06:00:00Z";
  const snapshot = { ...product, name: "Fixture bag", name_ar: "أكياس تجريبية",
    customer_name: customer.name, customer_name_ar: customer.name_ar, category_name_ar: "أكياس",
    category_name: "Bags", item_name: "Fixture bag", item_name_ar: "أكياس تجريبية" };
  const productionOrder = { id: 8, order_id: order.id, customer_product_id: product.id,
    production_order_number: "JO0008", order_number: order.order_number, order_status: "in_production",
    quantity_kg: "100", final_quantity_kg: "105", status: "active", stage: "film",
    started_at: now, film_closed_at: null, completed_at: null, batch_number: "B-FIXTURE",
    is_printed: true, is_roll_product: false, produced_kg: "10", ready_kg: "0", received_kg: "0",
    remaining_kg: "0", waste_kg: "0", roll_count: 1, film_durations: [], product: snapshot };
  const roll = { id: 9, production_order_id: 8, production_order_number: "JO0008",
    roll_number: "R-FIXTURE-01", weight_kg: "10", stage: "film", film_machine_id: "F01",
    created_by: employee.id, created_at: now, production_minutes: null, is_last_roll: false,
    printing_machine_id: null, printed_by: null, printed_at: null, cutting_machine_id: null,
    cut_by: null, cut_completed_at: null, net_weight_kg: null, waste_kg: "0",
    product: snapshot, is_printed: true, is_roll_product: false, order_number: order.order_number,
    order_status: "in_production", production_order_status: "active", production_stage: "film" };
  const machines = [["F01", "extruder", "فيلم"], ["P01", "printer", "طباعة"], ["C01", "cutter", "قص"]]
    .map(([id, type, label]) => ({ id, type, status: "active", name: `Fixture ${type}`, name_ar: `ماكينة ${label}`,
      inline_printer_id: null, min_thickness: null, max_thickness: null, min_width_cm: null, max_width_cm: null }));
  const page = rows => ({ rows, total: rows.length });
  const ok = data => ({ data });
  return {
    writes, customers,
    setCustomerFailure: value => { customerFailure = value; },
    respond(url, method, body) {
      const path = url.pathname;
      if (method === "GET" && /^\/api\/customers\/CID[^/]+\/detail$/.test(path)) {
        const id = path.split("/")[3];
        return ok({ customer: customers.find(row => row.id === id), products: id === customer.id ? [product] : [] });
      }
      if (path === "/api/customers" || /^\/api\/customers\/CID/.test(path)) {
        if (method === "GET") {
          if (customerFailure) return { status: 503, data: { message: "تعذر تحميل العملاء", message_en: "Could not load customers" } };
          if (path !== "/api/customers") return ok(customers.find(row => path.endsWith(row.id)) ?? customer);
          const term = (url.searchParams.get("search") || "").toLowerCase();
          return ok(customers.filter(row => `${row.name} ${row.name_ar}`.toLowerCase().includes(term)));
        }
        writes.push({ path, method, body });
        if (method === "POST") {
          const row = { ...body, id: `CID${customers.length + 100}` }; customers.push(row); return ok(row);
        }
        const index = customers.findIndex(row => path.endsWith(row.id));
        if (index < 0) return { status: 404, data: { message: "Fixture record not found" } };
        if (method === "PUT") { customers[index] = { ...customers[index], ...body }; return ok(customers[index]); }
        if (method === "DELETE") { customers.splice(index, 1); return ok({ success: true }); }
      }
      if (method !== "GET") return undefined; // Existing harness rejects every other write.
      if (path === "/api/dashboard") return ok({ customers: 1, orders: 1, production_orders: 1, machines: 3, users: 1 });
      if (path === "/api/hr/data") return ok({ shifts: [shift], users: [employee], history: [] });
      if (path === "/api/hr/attendance-calendar") return ok({ leaves: [] });
      if (path === "/api/hr/salaries") {
        return ok({
          employees: [{
            id: employee.id,
            nameAr: employee.display_name_ar || "مشغل تجريبي",
            nameEn: employee.display_name || "Fixture Operator",
            username: employee.username,
            active: true,
            profile: { userId: employee.id, salary: "4500.00", food: "400.00", other: "250.00", revision: 1, updatedAt: now },
          }],
        });
      }
      if (/^\/api\/hr\/payroll\/\d{4}-\d{2}$/.test(path)) {
        const month = path.split("/").pop();
        return ok({
          month,
          revision: 1,
          status: "draft",
          canApprove: true,
          canReopen: false,
          ruleDefaults: { monthlyDays: 30, dailyBasicHours: 8, overtimeMultiplier: 1.5, configured: true },
          configIssues: [],
          reviews: [],
          employees: [{
            id: employee.id,
            nameAr: employee.display_name_ar || "مشغل تجريبي",
            nameEn: employee.display_name || "Fixture Operator",
            username: employee.username,
          }],
          salaryDefaults: {},
          salaryMismatches: [],
          entries: [{
            userId: employee.id,
            salary: "4500.00",
            food: "400.00",
            other: "250.00",
            calculationVersion: 3,
            monthlySummary: { overtimeHours: 2, absenceDays: 0 },
            overtimeRatePercent: 150,
            ruleSnapshot: { monthlyDays: 30, dailyBasicHours: 8, overtimeMultiplier: 1.5 },
            adjustments: [],
            days: [],
          }],
          totals: {
            [String(employee.id)]: {
              overtimeMinutes: 120,
              deductionMinutes: 0,
              overtime: "45.00",
              deduction: "0.00",
              net: "5195.00",
              pending: 0,
              ready: true,
            },
          },
        });
      }
      if (path.startsWith("/api/self/") && path !== "/api/self/attendance") {
        if (path === "/api/self/admin/requests" || path === "/api/self/admin/violations") return ok([]);
        return ok([]);
      }
      if (path === "/api/sections") return ok([{ id: "S1", name: "Fixture section", name_ar: "قسم تجريبي" }]);
      if (path === "/api/machines") return ok(machines);
      if (path === "/api/production/state") return ok({
        orders: [productionOrder], rolls: [roll], machines, queues: [], locations: [],
        inventory: [], movements: [], receipts: [],
      });
      if (path === "/api/production/customer-deliveries") return ok({
        records: [{
          production_order_id: 20, production_order_number: "PO-FIXTURE", order_number: order.order_number,
          customer_id: customer.id, customer_name: customer.name, customer_name_ar: customer.name_ar,
          item_id: "ITM001", product: { name: "Fixture product", name_ar: "منتج تجريبي" },
          delivered_kg: "100.00", last_delivered_at: now,
          deliveries: [{ id: 1, voucher_number: "FP-Del0001", created_at: now, quantity_kg: "100.00" }],
        }],
        next: null,
      });
      if (path === "/api/production/rolls/9") return ok({
        ...roll, film_duration: { machine_id: "F01", roll_count: 1, duration_seconds: null,
          first_roll_at: now, last_roll_at: now }, created_actor: employee, printed_actor: null, cut_actor: null,
      });
      if (path === "/api/orders/7/workflow") return ok({
        order: { ...order, customer_name: customer.name, customer_name_ar: customer.name_ar },
        production_orders: [], rolls: [], has_more: false, next_offset: null,
      });
      if (path === "/api/notifications/internal") return ok(page([]));
      if (path === "/api/notifications/internal/targets") return ok({ rows: [], total: 0, sections: [] });
      if (path === "/api/notifications/overview") return ok({ total: 0, opted_in_users: 0, approved_templates: 0, counts: {} });
      if (path === "/api/notifications/settings") return ok(settings);
      if (/^\/api\/notifications\/(?:templates|messages|recipients|whatsapp\/history)$/.test(path)) return ok(page([]));
      if (path === "/api/notifications/sections") return ok({ rows: [] });
      if (path === "/api/notifications/attendance") return ok({
        enabled: false, confirmations: false, reminders: false, start_minutes: 30, end_minutes: 15,
        check_in_template: null, check_out_template: null, start_template: null, end_template: null,
      });
      if (path === "/api/notifications/attendance/readiness") return ok({ rows: [], total: 0, date: "2026-11-27", evaluated_at: now });
      if (path === "/api/notifications/whatsapp/status") return ok({
        environment: "development", schema_ready: true, last_webhook_at: null,
        sync: { mode: "mirror", configured: false, primary_url: null, last_success_at: null, error_code: null },
      });
      if (path === "/api/notifications/whatsapp/media-policy") return ok({
        schema_ready: true, enabled: false, primary: false, file_limit: 26214400,
        total_limit: 10737418240, allocated_bytes: 0, retention: "permanent",
      });
      if (path === "/api/integrations/keys") return ok({ rows: [], scopes: ["orders:read"] });
      if (path === "/api/integrations/connections" || path === "/api/integrations/audit") return ok(page([]));
      if (path === "/api/integrations/docs") return ok({ base_path: "/api/integration/v1", rate_limit: 120, endpoints: [] });
      return undefined;
    },
  };
};
