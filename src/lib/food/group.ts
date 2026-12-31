import { baseName } from "./pick";

export interface GroupDish { id: string; name: string; price_inr: number; spice_level: number; allergens: string[] }
export interface Person { name: string; host: boolean; dishes: { name: string; quantity: number; total_inr: number }[] }
interface CartLine { name: string; quantity: number; unit_price_inr: number; notes: string }

/** Who ordered what. Friends' names are kept in the dish's note, like "Asha ×1, Ravi ×2". The rest is the host's. */
export function byPerson(items: CartLine[], hostName: string): Person[] {
  const host: Person = { name: hostName, host: true, dishes: [] };
  const friends = new Map<string, Person>();
  for (const item of items) {
    const count = new Map<string, number>();
    let left = item.quantity;
    for (const entry of item.notes.split(", ")) {
      const [, name, n] = entry.match(/^(.+) ×(\d+)$/) ?? [];
      const take = Math.min(Number(n ?? 0), left); // the host may have lowered the count since
      if (!take) continue;
      count.set(name, (count.get(name) ?? 0) + take);
      left -= take;
    }
    const line = (quantity: number) => ({ name: item.name, quantity, total_inr: Math.round(item.unit_price_inr * quantity * 100) / 100 });
    if (left) host.dishes.push(line(left));
    for (const [name, quantity] of count) {
      const friend = friends.get(name) ?? { name, host: false, dishes: [] };
      friend.dishes.push(line(quantity));
      friends.set(name, friend);
    }
  }
  return [host, ...friends.values()].filter((p) => p.dishes.length);
}

/** "Large" for "Vada Pav (Large)", or nothing if the menu gives no size. */
export const sizeOf = (name: string) => name.slice(baseName(name).length).replace(/[ ()]/g, "");

/** One entry per dish, with its sizes from cheapest up. Exact repeats are left out. */
export function bySize<T extends GroupDish>(menu: T[]): T[][] {
  const dishes = new Map<string, T[]>();
  for (const d of [...menu].sort((a, b) => a.price_inr - b.price_inr)) {
    const sizes = dishes.get(baseName(d.name)) ?? [];
    const same = (o: T) => o.name === d.name && o.price_inr === d.price_inr && o.spice_level === d.spice_level && o.allergens.join() === d.allergens.join();
    if (!sizes.some(same)) sizes.push(d);
    dishes.set(baseName(d.name), sizes);
  }
  return [...dishes.values()];
}
