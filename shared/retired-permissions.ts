/**
 * Keys that no screen or API checks. They are not offered in the roles page; roles that already hold them keep the
 * stored value untouched. To bring one back, give it an action first and remove it from this list.
 */
export const RETIRED_PERMISSIONS: ReadonlySet<string> = new Set([
  "view_home", "view_user_dashboard", "view_dashboard", "view_system_health", "update_order_status",
  "manage_quality", "manage_quality_settings", "create_quality_inspections", "view_quality", "view_quality_reports", "view_quality_control_reports",
  "delete_production", "view_production_monitoring", "view_production_reports", "view_today_production",
  "manage_spare_parts", "manage_consumable_parts", "manage_maintenance_actions", "create_maintenance_requests",
  "view_maintenance_reports", "view_maintenance_requests", "view_maintenance_stats_reports",
  "view_hr", "view_hr_reports", "view_attendance", "view_attendance_reports", "manage_leaves", "manage_training", "view_training",
  "manage_negligence", "manage_work_violations", "record_work_violations", "view_work_violations",
  "view_reports", "manage_analytics", "view_financial_reports", "manage_display_screen", "view_display_screen",
  "view_bag_configurator", "manage_ai_agent", "use_ai_agent", "view_ai_agent", "manage_factory_simulation", "view_factory_simulation",
  "manage_production_hall", "manage_inventory", "view_inventory", "manage_warehouse", "view_warehouse",
  "manage_warehouse_vouchers", "view_warehouse_vouchers", "view_warehouse_reports",
]);

export const effectivePermissions = (permissions: unknown): string[] =>
  Array.isArray(permissions) ? permissions.map(String).filter(key => !RETIRED_PERMISSIONS.has(key)) : [];
