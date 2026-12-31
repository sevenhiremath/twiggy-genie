import type { ReactNode } from "react";
import { PHOTOS } from "@/lib/food/photos";
import type { Food } from "@/lib/food/pick";
import { Pic } from "./Shell";

/** One dish, big: the photo, then the words, then the buttons. */
export function OneDish({ food, text, children }: { food: Food; text: string; children: ReactNode }) {
  const photo = PHOTOS[food.base];
  return (
    <section className={photo ? "one" : "one nopic"}>
      {photo && <Pic src={photo.img} alt={food.base} />}
      <div>
        <h1>{food.name}</h1>
        <p className="why">{text}</p>
        <p className="facts">₹{food.price} · {food.minutes} min · ★ {food.rating.toFixed(1)} · {food.km} km away</p>
        <p className="from">{food.place}</p>
        <div className="do">{children}</div>
      </div>
    </section>
  );
}
