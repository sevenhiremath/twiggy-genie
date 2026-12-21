import { z } from "zod";

export const OrderStatusSchema = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

export const ErrorSeveritySchema = z.enum([
  "recoverable",
  "requires_buyer_input",
  "requires_buyer_confirmation",
  "unrecoverable",
]);

export const ToolErrorSchema = z.object({
  code: z.enum([
    "INVALID_ARGUMENT",
    "UNAUTHORIZED",
    "NOT_FOUND",
    "RESTAURANT_CLOSED",
    "CITY_MISMATCH",
    "DIET_VIOLATION",
    "ALLERGEN_CONFLICT",
    "BUDGET_EXCEEDED",
    "EMPTY_CART",
    "MIXED_RESTAURANT_CART",
    "CONFIRMATION_REQUIRED",
    "INVALID_CONFIRMATION_ID",
    "CONFIRMATION_EXPIRED",
    "CONFIRMATION_MISMATCH",
    "CONFIRMATION_ALREADY_USED",
    "RECONFIRMATION_REQUIRED",
    "ORDER_NOT_CANCELLABLE",
    "INTERNAL_ERROR",
  ]),
  message: z.string(),
  severity: ErrorSeveritySchema,
  recovery_hint: z.string(),
  details: z.record(z.unknown()).optional(),
});

export const PricingBreakdownSchema = z.object({
  item_total_inr: z.number(),
  delivery_fee_inr: z.number(),
  taxes_inr: z.number(),
  discount_inr: z.number(),
  grand_total_inr: z.number(),
});

export const CartItemOutSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  unit_price_inr: z.number(),
  quantity: z.number().int(),
  line_total_inr: z.number(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  notes: z.string(),
});

export function envelopeOutputShape<T extends z.ZodTypeAny>(dataSchema: T) {
  return {
    ok: z.boolean(),
    data: dataSchema.optional(),
    error: ToolErrorSchema.optional(),
  };
}

// 1. search_restaurants
export const SearchRestaurantsInputShape = {
  query: z.string().max(120).optional(),
  cuisine: z.string().max(60).optional(),
  veg_only: z.boolean().optional(),
  jain_only: z.boolean().optional(),
  open_only: z.boolean().optional().default(true),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().min(1).max(180).optional(),
  max_price: z.number().positive().optional(),
  max_price_for_one: z.number().positive().optional(),
  price_band: z.number().int().min(1).max(4).optional(),
  min_spice_level: z.number().int().min(0).max(5).optional(),
  max_spice_level: z.number().int().min(0).max(5).optional(),
  sort_by: z.enum(["rating", "eta", "price"]).optional().default("rating"),
  limit: z.number().int().min(1).max(25).optional().default(10),
};

export const SearchRestaurantsDataSchema = z.object({
  city: z.string(),
  exact_match: z.boolean(),
  total_count: z.number().int(),
  open_count_in_results: z.number().int(),
  restaurants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      cuisine: z.string(),
      city: z.string(),
      description: z.string(),
      is_open: z.boolean(),
      open_hours: z.string(),
      rating: z.number(),
      price_band: z.number().int(),
      distance_km: z.number(),
      eta_minutes: z.number().int(),
      delivery_fee_inr: z.number(),
      avg_price_for_one_inr: z.number(),
      diet_tags: z.array(z.enum(["veg", "jain", "eggetarian", "nonveg"])),
      safe_dish_count_for_user: z.number().int(),
      matching_dishes: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          price_inr: z.number(),
          estimated_total_inr: z.number(),
          veg_type: z.enum(["veg", "egg", "nonveg"]),
          jain_friendly: z.boolean(),
          spice_level: z.number().int(),
          prep_minutes: z.number().int(),
          eta_minutes: z.number().int(),
          rating: z.number(),
          allergens: z.array(z.string()),
        })
      ),
    })
  ),
  closed_matches: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      cuisine: z.string(),
      city: z.string(),
      is_open: z.literal(false),
    })
  ),
});

// 2. get_menu
export const GetMenuInputShape = {
  restaurant_id: z.string().min(1).max(32),
  include_unavailable: z.boolean().optional().default(false),
  safe_only: z.boolean().optional().default(false),
};

