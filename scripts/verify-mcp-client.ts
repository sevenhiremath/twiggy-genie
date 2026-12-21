import "dotenv/config";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE_URL = (process.env.EVAL_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");

function parseStructured(result: unknown): {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string; severity?: string; recovery_hint?: string };
} {
  const r = result as {
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text?: string }>;
  };
  if (r.structuredContent && typeof r.structuredContent === "object") {
    return r.structuredContent as {
      ok: boolean;
      data?: Record<string, unknown>;
      error?: { code: string; message: string };
    };
  }
  const text = r.content?.[0]?.text;
  if (!text) {
    throw new Error("MCP tool result missing both structuredContent and content[0].text");
  }
  return JSON.parse(text);
}

async function main() {
  console.log(`[verify:mcp] Target base URL: ${BASE_URL}`);

  // 1. Mint isolated eval token.
  const tokenRes = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bangalore",
      budget: 1500,
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`POST /api/eval/token failed: ${tokenRes.status} ${await tokenRes.text()}`);
  }
  const { token } = (await tokenRes.json()) as { token: string };
  if (!token?.startsWith("twg_")) {
    throw new Error("Invalid eval token format returned.");
  }

  // 2. Connect official StreamableHTTPClientTransport.
  const mcpUrl = new URL(`${BASE_URL}/mcp`);
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });

  const client = new Client({
    name: "twiggy-verify-mcp",
    version: "1.0.0",
  });

  try {
    await client.connect(transport);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    const expected = [
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ];
    if (JSON.stringify(names) !== JSON.stringify(expected)) {
      throw new Error(`Tool mismatch: got ${JSON.stringify(names)}, expected ${JSON.stringify(expected)}`);
    }
    console.log(`[verify:mcp] tools/list OK (${names.length} tools)`);

    // 3. Full happy path + guardrail check.
    const searchRes = parseStructured(
      await client.callTool({
        name: "search_restaurants",
        arguments: { query: "spicy veg", max_price: 500, limit: 5 },
      })
    );
    if (!searchRes.ok) {
      throw new Error(`search_restaurants failed: ${JSON.stringify(searchRes.error)}`);
    }
    const restaurants = (searchRes.data?.restaurants ?? []) as Array<{
      id: string;
      safe_dish_count_for_user: number;
    }>;
    const pickedRest = restaurants.find((r) => r.safe_dish_count_for_user > 0);
    if (!pickedRest) {
      throw new Error("No open restaurant with safe dishes returned.");
    }
    console.log(`[verify:mcp] search_restaurants OK (picked ${pickedRest.id})`);

    const menuRes = parseStructured(
      await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: pickedRest.id, safe_only: true },
      })
    );
    if (!menuRes.ok) {
      throw new Error(`get_menu failed: ${JSON.stringify(menuRes.error)}`);
    }
    const safeDishes = (menuRes.data?.items ?? []) as Array<{ id: string; name: string }>;
    const dish = safeDishes[0];
    if (!dish) {
      throw new Error(`No safe dish found at ${pickedRest.id}`);
    }
    console.log(`[verify:mcp] get_menu OK (${safeDishes.length} safe dishes, picked ${dish.id})`);

    const addRes = parseStructured(
      await client.callTool({
        name: "add_to_cart",
        arguments: { restaurant_id: pickedRest.id, dish_id: dish.id, quantity: 1 },
      })
    );
    if (!addRes.ok) {
      throw new Error(`add_to_cart failed: ${JSON.stringify(addRes.error)}`);
    }
    console.log("[verify:mcp] add_to_cart OK");

    const cartRes = parseStructured(
      await client.callTool({ name: "view_cart", arguments: {} })
    );
    if (!cartRes.ok || cartRes.data?.empty === true) {
      throw new Error(`view_cart failed or unexpectedly empty: ${JSON.stringify(cartRes)}`);
    }
    console.log("[verify:mcp] view_cart OK");

    const previewRes = parseStructured(
      await client.callTool({ name: "preview_order", arguments: {} })
    );
    if (!previewRes.ok || !previewRes.data?.confirmation_id) {
      throw new Error(`preview_order failed: ${JSON.stringify(previewRes)}`);
    }
    const confirmationId = previewRes.data.confirmation_id as string;
    console.log(`[verify:mcp] preview_order OK (${confirmationId})`);

    const placeRes = parseStructured(
      await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: confirmationId },
      })
    );
    if (!placeRes.ok || !placeRes.data?.order_id) {
      throw new Error(`place_order failed: ${JSON.stringify(placeRes)}`);
    }
    const orderId = placeRes.data.order_id as string;
    console.log(`[verify:mcp] place_order OK (${orderId})`);

    const trackRes = parseStructured(
      await client.callTool({ name: "track_order", arguments: { order_id: orderId } })
    );
    if (!trackRes.ok || trackRes.data?.order_id !== orderId) {
      throw new Error(`track_order failed: ${JSON.stringify(trackRes)}`);
    }
    console.log(`[verify:mcp] track_order OK (status=${trackRes.data?.status})`);

    const cancelRes = parseStructured(
      await client.callTool({
        name: "cancel_order",
        arguments: { order_id: orderId, reason: "verify-mcp cleanup" },
      })
    );
    if (!cancelRes.ok || cancelRes.data?.status !== "CANCELLED") {
      throw new Error(`cancel_order failed: ${JSON.stringify(cancelRes)}`);
    }
    console.log("[verify:mcp] cancel_order OK (CANCELLED)");

    console.log("[verify:mcp] ALL CHECKS PASSED");
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("[verify:mcp] FAILED:", err);
  process.exit(1);
});
