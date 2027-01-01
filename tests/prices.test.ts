import "dotenv/config";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { dishes } from "@/db/schema";
import { getDb } from "@/db";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

it.skipIf(!process.env.DATABASE_URL)("charges the set share of the sample price for every dish", async () => {
  const { share } = read("data/prices.json");
  const sample: { id: string; price: number }[] = read("data/twiggy_genie_v1/dishes.json");
  const saved = new Map((await getDb().select({ id: dishes.id, price: dishes.pricePaise }).from(dishes)).map((d) => [d.id, d.price]));
  expect(sample.filter((d) => saved.get(d.id) !== Math.round(d.price * share) * 100)).toEqual([]);
});
