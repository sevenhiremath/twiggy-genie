"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { loginFor } from "@/lib/auth/next";
import type { Food } from "@/lib/food/pick";

type Dish = Pick<Food, "id" | "restaurantId">;

async function add(dish: Dish, quantity: number, clear: boolean) {
  const res = await fetch("/api/cart/items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ restaurant_id: dish.restaurantId, dish_id: dish.id, quantity, clear_existing: clear }),
  });
  if (res.ok) return null;
  const body = await res.json().catch(() => null);
  return { code: body?.error?.code as string | undefined, message: (body?.error?.message as string | undefined) ?? "Couldn't add that. Please try again." };
}

interface Props {
  dish: Dish;
  quantity?: number;
  label?: string;
  /** The other restaurant in the cart, if we know it. */
  cartPlace?: string;
  /** Shown before the button, like the count. */
  children?: ReactNode;
}

export function OrderButton({ dish, quantity = 1, label = "Order this", cartPlace, children }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [mixed, setMixed] = useState(false);
  const [error, setError] = useState("");

  const order = async (clear = false) => {
    setBusy(true); setError("");
    try {
      const problem = await add(dish, quantity, clear);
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
      <p className="tell" role="alert">Your cart has food from {cartPlace ?? "another place"}. You can order from one place at a time.</p>
      <button type="button" className="btn" disabled={busy} onClick={() => order(true)}>Empty cart and add this</button>
      <button type="button" className="btn second" disabled={busy} onClick={() => setMixed(false)}>Keep my cart</button>
    </>
  );
  return (
    <>
      {children}
      <button type="button" className="btn" disabled={busy} onClick={() => order()}>{busy ? "Adding" : label}</button>
      {error && <p className="tell" role="alert">{error}</p>}
    </>
  );
}
