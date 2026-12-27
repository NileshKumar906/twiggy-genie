import { useState, type FormEvent } from 'react';
import { ArrowUpRight, Clock, Plus, Star, Search } from 'lucide-react';
import { diets, label, money, type Browse, type Option, type Cart } from './api.ts';
import { Bowl, Plate } from './art.tsx';

const prompts = ['Mild South Indian food', 'Something vegetarian', 'Dinner for two', 'A meal under ₹300'];
export function Welcome({ ask, browse }: { ask: (message: string) => void; browse: () => void }) {
  return (
    <div className="welcome">
      <Bowl large />
      <h1>
        What are you <em>craving?</em>
      </h1>
      <p>Tell Genie what you’re in the mood for, in English or Hinglish.</p>
      <div className="prompts">
        {prompts.map((p, i) => (
          <button key={p} onClick={() => ask(p)}>
            <Plate kind={i} />
            <span>{p}</span>
            <ArrowUpRight size={17} />
          </button>
        ))}
      </div>
      <div className="choices">
        <button className="link" onClick={() => ask('Help me decide what to eat')}>
          Help me decide
        </button>
        <span>or</span>
        <button className="link" onClick={browse}>
          Browse the menu
        </button>
      </div>
    </div>
  );
}

export function Filters({
  search,
  seed,
}: {
  search: (filters: Browse, caption: string) => void;
  seed: string;
}) {
  const [meal, setMeal] = useState(false);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const term = String(data.get('dish')).trim();
    const second = String(data.get('second') ?? '').trim();
    const cuisine = String(data.get('cuisine'));
    const diet = data.get('diet') as Browse['diet'];
    const sort = data.get('sort') as Browse['sort'];
    const price = Number(data.get('price'));
    const mild = data.has('mild');
    const allergens = data.getAll('exclude').map(String);
    search(
      {
        ...(meal
          ? { meal: [term ? { dish_name: term } : {}, second ? { dish_name: second } : {}] }
          : term
            ? { dish_name: term }
            : {}),
        ...(allergens.length ? { allergens } : {}),
        ...(cuisine ? { cuisine } : {}),
        ...(diet ? { diet } : {}),
        ...(sort ? { sort } : {}),
        ...(price ? { max_total: price } : {}),
        ...(mild ? { max_spice: 2 } : {}),
      },
      [
        meal ? 'Two dishes' : 'Browse',
        term,
        second,
        cuisine,
        allergens.length ? 'Exclude ' + allergens.map(label).join(', ') : '',
        diet && diets[diet],
        price ? money(price) + ' max' : '',
        mild ? 'Mild' : '',
        sort && label(sort),
      ]
        .filter(Boolean)
        .join(' · '),
    );
  }
  return (
    <form className="browseFilters" onSubmit={submit}>
      <p>
        Search the catalogue without AI. Saved, chat and bag restrictions apply. New chat clears only chat
        filters.
      </p>
      <label>
        {meal ? 'First dish' : 'Dish name'}
        <input name="dish" defaultValue={seed} placeholder="Try dosa or paneer" maxLength={120} />
      </label>
      <label className="check">
        <input type="checkbox" checked={meal} onChange={(e) => setMeal(e.target.checked)} />
        Find a two-dish combination
      </label>
      {meal && (
        <label>
          Second dish
          <input name="second" placeholder="Any matching dish" maxLength={120} />
        </label>
      )}
      <label>
        Cuisine
        <select name="cuisine">
          <option value="">All cuisines</option>
          {[
            'South Indian',
            'North Indian',
            'Biryani',
            'Chinese',
            'Street Food',
            'Healthy',
            'Desserts',
            'Seafood',
          ].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <div className="pair">
        <label>
          Diet
          <select name="diet">
            <option value="">Saved diet</option>
            {Object.entries(diets)
              .filter(([v]) => v !== 'nonveg')
              .map(([v, n]) => (
                <option value={v} key={v}>
                  {n}
                </option>
              ))}
          </select>
        </label>
        <label>
          Total cap (₹)
          <input name="price" type="number" min={1} max={2147483647} placeholder="Optional" />
        </label>
      </div>
      <label>
        Sort by
        <select name="sort">
          <option value="">Recommended</option>
          <option value="price">Price: low first</option>
          <option value="eta">Fastest</option>
          <option value="rating">Rating</option>
        </select>
      </label>
      <label className="check">
        <input type="checkbox" name="mild" />
        Mild only · up to 2/5
      </label>
      <fieldset>
        <legend>Additional allergen exclusions</legend>
        {['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'].map((v) => (
          <label className="check" key={v}>
            <input type="checkbox" name="exclude" value={v} />
            {label(v)}
          </label>
        ))}
      </fieldset>
      <button className="primary">
        <Search />
        Find food
      </button>
    </form>
  );
}

