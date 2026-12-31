"use client";

import { useEffect, useState } from "react";
import type { Food } from "@/lib/food/pick";
import { takeWaitingDish } from "./OrderButton";

/** After signing in, takes someone back to the dish they were ordering. */
export function FinishOrder() {
  const [dish, setDish] = useState<Pick<Food, "id"> | null>(null);
  useEffect(() => setDish(takeWaitingDish()), []);
  useEffect(() => { if (dish) window.location.replace(`/dish/${dish.id}`); }, [dish]);
  return null;
}
