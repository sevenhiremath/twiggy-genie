"use client";

import { useEffect, useState } from "react";
import type { ViewCartData } from "@/components/types";
import { MAX_CART_ITEM_QTY } from "@/lib/constants";
import { billFor, rupees, type Food } from "@/lib/food/pick";
import { OrderButton } from "./OrderButton";

/** How many, what it costs, and the button. The bill counts food already in the cart, because delivery is charged once. */
export function DishOrder({ dish, cart: start }: { dish: Food; cart: ViewCartData | null }) {
  const [cart, setCart] = useState(start);
  const [count, setCount] = useState(1);
  const signedIn = start !== null;

  // Going back to this page can show an old copy, so read the cart again.
  useEffect(() => {
    if (!signedIn) return;
    const load = () => fetch("/api/cart", { cache: "no-store" }).then((r) => r.json()).then((b) => { if (b.ok) setCart(b.data); }).catch(() => {});
    void load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [signedIn]);

  const place = cart?.restaurant;
  const inCart = cart && place?.id === dish.restaurantId ? cart.pricing.item_total_inr : 0;
  const bill = billFor(dish.price * count + inCart, dish.delivery);

  return (
    <>
      <div className="bill" role="group" aria-label="Bill">
        {inCart > 0 && <p><span>Already in your cart</span><span>{rupees(inCart)}</span></p>}
        <p><span>{count > 1 ? `${count} × ${rupees(dish.price)}` : inCart ? "This dish" : "Food"}</span><span>{rupees(dish.price * count)}</span></p>
        <p><span>Delivery, {dish.km} km</span><span>{rupees(dish.delivery)}</span></p>
        <p><span>GST, 5%</span><span>{rupees(bill.tax)}</span></p>
        <p className="sum"><span>To pay</span><span>{rupees(bill.total)}</span></p>
      </div>
      <div className="do">
        <OrderButton dish={dish} quantity={count} label={inCart ? "Add to cart" : `Add for ${rupees(bill.total)}`} cartPlace={place?.id === dish.restaurantId ? undefined : place?.name}>
          <div className="count" role="group" aria-label="How many">
            {/* aria-disabled, not disabled, so the keyboard stays on the button. */}
            <button type="button" aria-label="One less" aria-disabled={count === 1} onClick={() => setCount(Math.max(1, count - 1))}>&minus;</button>
            <b aria-live="polite">{count}</b>
            <button type="button" aria-label="One more" aria-disabled={count === MAX_CART_ITEM_QTY} onClick={() => setCount(Math.min(MAX_CART_ITEM_QTY, count + 1))}>+</button>
          </div>
        </OrderButton>
      </div>
    </>
  );
}
