import type { CheckoutPrompt } from "@/db/schema";
import type { PreviewOrderData } from "@/lib/mcp/schemas";

export function receipt(preview: PreviewOrderData) {
  const price = preview.pricing;
  const checkout: CheckoutPrompt = {
    confirmationId: preview.confirmation_id,
    totalPaise: Math.round(price.grand_total_inr * 100),
    step: 1,
    highValue: preview.requires_extra_reconfirmation,
    bill: {
      place: preview.restaurant_name,
      items: preview.items.map((i) => ({ name: i.name, quantity: i.quantity, total: i.line_total_inr })),
      food: price.item_total_inr,
      delivery: price.delivery_fee_inr,
      tax: price.taxes_inr,
      total: price.grand_total_inr,
      address: preview.delivery_address,
    },
  };
  const summary = [
    preview.restaurant_name,
    ...preview.items.map((item) => `${item.quantity} × ${item.name}   ₹${item.line_total_inr.toFixed(2)}`),
    `Items ₹${price.item_total_inr.toFixed(2)} · Delivery ₹${price.delivery_fee_inr.toFixed(2)} · GST ₹${price.taxes_inr.toFixed(2)}`,
    `**Total ₹${price.grand_total_inr.toFixed(2)}** · ETA ${preview.eta_minutes} min`,
    `Deliver to ${preview.delivery_address}`,
    checkout.highValue
      ? "Orders above ₹2,000 need two approvals. Confirm the first step?"
      : "Confirm this order?",
  ].join("\n");
  return { checkout, summary };
}