export function Cards({
  options,
  bag,
  selectMeal,
  active,
  add,
  menu,
  limits,
}: {
  options: Option[];
  bag: Cart | null;
  selectMeal: (index: number) => void;
  active: boolean;
  add: (id: string, n: number, name: string) => void;
  menu: (id: string) => void;
  limits: Cart['effective'] | undefined;
}) {
  return (
    <>
      {limits && (
        <div className="reasons">
          <span>{diets[limits.diet]}</span>
          {limits.max_total && <span>Within {money(limits.max_total)}</span>}
          {limits.max_price && <span>{money(limits.max_price)} per item</span>}
          {limits.max_spice != null && (
            <span>{limits.max_spice === 2 ? 'Mild · ' : ''}Spice ≤ {limits.max_spice}/5</span>
          )}
          {!!limits.allergens.length && (
            <span>Excluding labels: {limits.allergens.map(label).join(', ')}</span>
          )}
        </div>
      )}
      <div className="cards">
        {options.map((o, i) => {
          const d = o.type === 'dish' ? o.dish : null,
            r = o.restaurant;
          const otherVenue = bag?.restaurant && bag.restaurant.restaurant_id !== r.restaurant_id;
          const enabled = active && !!bag && !otherVenue;
          const subtotal = o.type === 'meal' ? o.meal.total : o.dish.price;
          const projected = (bag?.total ?? 0) + subtotal;
          const kind = ['South Indian', 'Healthy', 'Biryani', 'Street Food'].indexOf(r.cuisine);
          return (
            <article className="food" key={i}>
              <div className={'picture tone' + (kind < 0 ? i : kind)}>
                {kind < 0 ? <Bowl /> : <Plate kind={kind} />}
                <span>{r.cuisine}</span>
              </div>
              <div className="detail">
                <button className="restaurant" disabled={!active} onClick={() => menu(r.restaurant_id)}>
                  {r.name} <ArrowUpRight size={14} />
                </button>
                {o.differs && <b className="alternative">Different {o.differs}</b>}
                <h3>{d?.name ?? 'Meal combination'}</h3>
                <div className="meta">
                  <Clock />
                  {d?.eta_minutes ?? (o.type === 'meal' ? o.meal.eta_minutes : 0)} min <Star />
                  {r.rating} venue
                </div>
                {d && (
                  <small>
                    {d.jain_friendly ? 'Jain-friendly · ' : ''}
                    {label(d.veg_type)} · Spice {d.spice_level}/5
                    {d.allergens.length ? ' · Contains labels: ' + d.allergens.map(label).join(', ') : ''}
                  </small>
                )}
                {o.type === 'meal' &&
                  o.meal.items.map((line) => (
                    <div key={line.dish_id} className="mealLine">
                      <span>
                        {line.quantity} × {line.name} · {money(line.subtotal)}
                      </span>
                      {enabled && (
                        <button
                          className="icon"
                          aria-label={'Add ' + line.name}
                          onClick={() => add(line.dish_id, line.quantity, line.name ?? 'Dish')}
                        >
                          <Plus />
                        </button>
                      )}
                    </div>
                  ))}
                <div className="price">
                  <b>{money(o.type === 'meal' ? o.meal.total : o.dish.price)}</b>
                  {d && enabled && (
                    <button
                      className="add"
                      aria-label={'Add ' + d.name}
                      onClick={() => add(d.dish_id, 1, d.name)}
                    >
                      Add <Plus size={16} />
                    </button>
                  )}
                  {!d && enabled && (
                    <button className="add" onClick={() => selectMeal(i)}>
                      Add meal
                    </button>
                  )}
                </div>
                {active && otherVenue && (
                  <small className="warning">
                    Different restaurant. Review your bag and clear it only if you want to switch.
                  </small>
                )}
                {enabled && bag && (
                  <small className="projection">
                    Bag {money(bag.total)} + {money(subtotal)} · Estimated {money(projected)}
                    {limits?.max_total &&
                      (projected > limits.max_total
                        ? ' · Over cap'
                        : ' · ' + money(limits.max_total - projected) + ' left')}
                  </small>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {options.some((o) => o.type === 'meal') && (
        <small>
          Add meal chooses all lines together. Use + for just one line. Portions are not verified.
        </small>
      )}
    </>
  );
}
