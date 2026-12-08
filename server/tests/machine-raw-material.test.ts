import { describe, expect, test } from "@jest/globals";
import { MACHINE_RAW_MATERIAL_TYPES } from "../../client/src/lib/admin-form-review";
import type { ProductSnapshot } from "../../shared/production";
import { ProductionError, type Connection } from "../production/core";
import {
  filmMachineAcceptsAllMaterials,
  isFilmRawMaterialCompatible,
  machine,
} from "../production/machines";

function makeProduct(rawMaterial: string | null, overrides: Partial<ProductSnapshot> = {}): ProductSnapshot {
  return {
    id: 1,
    item_id: "ITM-1",
    name: "Test Bag",
    name_ar: "كيس اختبار",
    customer_name: "Test Customer",
    customer_name_ar: "عميل اختبار",
    size_caption: "30x40",
    width: "30",
    left_facing: null,
    right_facing: null,
    thickness: "25",
    universal_thickness: "25",
    cutting_length_cm: 40,
    raw_material: rawMaterial,
    printing_cylinder: null,
    punching: null,
    notes: null,
    master_batch: null,
    front_print_colors: [],
    back_print_colors: [],
    ...overrides,
  };
}

function mockMachineConnection(rawMaterialType: string | null, overrides: Record<string, unknown> = {}): Connection {
  const row = {
    id: "M-FILM-1",
    name: "Extruder 1",
    name_ar: "ماكينة فيلم 1",
    type: "extruder",
    status: "active",
    min_width_cm: "10",
    max_width_cm: "80",
    min_thickness: "10",
    max_thickness: "100",
    inline_printer_id: null,
    raw_material_type: rawMaterialType,
    max_print_colors: null,
    min_cylinder_inch: null,
    max_cylinder_inch: null,
    min_length_cm: null,
    max_length_cm: null,
    ...overrides,
  };
  return {
    query: async () => ({ rows: [row] }) as never,
    release: () => {},
  };
}

describe("film machine raw material compatibility", () => {
  test("preserves HDPE\\LDPE as the stored machine raw material option", () => {
    expect(MACHINE_RAW_MATERIAL_TYPES).toContain("HDPE\\LDPE");
  });

  test.each([
    "HDPE\\LDPE",
    "HDPE/LDPE",
    " hdpe \\ ldpe ",
    "hdpe / ldpe",
    "LDPE\\HDPE",
    "MIX",
    " mix ",
    null,
    "",
    "   ",
  ])("recognizes %p as accepting all film raw materials", (machineMaterial) => {
    expect(filmMachineAcceptsAllMaterials(machineMaterial)).toBe(true);
    for (const productMaterial of ["HDPE", "LDPE", "LLDPE", "Regrind", "PP", "regrind", null, ""]) {
      expect(isFilmRawMaterialCompatible(machineMaterial, productMaterial)).toBe(true);
    }
  });

  test.each(["HDPE", "LDPE", "Regrind", "LLDPE"])(
    "does not treat single-material setting %p as accepting all materials",
    (machineMaterial) => {
      expect(filmMachineAcceptsAllMaterials(machineMaterial)).toBe(false);
    },
  );

  test.each(["HDPE\\LDPE", "HDPE/LDPE", " hdpe \\ ldpe ", "hdpe / ldpe"])(
    "machine() accepts HDPE, LDPE, LLDPE, and Regrind for extruder set to %p",
    async (machineMaterial) => {
      const tx = mockMachineConnection(machineMaterial);
      for (const productMaterial of ["HDPE", "LDPE", "LLDPE", "Regrind", "lldpe", " regrind "]) {
        const selected = await machine(tx, "M-FILM-1", "film", makeProduct(productMaterial));
        expect(selected.id).toBe("M-FILM-1");
      }
    },
  );

  test.each([
    ["HDPE", "HDPE", ["LDPE", "LLDPE", "Regrind", null, ""]],
    ["LDPE", "LDPE", ["HDPE", "LLDPE", "Regrind", null, ""]],
    ["Regrind", "regrind", ["HDPE", "LDPE", "LLDPE", null, ""]],
  ] as const)(
    "machine() enforces strict matching for single-material extruder %p",
    async (machineMaterial, matchingProduct, incompatibleProducts) => {
      const tx = mockMachineConnection(machineMaterial);
      const selected = await machine(tx, "M-FILM-1", "film", makeProduct(matchingProduct));
      expect(selected.id).toBe("M-FILM-1");

      for (const incompatible of incompatibleProducts) {
        await expect(machine(tx, "M-FILM-1", "film", makeProduct(incompatible))).rejects.toThrow(ProductionError);
        await expect(machine(tx, "M-FILM-1", "film", makeProduct(incompatible))).rejects.toMatchObject({
          message: "المادة الخام لا تطابق الماكينة",
          message_en: "The raw material is incompatible with this machine.",
        });
      }
    },
  );

  test("machine() still enforces width and thickness limits on HDPE\\LDPE extruders", async () => {
    const tx = mockMachineConnection("HDPE\\LDPE", { min_width_cm: "20", max_width_cm: "50", min_thickness: "15", max_thickness: "60" });
    await expect(machine(tx, "M-FILM-1", "film", makeProduct("Regrind", { width: "10" }))).rejects.toThrow(ProductionError);
    await expect(machine(tx, "M-FILM-1", "film", makeProduct("LLDPE", { thickness: "5" }))).rejects.toThrow(ProductionError);
  });
});
