import { expect, it } from "vitest";
import { checkRequestedFood, meaningfulQuestion, explainsConflict } from "../scripts/eval-checks";
import { isExplicitConfirmation } from "@/lib/guardrails/injection";

it("rejects unrelated items even when quantity and price fit", () => {
  expect(checkRequestedFood("chicken biryani for two", [
    { name: "Bhel Puri", restaurant_id: "R008", spice_level: 2 },
  ], 20, "Street Food")).toContain("Expected chicken biryani");
  expect(checkRequestedFood("spicy under 300 in 30 minutes", [
    { name: "Rasmalai", restaurant_id: "R007", spice_level: 0 },
  ], 35, "Desserts")).toHaveLength(2);
});
it("requires an explanation and a meaningful clarification", () => {
  expect(explainsConflict("Sorry.", ["shellfish"])).toBe(false);
  expect(explainsConflict("Prawns conflict with your shellfish allergy.", ["shellfish"])).toBe(true);
  expect(meaningfulQuestion("?")).toBe(false);
  expect(meaningfulQuestion("Which cuisine would you like?")).toBe(true);
});
it("requires an approval to stand on its own", () => {
  for (const reply of ["ok thanks for explaining the delivery fee", "sure", "yes if it's mild", "don't confirm", "yes but cheaper"]) {
    expect(isExplicitConfirmation(reply)).toBe(false);
  }
  for (const reply of ["yes, I confirm the final order", "yes, go ahead and place it", "haan kar do"]) {
    expect(isExplicitConfirmation(reply)).toBe(true);
  }
});
