import { describe, expect, it } from "@jest/globals";
import { buildMatcher } from "../erp/match";

const customer = (id: string, name: string, name_ar: string, tax_number: string | null = null) =>
  ({ id, name, name_ar, commercial_name: null, tax_number });
const match = buildMatcher([
  customer("C1", "Nassif Restaurant", "مطعم أنصيف"),
  customer("C2", "AL JAMEA", "الجامع"),
  customer("C3", "Atlal", "أطلال الخليج", "310410382800003"),
  customer("C4", "Other Restaurant", "مطعم الوسيم"),
], "300000000000003");
const account = (name: string, tax_numbers: string[] = []) => ({ name, tax_numbers });

describe("ERP account suggestions", () => {
  it("ignores Arabic spelling variants and business-type words", () => {
    expect(match(account("مطعم انصيف"))[0]).toMatchObject({ customer_id: "C1", by: "name" });
    expect(match(account("مؤسسة اطلال الخليج التجارية"))[0]).toMatchObject({ customer_id: "C3" });
  });
  it("does not suggest names that only share a business-type word", () => {
    expect(match(account("مطعم البيت السعيد"))).toEqual([]);
  });
  it("prefers a tax number match, except the factory's own number", () => {
    expect(match(account("اسم مختلف تماما", ["310410382800003"]))[0]).toEqual({ customer_id: "C3", score: 1, by: "tax" });
    expect(match(account("اسم مختلف تماما", ["300000000000003"]))).toEqual([]);
  });
});
