import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AuthUser } from "@/lib/auth/session";
import { addToCart, viewCart } from "@/lib/commerce/cart";
import { placeOrder, previewOrder } from "@/lib/commerce/checkout";
import { cancelOrder, trackOrder } from "@/lib/commerce/orders";
import { getMenu, searchRestaurants } from "@/lib/commerce/restaurants";
import { DomainError, type ApiEnvelope } from "@/lib/errors";
import {
  AddToCartDataSchema,
  AddToCartInputShape,
  CancelOrderDataSchema,
  CancelOrderInputShape,
  GetMenuDataSchema,
  GetMenuInputShape,
  PlaceOrderDataSchema,
  PlaceOrderInputShape,
  PreviewOrderDataSchema,
  PreviewOrderInputShape,
  SearchRestaurantsDataSchema,
  SearchRestaurantsInputShape,
  TrackOrderDataSchema,
  TrackOrderInputShape,
  ViewCartDataSchema,
  ViewCartInputShape,
  envelopeOutputShape,
} from "./schemas";

function toCallToolResult<T>(envelope: ApiEnvelope<T>): CallToolResult {
  const structured = envelope as unknown as Record<string, unknown>;
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(envelope),
      },
    ],
    structuredContent: structured,
    isError: !envelope.ok,
  };
}

async function runTool<T>(fn: () => Promise<T>): Promise<CallToolResult> {
  try {
    const data = await fn();
    return toCallToolResult({ ok: true, data });
  } catch (err) {
    if (err instanceof DomainError) {
      return toCallToolResult({ ok: false, error: err.toToolError() });
    }
    console.error("[MCP tool error]", err);
    const internal = new DomainError(
      "INTERNAL_ERROR",
      "An unexpected server error occurred while executing the tool."
    );
    return toCallToolResult({ ok: false, error: internal.toToolError() });
  }
}

export function createTwiggyMcpServer(authUser: AuthUser): McpServer {
  const server = new McpServer({
    name: "twiggy-genie",
    version: "1.0.0",
  });

  // 1. search_restaurants
  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search restaurants and matching safe dishes strictly in the authenticated user's city. Supports semantic modifiers (veg, jain, spicy, mild, dessert), cuisine, rating, ETA, price, and spice filters. Spice runs from 0 to 5: spicy means min_spice_level 3 or more, mild means max_spice_level 2. Returns closed_matches when matching restaurants are closed.",
      inputSchema: SearchRestaurantsInputShape,
      outputSchema: envelopeOutputShape(SearchRestaurantsDataSchema),
    },
    async (args) => runTool(() => searchRestaurants(authUser, args))
  );

  // 2. get_menu
  server.registerTool(
    "get_menu",
    {
      description:
        "Fetch a restaurant's menu with server-computed ETA, delivery fee, estimated 1-item total, and per-dish diet/allergen safety flags for the authenticated user.",
      inputSchema: GetMenuInputShape,
      outputSchema: envelopeOutputShape(GetMenuDataSchema),
    },
    async (args) => runTool(() => getMenu(authUser, args))
  );

  // 3. add_to_cart
  server.registerTool(
    "add_to_cart",
    {
      description:
        "Add, increment, set, or replace a dish in the authenticated user's single-restaurant cart. Enforces open status, city, dish ownership, diet, allergen, and quantity (1..20) guardrails before mutating or clearing. Invalidates any active confirmation_id.",
      inputSchema: AddToCartInputShape,
      outputSchema: envelopeOutputShape(AddToCartDataSchema),
    },
    async (args) => runTool(() => addToCart(authUser, args))
  );

  // 4. view_cart
  server.registerTool(
    "view_cart",
    {
      description:
        "View the authenticated user's current cart, authoritative integer-paise pricing breakdown, budget status, version, and active confirmation flag.",
      inputSchema: ViewCartInputShape,
      outputSchema: envelopeOutputShape(ViewCartDataSchema),
    },
    async () => runTool(() => viewCart(authUser))
  );

  // 5. preview_order
  server.registerTool(
    "preview_order",
    {
      description:
        "Re-validate cart items, diet, allergens, budget, and optional delivery_address against catalog-taint injection checks. Issues a single-use confirmation_id bound to a canonical SHA-256 cart_hash with a 10-minute TTL.",
      inputSchema: PreviewOrderInputShape,
      outputSchema: envelopeOutputShape(PreviewOrderDataSchema),
    },
    async (args) => runTool(() => previewOrder(authUser, args))
  );

  // 6. place_order
  server.registerTool(
    "place_order",
    {
      description:
        "Atomically place an order from a valid single-use confirmation_id. Enforces 6-step precedence (existence, replay, expiry, cart_hash drift, safety/budget, and strict > ₹2,000 confirm_high_value gate) and clears the cart on commit.",
      inputSchema: PlaceOrderInputShape,
      outputSchema: envelopeOutputShape(PlaceOrderDataSchema),
    },
    async (args) => runTool(() => placeOrder(authUser, args))
  );

  // 7. track_order
  server.registerTool(
    "track_order",
    {
      description:
        "Track an order owned by the authenticated user. Returns materialized status (PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, CANCELLED), decaying ETA, timeline, and cancellable flag.",
      inputSchema: TrackOrderInputShape,
      outputSchema: envelopeOutputShape(TrackOrderDataSchema),
    },
    async (args) => runTool(() => trackOrder(authUser, args.order_id))
  );

  // 8. cancel_order
  server.registerTool(
    "cancel_order",
    {
      description:
        "Cancel an order owned by the authenticated user while it is in PLACED, ACCEPTED, or PREPARING status (first 90 seconds). Atomically records CANCELLED status and full refund.",
      inputSchema: CancelOrderInputShape,
      outputSchema: envelopeOutputShape(CancelOrderDataSchema),
    },
    async (args) => runTool(() => cancelOrder(authUser, args.order_id, args.reason))
  );

  return server;
}
