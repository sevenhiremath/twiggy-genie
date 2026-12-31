"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { loginFor } from "@/lib/auth/next";
import type { Food } from "@/lib/food/pick";

type Dish = Pick<Food, "id" | "restaurantId">;

async function add(dish: Dish, clear = false) {
  const res = await fetch("/api/cart/items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ restaurant_id: dish.restaurantId, dish_id: dish.id, quantity: 1, clear_existing: clear }),
  });
  if (res.ok) return null;
  const body = await res.json().catch(() => null);
  return { code: body?.error?.code as string | undefined, message: (body?.error?.message as string | undefined) ?? "Couldn't add that. Please try again." };
}

export function OrderButton({ dish }: { dish: Dish }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [mixed, setMixed] = useState(false);
  const [error, setError] = useState("");

  const order = async (clear = false) => {
    setBusy(true); setError("");
    try {
      const problem = await add(dish, clear);
      if (!problem) return router.push("/cart");
      if (problem.code === "UNAUTHORIZED") return router.push(loginFor(`/dish/${dish.id}`));
      if (problem.code === "MIXED_RESTAURANT_CART") setMixed(true);
      else setError(problem.message);
    } catch {
      setError("Can't reach the server. Check your connection and try again.");
    }
    setBusy(false);
  };

  if (mixed) return (
    <>
      <p className="tell" role="alert">Your cart has food from another place. You can order from one place at a time.</p>
      <button type="button" className="btn" disabled={busy} onClick={() => order(true)}>Empty cart and add this</button>
      <button type="button" className="btn second" onClick={() => router.push("/cart")}>Keep my cart</button>
    </>
  );
  return (
    <>
      <button type="button" className="btn" disabled={busy} onClick={() => order()}>{busy ? "Adding" : "Order this"}</button>
      {error && <p className="tell" role="alert">{error}</p>}
    </>
  );
}