export const GetMenuDataSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    description: z.string(),
    is_open: z.boolean(),
    open_hours: z.string(),
    rating: z.number(),
    distance_km: z.number(),
    eta_minutes: z.number().int(),
    delivery_fee_inr: z.number(),
    min_order_inr: z.number(),
  }),
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      price_inr: z.number(),
      estimated_total_inr: z.number(),
      veg_type: z.enum(["veg", "egg", "nonveg"]),
      jain_friendly: z.boolean(),
      spice_level: z.number().int(),
      allergens: z.array(z.string()),
      prep_minutes: z.number().int(),
      eta_minutes: z.number().int(),
      rating: z.number(),
      is_available: z.boolean(),
      safety: z.object({
        allowed_for_user: z.boolean(),
        diet_ok: z.boolean(),
        allergen_conflicts: z.array(z.string()),
      }),
    })
  ),
});

// 3. add_to_cart
export const AddToCartInputShape = {
  restaurant_id: z.string().min(1).max(32),
  dish_id: z.string().min(1).max(32),
  quantity: z.number().int().min(1).max(20),
  notes: z.string().max(200).optional(),
  mode: z.enum(["increment", "set"]).optional().default("increment"),
  replace_dish_id: z.string().min(1).max(32).optional(),
  clear_existing: z.boolean().optional().default(false),
};

export const AddToCartDataSchema = z.object({
  cart: z.object({
    restaurant_id: z.string(),
    restaurant_name: z.string(),
    city: z.string(),
    items: z.array(CartItemOutSchema),
    pricing: PricingBreakdownSchema,
    version: z.number().int(),
  }),
  budget_inr: z.number().nullable(),
  within_budget: z.boolean(),
  invalidated_confirmation_id: z.boolean(),
  warnings: z.array(z.string()),
});

// 4. view_cart
export const ViewCartInputShape = {};

export const ViewCartDataSchema = z.object({
  empty: z.boolean(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      is_open: z.boolean(),
      eta_minutes: z.number().int(),
    })
    .nullable(),
  items: z.array(CartItemOutSchema),
  pricing: PricingBreakdownSchema,
  budget_inr: z.number().nullable(),
  within_budget: z.boolean(),
  cart_version: z.number().int(),
  has_active_confirmation: z.boolean(),
});

// 5. preview_order
export const PreviewOrderInputShape = {
  delivery_address: z.string().min(1).max(250).optional(),
};

export const PreviewOrderDataSchema = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  cart_hash: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  delivery_address: z.string(),
  items: z.array(CartItemOutSchema),
  pricing: PricingBreakdownSchema,
  budget_inr: z.number().nullable(),
  within_budget: z.boolean(),
  requires_extra_reconfirmation: z.boolean(),
  eta_minutes: z.number().int(),
  warnings: z.array(z.string()),
});

// 6. place_order
export const PlaceOrderInputShape = {
  confirmation_id: z.string().min(1).max(128),
  confirm_high_value: z.boolean().optional().default(false),
};

export const PlaceOrderDataSchema = z.object({
  order_id: z.string(),
  status: OrderStatusSchema,
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  delivery_address: z.string(),
  items: z.array(CartItemOutSchema),
  pricing: PricingBreakdownSchema,
  eta_minutes: z.number().int(),
  placed_at: z.string(),
});

// 7. track_order
export const TrackOrderInputShape = {
  order_id: z.string().min(1).max(64),
};

export const TrackOrderDataSchema = z.object({
  order_id: z.string(),
  status: OrderStatusSchema,
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  delivery_address: z.string(),
  eta_minutes: z.number().int().nullable(),
  items: z.array(CartItemOutSchema),
  pricing: PricingBreakdownSchema,
  grand_total_inr: z.number(),
  placed_at: z.string(),
  cancellable: z.boolean(),
  timeline: z.array(
    z.object({
      status: OrderStatusSchema,
      timestamp: z.string(),
    })
  ),
});

// 8. cancel_order
export const CancelOrderInputShape = {
  order_id: z.string().min(1).max(64),
  reason: z.string().max(200).optional(),
};

export const CancelOrderDataSchema = z.object({
  order_id: z.string(),
  status: z.literal("CANCELLED"),
  refund_amount_inr: z.number(),
  cancelled_at: z.string(),
  reason: z.string().nullable(),
});

export type SearchRestaurantsData = z.infer<typeof SearchRestaurantsDataSchema>;
export type GetMenuData = z.infer<typeof GetMenuDataSchema>;
export type AddToCartData = z.infer<typeof AddToCartDataSchema>;
export type ViewCartData = z.infer<typeof ViewCartDataSchema>;
export type PreviewOrderData = z.infer<typeof PreviewOrderDataSchema>;
export type PlaceOrderData = z.infer<typeof PlaceOrderDataSchema>;
export type TrackOrderData = z.infer<typeof TrackOrderDataSchema>;
export type CancelOrderData = z.infer<typeof CancelOrderDataSchema>;
export type CartItemOut = z.infer<typeof CartItemOutSchema>;
