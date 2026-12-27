import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import type { AuthUser } from "@/lib/auth/session";
import { createTwiggyMcpServer } from "@/lib/mcp/server";

it("tells clients which tools only read, and how to order safely", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createTwiggyMcpServer({ id: "x" } as AuthUser).connect(b);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(a);
  const { tools } = await client.listTools();
  const names = (hint: "readOnlyHint" | "destructiveHint") =>
    tools.filter((t) => t.annotations?.[hint]).map((t) => t.name).sort();
  expect(tools).toHaveLength(8);
  expect(names("readOnlyHint")).toEqual(["get_menu", "search_restaurants", "track_order", "view_cart"]);
  expect(names("destructiveHint")).toEqual(["add_to_cart", "cancel_order", "place_order"]);
  expect(client.getInstructions()).toMatch(/wait for the user to say yes before place_order/);
  await client.close();
});
