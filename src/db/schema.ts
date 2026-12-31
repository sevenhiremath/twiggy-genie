import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  doublePrecision,
  real,
  timestamp,
  jsonb,
  primaryKey,
  index,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";
export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface SnapshotOrderItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price_paise: number;
  unit_price_inr: number;
  line_total_paise: number;
  line_total_inr: number;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  prep_minutes: number;
  allergens: string[];
  notes: string;
}

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash"),
    name: text("name").notNull(),
    isEval: boolean("is_eval").notNull().default(false),
    address: text("address").notNull(),
    city: text("city").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    diet: text("diet").$type<DietType>().notNull(),
    allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
    defaultBudgetPaise: integer("default_budget_paise"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("users_eval_created_idx").on(t.isEval, t.createdAt),
    check("users_diet_chk", sql`${t.diet} IN ('veg', 'jain', 'eggetarian', 'nonveg')`),
    check(
      "users_budget_pos_chk",
      sql`${t.defaultBudgetPaise} IS NULL OR ${t.defaultBudgetPaise} > 0`
    ),
  ]
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull(), // "eval" | "personal"
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("api_tokens_user_idx").on(t.userId)]
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(), // R001..R120 verbatim
    name: text("name").notNull().unique(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    description: text("description").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: real("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (t) => [
    index("restaurants_city_idx").on(t.city),
    index("restaurants_city_cuisine_idx").on(t.city, t.cuisine),
    check("restaurants_price_band_chk", sql`${t.priceBand} BETWEEN 1 AND 4`),
  ]
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(), // D0001..D3000 verbatim
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    vegType: text("veg_type").$type<VegType>().notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
    pricePaise: integer("price_paise").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: real("rating").notNull(),
    isAvailable: boolean("is_available").notNull().default(true),
  },
  (t) => [
    index("dishes_restaurant_idx").on(t.restaurantId),
    check("dishes_veg_type_chk", sql`${t.vegType} IN ('veg', 'egg', 'nonveg')`),
    check("dishes_spice_chk", sql`${t.spiceLevel} BETWEEN 0 AND 5`),
    check("dishes_price_pos_chk", sql`${t.pricePaise} > 0`),
    check("dishes_prep_pos_chk", sql`${t.prepMinutes} > 0`),
  ]
);

export const carts = pgTable("carts", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const cartItems = pgTable(
  "cart_items",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => carts.userId, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    notes: text("notes").notNull().default(""),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.dishId] }),
    check("cart_items_qty_chk", sql`${t.quantity} BETWEEN 1 AND 20`),
  ]
);

export const orderConfirmations = pgTable(
  "order_confirmations",
  {
    id: text("id").primaryKey(), // conf_<32 hex>
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    cartVersion: integer("cart_version").notNull(),
    cartHash: text("cart_hash").notNull(),
    cartSnapshot: jsonb("cart_snapshot").$type<SnapshotOrderItem[]>().notNull(),
    deliveryAddress: text("delivery_address").notNull(),
    itemTotalPaise: integer("item_total_paise").notNull(),
    deliveryFeePaise: integer("delivery_fee_paise").notNull(),
    taxesPaise: integer("taxes_paise").notNull(),
    grandTotalPaise: integer("grand_total_paise").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    requiresExtraReconfirmation: boolean("requires_extra_reconfirmation").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    used: boolean("used").notNull().default(false),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("order_confirmations_user_active_idx").on(t.userId, t.used, t.invalidatedAt),
  ]
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(), // ORD-<8 uppercase hex>
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    restaurantName: text("restaurant_name").notNull(),
    confirmationId: text("confirmation_id")
      .notNull()
      .unique()
      .references(() => orderConfirmations.id, { onDelete: "cascade" }),
    status: text("status").$type<OrderStatus>().notNull(),
    itemsSnapshot: jsonb("items_snapshot").$type<SnapshotOrderItem[]>().notNull(),
    deliveryAddress: text("delivery_address").notNull(),
    itemTotalPaise: integer("item_total_paise").notNull(),
    deliveryFeePaise: integer("delivery_fee_paise").notNull(),
    taxesPaise: integer("taxes_paise").notNull(),
    grandTotalPaise: integer("grand_total_paise").notNull(),
    baseEtaMinutes: integer("base_eta_minutes").notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull(),
    preparingAt: timestamp("preparing_at", { withTimezone: true }).notNull(),
    outForDeliveryAt: timestamp("out_for_delivery_at", { withTimezone: true }).notNull(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }).notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    refundAmountPaise: integer("refund_amount_paise"),
  },
  (t) => [
    index("orders_user_placed_idx").on(t.userId, t.placedAt),
    check(
      "orders_status_chk",
      sql`${t.status} IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')`
    ),
  ]
);

export interface OrderLimits { diet?: DietType; allergens?: string[]; budget?: number }

export const chatSessions = pgTable(
  "chat_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New Order"),
    orderLimits: jsonb("order_limits").$type<OrderLimits>(),
    languageMode: text("language_mode").notNull().default("auto"), // "auto" | "en" | "hinglish"
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("chat_sessions_user_idx").on(t.userId, t.updatedAt)]
);

/** The bill as the chat shows it. */
export interface Bill {
  place: string;
  items: { name: string; quantity: number; total: number }[];
  food: number;
  delivery: number;
  tax: number;
  total: number;
  address: string;
}

export interface CheckoutPrompt {
  /** Missing on messages saved before the chat drew its own bill. */
  bill?: Bill;
  confirmationId: string;
  step: 1 | 2;
  totalPaise: number;
  highValue: boolean;
}

export const requestWindows = pgTable("request_windows", {
  key: text("key").primaryKey(),
  bucket: integer("bucket").notNull(),
  hits: integer("hits").notNull(),
}, (t) => [index("request_windows_bucket_idx").on(t.bucket)]);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // "user" | "assistant"
    content: text("content").notNull(),
    checkout: jsonb("checkout").$type<CheckoutPrompt>(),
    toolCalls: jsonb("tool_calls").$type<Array<Record<string, unknown>>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("chat_messages_session_created_idx").on(t.sessionId, t.createdAt)]
);
