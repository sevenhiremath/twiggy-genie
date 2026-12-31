import type { Metadata } from "next";
import Link from "next/link";
import type { CSSProperties } from "react";
import { DishOrder } from "@/components/food/DishOrder";
import { Pic, Shell } from "@/components/food/Shell";
import { loginFor } from "@/lib/auth/next";
import { getCookieAuthUser } from "@/lib/auth/session";
import { viewCart } from "@/lib/commerce/cart";
import { GUEST, listFood, whyNot } from "@/lib/food/list";
import { PHOTOS } from "@/lib/food/photos";
import { KIND, moreFrom, rupees, type Food } from "@/lib/food/pick";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dish | Twiggy Genie" };

const and = (list: string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

export default async function DishPage({ params }: { params: Promise<{ id: string }> }) {
  const [user, { id }] = await Promise.all([getCookieAuthUser(), params]);
  const eater = user ?? GUEST;
  const foods = await listFood(eater);
  const food = foods.find((f) => f.id === id);

  if (!food) {
    const { why, fixable } = await whyNot(eater, id);
    return (
      <Shell city={eater.city} signedIn={!!user}>
        <main className="main center">
          <h1>You can&apos;t order this one</h1>
          <p className="sub">{why}</p>
          <div className="do mid">
            <Link className="btn" href="/">See what you can order</Link>
            {user && fixable && <Link className="btn second" href="/profile">Change my profile</Link>}
          </div>
        </main>
      </Shell>
    );
  }

  const photo = PHOTOS[food.base];
  const allergens = food.allergens.map((a) => a.replaceAll("_", " "));
  return (
    <Shell city={eater.city} signedIn={!!user} login={loginFor(`/dish/${food.id}`)}>
      <main className="main">
        <section className={photo ? "one dish" : "one dish nopic"}>
          {photo && (
            <div>
              <Pic src={photo.img} alt={food.base} />
              <a className="by" href={photo.page} target="_blank" rel="noopener noreferrer">Photo by {photo.by}</a>
            </div>
          )}
          <div>
            <h1>{food.name}</h1>
            <p className="from">{food.place}</p>
            <p className="line">{rupees(food.price)} · {food.minutes} min · ★ {food.rating.toFixed(1)} · {food.km} km away</p>
            <p className="line-2">
              {KIND[food.vegType]}. Spice {food.spice} out of 5.<br />
              {allergens.length ? <b>Contains {and(allergens)}.</b> : "No allergens listed on the menu."}
            </p>
            <DishOrder key={food.id} dish={food} cart={user && (await viewCart(user))} />
          </div>
        </section>
        <More place={food.place} foods={moreFrom(food, foods)} />
        <p className="foot">The photos are real, but these restaurants, prices, ratings and times are sample data. The photos weren&apos;t taken there.</p>
      </main>
    </Shell>
  );
}

/** What else this place cooks. One cart holds one place, so these can go in the same order. */
function More({ place, foods }: { place: string; foods: Food[] }) {
  if (!foods.length) return null;
  const big = foods.filter((f) => PHOTOS[f.base]).slice(0, 4);
  const plain = foods.filter((f) => !big.includes(f));
  return (
    <section className="also">
      <h2>More from {place}</h2>
      <div className="row">
        {big.map((f) => (
          <Link key={f.id} className="card" href={`/dish/${f.id}`} style={{ "--s": PHOTOS[f.base].shape } as CSSProperties}>
            <Pic src={PHOTOS[f.base].img} alt="" />
            <div className="name"><span>{f.name}</span><span>{rupees(f.price)}</span></div>
            <p className="facts">{f.minutes} min · {KIND[f.vegType]}</p>
          </Link>
        ))}
      </div>
      <div className="plain">
        <ul>
          {plain.map((f) => (
            <li key={f.id}><Link href={`/dish/${f.id}`}><div className="name"><span>{f.name}</span><span>{rupees(f.price)}</span></div><p>{f.minutes} min · {KIND[f.vegType]}</p></Link></li>
          ))}
        </ul>
      </div>
    </section>
  );
}
