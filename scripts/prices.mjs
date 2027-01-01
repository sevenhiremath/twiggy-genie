// Dish prices are a share of the price in the sample data. Running this twice changes nothing.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";

const read = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));

/** Works each price out from the sample data, never from the price already saved. */
export async function updatePrices(client) {
  const { share } = await read("../data/prices.json");
  const dishes = await read("../data/twiggy_genie_v1/dishes.json");
  const { rowCount } = await client.query(
    `UPDATE dishes SET price_paise = new.price
     FROM unnest($1::text[], $2::int[]) AS new(id, price)
     WHERE dishes.id = new.id AND dishes.price_paise <> new.price`,
    [dishes.map((d) => d.id), dishes.map((d) => Math.round(d.price * share) * 100)],
  );
  return rowCount;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { default: dotenv } = await import("dotenv");
  dotenv.config();
  const { hostname } = new URL(process.env.DATABASE_URL);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(hostname)) throw new Error("This only changes a local database. A production deploy updates the live prices.");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try { console.log(`Changed ${await updatePrices(client)} prices`); } finally { await client.end(); }
}
