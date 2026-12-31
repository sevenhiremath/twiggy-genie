import type { DietType, VegType } from "@/db/schema";

export interface DietCheckDish {
  vegType: VegType;
  jainFriendly: boolean;
}

const STRICTEST_FIRST: DietType[] = ["jain", "veg", "eggetarian", "nonveg"];

/** The tighter of two diets. Asking for "veg" never loosens a Jain diet. */
export const stricterDiet = (a: DietType, b?: DietType): DietType =>
  STRICTEST_FIRST.find((d) => d === a || d === b) ?? a;

/**
 * Strict diet hierarchy: jain ⊂ veg ⊂ eggetarian ⊂ nonveg.
 */
export function isDietAllowed(userDiet: DietType, dish: DietCheckDish): boolean {
  switch (userDiet) {
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly === true;
    case "veg":
      return dish.vegType === "veg";
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return true;
    default:
      return false;
  }
}

export function getRestaurantDietTags(dishes: DietCheckDish[]): DietType[] {
  const tags: DietType[] = [];
  if (dishes.some((d) => d.vegType === "veg")) {
    tags.push("veg");
  }
  if (dishes.some((d) => d.vegType === "veg" && d.jainFriendly === true)) {
    tags.push("jain");
  }
  if (dishes.some((d) => d.vegType === "egg")) {
    tags.push("eggetarian");
  }
  if (dishes.some((d) => d.vegType === "nonveg")) {
    tags.push("nonveg");
  }
  return tags;
}
