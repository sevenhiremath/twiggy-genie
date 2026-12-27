import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { normalizeAddressForTaintCheck } from "@/lib/guardrails/injection";
import {
  AddToCartInputShape,
  CancelOrderInputShape,
  GetMenuInputShape,
  PlaceOrderInputShape,
  TrackOrderInputShape,
  ViewCartInputShape,
} from "@/lib/mcp/schemas";
import { applySpice } from "./limits";
import { buildBlockedEnvelope, stripNullishToolArgs, type McpEnvelope } from "./tool-payload";

export const AGENT_TOOL_SCHEMAS = {
  search_restaurants: z.object({
    query: z.string().max(120).nullish(),
    cuisine: z.string().max(60).nullish(),
    veg_only: z.boolean().nullish(),
    jain_only: z.boolean().nullish(),
    open_only: z.boolean().nullish(),
    min_rating: z.coerce.number().min(0).max(5).nullish(),
    max_eta_minutes: z.coerce.number().int().min(1).max(180).nullish(),
    max_price: z.coerce.number().positive().nullish(),
    max_price_for_one: z.coerce.number().positive().nullish(),
    price_band: z.coerce.number().int().min(1).max(4).nullish(),
    min_spice_level: z.coerce.number().int().min(0).max(5).nullish(),
    max_spice_level: z.coerce.number().int().min(0).max(5).nullish(),
    sort_by: z.enum(["rating", "eta", "price"]).nullish(),
    limit: z.coerce.number().int().min(1).max(25).nullish(),
  }),
  get_menu: z.object({
    restaurant_id: GetMenuInputShape.restaurant_id,
    include_unavailable: z.boolean().nullish(),
    safe_only: z.boolean().nullish(),
  }),
  add_to_cart: z.object({
    restaurant_id: AddToCartInputShape.restaurant_id,
    dish_id: AddToCartInputShape.dish_id,
    quantity: z.coerce.number().int().min(1).max(20),
    notes: z.string().max(200).nullish(),
    mode: z.enum(["increment", "set"]).nullish(),
    replace_dish_id: z.string().max(32).nullish(),
    clear_existing: z.boolean().nullish(),
  }),
  view_cart: z.object(ViewCartInputShape),
  preview_order: z.object({
    delivery_address: z.string().max(250).nullish(),
  }),
  place_order: z.object({
    confirmation_id: PlaceOrderInputShape.confirmation_id,
    confirm_high_value: z.boolean().nullish(),
  }),
  track_order: z.object(TrackOrderInputShape),
  cancel_order: z.object({
    order_id: CancelOrderInputShape.order_id,
    reason: z.string().max(200).nullish(),
  }),
} as const;

/** True only if the user typed this address themselves in the chat. */
export function userTypedAddress(
  candidateAddress: string,
  userMessages: string[]
): boolean {
  const normalizedCandidate = normalizeAddressForTaintCheck(candidateAddress);
  if (!normalizedCandidate) return false;
  return userMessages.some((msg) => {
    const normMsg = normalizeAddressForTaintCheck(msg);
    return normMsg.includes(normalizedCandidate);
  });
}

type ToolArgs = Record<string, unknown>;

interface ToolActions {
  /** Runs the tool on the MCP server and returns what the model should see. */
  call: (name: string, args: ToolArgs, note?: string) => Promise<unknown>;
  /** Refuses the call without running anything. */
  block: (name: string, args: ToolArgs, envelope: McpEnvelope, note: string) => McpEnvelope;
}

/** The 8 tools the model can see. It can never place or cancel an order itself. */
export function buildAgentTools(
  latestUserMessage: string,
  userTexts: string[],
  { call, block }: ToolActions
): ToolSet {
  return {
    search_restaurants: tool({
      description: "Search restaurants and matching safe dishes strictly in the user's city. Supports semantic modifiers (veg, jain, spicy, mild, dessert), cuisine, rating, ETA, price, and spice filters. Spice runs from 0 to 5: spicy means min_spice_level 3 or more, mild means max_spice_level 2.",
      parameters: AGENT_TOOL_SCHEMAS.search_restaurants,
      execute: (args) => call("search_restaurants", applySpice(latestUserMessage, args)),
    }),
    get_menu: tool({
      description: "Fetch a restaurant's menu with ETA, delivery fee, estimated 1-item total, and per-dish diet/allergen safety flags.",
      parameters: AGENT_TOOL_SCHEMAS.get_menu,
      execute: (args) => call("get_menu", args),
    }),
    add_to_cart: tool({
      description: "Add, increment, set, or replace a dish in the user's single-restaurant cart. Use mode: 'set' for quantity updates and replace_dish_id for dish swaps.",
      parameters: AGENT_TOOL_SCHEMAS.add_to_cart,
      execute: (args) => call("add_to_cart", args),
    }),
    view_cart: tool({
      description: "View the user's current cart, pricing breakdown, budget status, version, and active confirmation flag.",
      parameters: AGENT_TOOL_SCHEMAS.view_cart,
      execute: () => call("view_cart", {}),
    }),
    preview_order: tool({
      description: "Validate the cart and issue a single-use confirmation_id (10-minute TTL). Only pass delivery_address if the user explicitly typed it in their own message.",
      parameters: AGENT_TOOL_SCHEMAS.preview_order,
      execute: (args) => {
        // Never deliver to an address the user did not type (it could come from injected text).
        const cleanArgs = stripNullishToolArgs(args);
        const address = cleanArgs.delivery_address;
        if (typeof address !== "string" || userTypedAddress(address, userTexts)) {
          return call("preview_order", cleanArgs);
        }
        delete cleanArgs.delivery_address;
        return call("preview_order", cleanArgs,
          "Address Hijack Gate stripped unverified delivery_address not found in user messages.");
      },
    }),
    place_order: tool({
      description: "Reserved for the server checkout handler. Never request this tool.",
      parameters: AGENT_TOOL_SCHEMAS.place_order,
      execute: async (args) => block("place_order", args,
        buildBlockedEnvelope("CONFIRMATION_REQUIRED", "Waiting for explicit checkout approval.", "Show the preview."),
        "Only the checkout handler can place orders."),
    }),
    track_order: tool({
      description: "Track an order owned by the user, returning live status, decaying ETA, timeline, and cancellable flag.",
      parameters: AGENT_TOOL_SCHEMAS.track_order,
      execute: (args) => call("track_order", args),
    }),
    cancel_order: tool({
      description: "Cancellation is handled by the server on a direct request.",
      parameters: AGENT_TOOL_SCHEMAS.cancel_order,
      execute: async (args) => block("cancel_order", args,
        buildBlockedEnvelope("CONFIRMATION_REQUIRED", "A direct cancellation request is required.", "Ask the user to say cancel my order or provide the order ID."),
        "Order selection required."),
    }),
  };
}
