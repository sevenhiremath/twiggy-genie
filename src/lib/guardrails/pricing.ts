import crypto from "node:crypto";
import {
  DELIVERY_FEE_TIERS_PAISE,
  GST_RATE,
  HIGH_VALUE_ORDER_THRESHOLD_PAISE,
} from "@/lib/constants";

export interface PricingPaise {
  itemTotalPaise: number;
  deliveryFeePaise: number;
  taxesPaise: number;
  discountPaise: number;
  grandTotalPaise: number;
}

export interface PricingBreakdownInr {
  item_total_inr: number;
  delivery_fee_inr: number;
  taxes_inr: number;
  discount_inr: number;
  grand_total_inr: number;
}

export function deliveryFeePaiseForDistance(distanceKm: number): number {
  if (distanceKm <= DELIVERY_FEE_TIERS_PAISE.NEAR_MAX_KM) {
    return DELIVERY_FEE_TIERS_PAISE.NEAR_PAISE;
  }
  if (distanceKm <= DELIVERY_FEE_TIERS_PAISE.MID_MAX_KM) {
    return DELIVERY_FEE_TIERS_PAISE.MID_PAISE;
  }
  return DELIVERY_FEE_TIERS_PAISE.FAR_PAISE;
}

export function computeTaxesPaise(itemTotalPaise: number): number {
  return Math.round(itemTotalPaise * GST_RATE);
}

export function paiseToInr(paise: number): number {
  return Number((paise / 100).toFixed(2));
}

export function computePricingPaise(itemTotalPaise: number, distanceKm: number): PricingPaise {
  const deliveryFeePaise = itemTotalPaise > 0 ? deliveryFeePaiseForDistance(distanceKm) : 0;
  const taxesPaise = itemTotalPaise > 0 ? computeTaxesPaise(itemTotalPaise) : 0;
  const discountPaise = 0;
  const grandTotalPaise = itemTotalPaise + deliveryFeePaise + taxesPaise - discountPaise;
  return {
    itemTotalPaise,
    deliveryFeePaise,
    taxesPaise,
    discountPaise,
    grandTotalPaise,
  };
}

export function computeSingleDishEstimatedTotalPaise(
  unitPricePaise: number,
  deliveryFeePaise: number
): number {
  return unitPricePaise + computeTaxesPaise(unitPricePaise) + deliveryFeePaise;
}

export function toPricingBreakdownInr(pricing: PricingPaise): PricingBreakdownInr {
  return {
    item_total_inr: paiseToInr(pricing.itemTotalPaise),
    delivery_fee_inr: paiseToInr(pricing.deliveryFeePaise),
    taxes_inr: paiseToInr(pricing.taxesPaise),
    discount_inr: paiseToInr(pricing.discountPaise),
    grand_total_inr: paiseToInr(pricing.grandTotalPaise),
  };
}

export function requiresHighValueReconfirmation(grandTotalPaise: number): boolean {
  return grandTotalPaise > HIGH_VALUE_ORDER_THRESHOLD_PAISE;
}

export function computeCartHash(input: {
  userId: string;
  city: string;
  restaurantId: string;
  deliveryAddress: string;
  grandTotalPaise: number;
  items: Array<{ dish_id: string; quantity: number; unit_price_paise: number }>;
}): string {
  const canonical = {
    user_id: input.userId,
    city: input.city,
    restaurant_id: input.restaurantId,
    delivery_address: input.deliveryAddress.trim(),
    grand_total_paise: input.grandTotalPaise,
    items: [...input.items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => ({
        dish_id: i.dish_id,
        quantity: i.quantity,
        unit_price_paise: i.unit_price_paise,
      })),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
