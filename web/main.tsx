import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowUp,
  ChevronDown,
  CircleStop,
  ListFilter,
  LogOut,
  MapPin,
  Plus,
  ReceiptText,
  ShoppingBag,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { streamGenie, type GenieReply, type GenieTurn } from '../src/genie/browser.ts';
import {
  api,
  explain,
  label,
  money,
  notes,
  type Browse,
  type Cart,
  type Menu,
  type Order,
  type Profile,
} from './api.ts';
import { Mark, Bowl } from './art.tsx';
import { Auth, Preferences } from './account.tsx';
import { Welcome, Cards, Filters } from './discover.tsx';
import { Bag, History, Review, Track, type PendingReview } from './order.tsx';

type Panel = 'profile' | 'bag' | 'browse' | 'review' | 'orders' | 'track' | 'menu' | 'clear';
const titles = {
  profile: 'Your preferences',
  bag: 'Shopping bag',
  browse: 'Browse food',
  review: 'Review your order',
  orders: 'Your orders',
  track: 'Order details',
  menu: 'Restaurant menu',
  clear: 'Clear your bag?',
};
function Dialog({
  title,
  children,
  close,
  locked,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  locked: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialogTitle"
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) close();
      }}
    >
      <div className="row dialogHead">
        <h2 id="dialogTitle">{title}</h2>
        <button className="icon" disabled={locked} onClick={close} aria-label="Close">
          <X />
        </button>
      </div>
      {children}
    </dialog>
  );
}
function Restaurant({ id, choose }: { id: string; choose: (dish: string) => void }) {
  const [menu, set] = useState<Menu>(),
    [error, fail] = useState('');
  useEffect(() => {
    api<Menu>('/restaurants/' + id + '/menu')
      .then(set)
      .catch((e) => fail(explain(e)));
  }, [id]);
  return error ? (
    <p role="alert">{error}</p>
  ) : !menu ? (
    <p>Loading menu…</p>
  ) : (
    <>
      <h3>{menu.restaurant.name}</h3>
      <p>Choose a dish to check the current match. Saved and bag limits still apply.</p>
      {menu.dishes.map((d) => (
        <button className="past" key={d.id} disabled={!d.eligible} onClick={() => choose(d.name)}>
          <span>
            {d.name}
            {!d.eligible && <small>{d.reasons.map((s) => notes[s] ?? label(s)).join(', ')}</small>}
          </span>
          <b>{money(d.price)}</b>
        </button>
      ))}
    </>
  );
}
type Entry = { selectedLine: boolean; text: string; reply: GenieReply };
const assistance = {
  model: 'Genie · AI interpretation',
  deterministic: 'Shopping controls · No AI',
  catalogue: 'Catalogue · No AI',
  quota_exhausted: 'AI limit reached',
  unavailable: 'AI unavailable',
};
const unavailable = (r: GenieReply) => ['quota_exhausted', 'unavailable'].includes(r.assistance);
// Only exact read-only patterns. Do not drop trailing exclusions or infer consent.
function quickFilters(text: string): Browse | undefined {
  const value = text
    .trim()
    .toLowerCase()
    .replace(/[.!?]$/, '');
  const dish = /^(?:find |show me |show )?(dosa|idli|pizza|biryani|upma|paneer|lemon rice)$/.exec(value);
  if (dish) return { dish_name: dish[1]! };
  if (value === 'mild south indian food') return { cuisine: 'South Indian', max_spice: 2 };
  if (value === 'something vegetarian') return { diet: 'veg' };
  if (value === 'dinner for two') return { meal: [{}, {}], sort: 'rating' };
  const cap = /^a meal under ₹([1-9]\d{0,5})$/.exec(value);
  if (cap) return { max_total: Number(cap[1]) };
  return undefined;
}

function Workspace({
  profile,
  save,
  logout,
  email,
}: {
  profile: Profile;
  save: (p: Profile) => void;
  logout: () => void;
  email: string;
}) {
  const [unverified, remember] = useState<PendingReview>();
  const [panel, setPanel] = useState<Panel | null>(null),
    [locked, lock] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null),
    [feed, setFeed] = useState<Entry[]>([]),
    [draft, type] = useState('');
  const [pending, setPending] = useState(''),
    [progress, show] = useState(''),
    [warning, warn] = useState(''),
    [busy, wait] = useState(false);
  const [restaurant, venue] = useState(''),
    [tracking, track] = useState<{ id: string; initial?: Order; caption: string }>();
  const continuation = useRef<string | undefined>(undefined),
    request = useRef<AbortController | null>(null),
    input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null),
    dialogLock = useRef(false),
    openPanel = useRef<Panel | null>(null);
  const count = cart?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  const last = feed.at(-1)?.reply;
  function changePanel(p: Panel | null) {
    if (p && !openPanel.current) history.pushState({ sheet: true }, '', location.href);
    if (!p && openPanel.current && history.state?.sheet) history.back();
    openPanel.current = p;
    setPanel(p);
  }
  function setLocked(v: boolean) {
    dialogLock.current = v;
    lock(v);
  }
  useEffect(() => {
    const back = () => {
      if (dialogLock.current) {
        history.pushState({ sheet: true }, '', location.href);
        return;
      }
      openPanel.current = null;
      setPanel(null);
    };
    window.addEventListener('popstate', back);
    void sync();
    return () => {
      request.current?.abort();
      window.removeEventListener('popstate', back);
    };
  }, []);
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    if (!pending && last?.answer.options) el.lastElementChild?.scrollIntoView({ block: 'start' });
    else el.scrollTop = el.scrollHeight;
  }, [feed, pending, progress]);
  async function invoke(turn: GenieTurn, signal: AbortSignal) {
    return streamGenie(turn, crypto.randomUUID(), signal, (event) => {
      if (event.type === 'progress' || event.type === 'understanding') show(event.message);
    });
  }
  function accept(reply: GenieReply) {
    continuation.current = reply.continuation;
    setCart(reply.cart);
  }
  async function sync(keepLimits = false) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    wait(true);
    const prior = keepLimits ? continuation.current : undefined;
    continuation.current = undefined;
    try {
      accept(await invoke({ message: 'show cart', continuation: prior }, controller.signal));
    } catch (e) {
      if (e instanceof Error && e.message === 'GENIE_HTTP_401') window.dispatchEvent(new Event('expired'));
      setCart(null);
      warn('Bag not verified. Refresh your bag before editing. Recheck any chat filters.');
    } finally {
      request.current = null;
      wait(false);
      show('');
    }
  }
  async function run(turn: GenieTurn, text: string) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    wait(true);
    warn('');
    setPending(text);
    show('');
    try {
      const reply = await invoke(turn, controller.signal);
      accept(reply);
      setFeed((prev) => [
        ...prev.slice(-29),
        { text, reply, selectedLine: 'edit' in turn && turn.edit.action === 'add' },
      ]);
      if (reply.answer.question === 'cart' || (reply.answer.kind === 'error' && openPanel.current === 'bag'))
        warn(reply.answer.message);
    } catch (e) {
      if (e instanceof Error && e.message === 'GENIE_HTTP_401') {
        window.dispatchEvent(new Event('expired'));
        return;
      }
      if (e instanceof Error && e.message === 'GENIE_HTTP_429') {
        warn(explain(e));
        return;
      }
      continuation.current = undefined;
      warn(
        (controller.signal.aborted ? 'Stopped.' : explain(e)) +
          ' Checking your bag. No action will be repeated.',
      );
      setCart(null);
      const read = new AbortController();
      request.current = read;
      try {
        accept(await invoke({ message: 'show cart' }, read.signal));
        warn('Request interrupted. Bag refreshed — check your bag and reapply chat filters.');
      } catch (error) {
        if (error instanceof Error && error.message === 'GENIE_HTTP_401')
          window.dispatchEvent(new Event('expired'));
        warn('Request interrupted. Refresh your bag before continuing.');
      }
    } finally {
      request.current = null;
      wait(false);
      setPending('');
      show('');
    }
  }
  function ask(text: string) {
    if (!text.trim() || request.current) return;
    type('');
    void run({ message: text.trim(), continuation: continuation.current }, text.trim());
  }
  function search(browse: Browse, caption: string) {
    changePanel(null);
    void run({ browse, continuation: continuation.current }, caption);
  }
  function edit(dish_id: string, quantity: number, name: string, add = false) {
    const key = continuation.current;
    if (!key) {
      warn('Refresh the bag first.');
      return;
    }
    const action =
      quantity === 0
        ? { action: 'remove' as const, dish_id }
        : { action: add ? ('add' as const) : ('set' as const), dish_id, quantity };
    void run(
      { edit: action, continuation: key },
      (quantity === 0 ? 'Remove ' : add ? 'Add ' + quantity + ' × ' : 'Set quantity to ' + quantity + ' · ') +
        name,
    );
  }
  function reset() {
    if (request.current) return;
    setFeed([]);
    type('');
    warn('');
    void sync();
    input.current?.focus();
  }
  function dismiss() {
    if (!locked) changePanel(null);
  }
  async function clear() {
    setLocked(true);
    try {
      if (!cart?.cart_revision) throw new Error('CART_CHANGED');
      await api('/cart', {}, 'DELETE', undefined, cart.cart_revision);
      setFeed([]);
      warn('');
      changePanel('bag');
    } catch (e) {
      warn(explain(e));
    } finally {
      setLocked(false);
      void sync();
    }
  }
  const bag = (
    <Bag
      cart={cart}
      busy={busy}
      refresh={() => {
        warn('');
        void sync(true);
      }}
      change={edit}
      clear={() => changePanel('clear')}
      review={() => changePanel('review')}
    />
  );
  const activeCard = feed.findLastIndex((e) => !!e.reply.answer.options);
  return (
    <div className="app">
      <header>
        <div className="nav">
          <Mark />
          <button className="location" onClick={() => changePanel('profile')} disabled={busy}>
            <MapPin />
            <span>
              <small>Deliver to</small>
              <b>{profile.city}</b>
            </span>
            <ChevronDown />
          </button>
          <nav>
            <button onClick={() => changePanel('orders')} disabled={busy}>
              <ReceiptText />
              Orders
            </button>
            <button
              className="mobileCart"
              onClick={() => changePanel('bag')}
              aria-label={'Bag, ' + count + ' items'}
            >
              <ShoppingBag />
              {count}
            </button>
            <button
              className="avatar"
              disabled={busy}
              aria-label="Profile and sign out"
              onClick={() => changePanel('profile')}
            >
              {email.slice(0, 1).toUpperCase()}
            </button>
          </nav>
        </div>
      </header>
      <main className="layout">
        <section className="workspace" aria-label="Food discovery">
          <div className="toolbar row">
            <button onClick={() => changePanel('browse')} disabled={busy}>
              <ListFilter />
              Browse food
            </button>
            <button onClick={reset} disabled={busy}>
              <Plus />
              New chat
            </button>
          </div>
          <div className="log" ref={log} role="log" aria-label="Shopping conversation">
            {!feed.length && !pending ? (
              <Welcome ask={ask} browse={() => changePanel('browse')} />
            ) : (
              feed.map(({ reply: r, text }, i) => {
                const answer = r.answer;
                const retainedMeal =
                  !!answer.options &&
                  feed.slice(i + 1).every((e) => e.reply.answer.kind === 'cart' && e.selectedLine);
                const active =
                  !busy &&
                  !!continuation.current &&
                  last?.continuation === continuation.current &&
                  i === activeCard &&
                  (i === feed.length - 1 || !!retainedMeal);
                return (
                  <div key={r.continuation} className="turn">
                    <div className="user">{text}</div>
                    <div className="by">
                      <Bowl />
                      {assistance[r.assistance]}
                    </div>
                    <p>{answer.message}</p>
                    {i === feed.length - 1 && answer.question === 'cart' && (
                      <button className="secondary" disabled={busy} onClick={() => changePanel('bag')}>
                        Review current bag
                      </button>
                    )}
                    {i === feed.length - 1 && unavailable(r) && quickFilters(text) && (
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() => search(quickFilters(text)!, 'Catalogue · ' + text)}
                      >
                        Check catalogue without AI
                      </button>
                    )}
                    {answer.closed?.length ? (
                      <small>Closed: {answer.closed.map((x) => x.name).join(', ')}</small>
                    ) : null}
                    {answer.options && (
                      <Cards
                        options={answer.options}
                        bag={cart}
                        selectMeal={(index) => {
                          if (continuation.current)
                            void run(
                              { edit: { action: 'meal', index }, continuation: continuation.current },
                              'Add meal ' + (index + 1),
                            );
                        }}
                        active={active}
                        limits={answer.constraints}
                        add={(id, n, name) => edit(id, n, name, true)}
                        menu={(id) => {
                          venue(id);
                          changePanel('menu');
                        }}
                      />
                    )}
                    {i === feed.length - 1 &&
                      (unavailable(r) || ['no_match', 'clarification', 'error'].includes(answer.kind)) && (
                        <button className="secondary" disabled={busy} onClick={() => changePanel('browse')}>
                          <SlidersHorizontal /> Browse without AI
                        </button>
                      )}
                  </div>
                );
              })
            )}
            {pending && <div className="user">{pending}</div>}
          </div>
          <div className="compose">
            {unverified && (
              <button className="secondary" onClick={() => changePanel('review')}>
                Placement unverified · Check order status
              </button>
            )}
            {warning && (
              <div className="notice" role="alert">
                {warning}
                <button aria-label="Dismiss notice" onClick={() => warn('')}>
                  <X />
                </button>
              </div>
            )}
            <div role="status" className="status">
              {busy && progress && (
                <>
                  <span className="spin" />
                  {progress}
                </>
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                ask(draft);
              }}
            >
              <button
                type="button"
                className="icon"
                aria-label="Open food filters"
                disabled={busy}
                onClick={() => changePanel('browse')}
              >
                <SlidersHorizontal />
              </button>
              <textarea
                aria-label="Ask Genie"
                placeholder="Ask for a dish or meal…"
                ref={input}
                rows={1}
                maxLength={1000}
                value={draft}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    ask(draft);
                  }
                }}
              />
              {busy ? (
                <button
                  type="button"
                  className="send"
                  aria-label="Stop request"
                  onClick={() => request.current?.abort()}
                >
                  <CircleStop />
                </button>
              ) : (
                <button type="submit" className="send" aria-label="Send request" disabled={!draft.trim()}>
                  <ArrowUp />
                </button>
              )}
            </form>
            <small>Catalogue labels only. Check ingredients and cross-contact with the restaurant.</small>
            {!!count && (
              <button className="mobileSummary primary" onClick={() => changePanel('bag')}>
                <ShoppingBag />
                {count} in bag · {money(cart!.total)} <span>View bag →</span>
              </button>
            )}
          </div>
        </section>
        <aside>{bag}</aside>
      </main>
      {panel && (
        <Dialog key={panel} title={titles[panel]} close={dismiss} locked={locked}>
          {panel === 'profile' && (
            <>
              <div className="row">
                <small>{email}</small>
                <button className="link" onClick={logout}>
                  <LogOut /> Sign out
                </button>
              </div>
              <Preferences
                profile={profile}
                save={(p) => {
                  changePanel(null);
                  save(p);
                }}
              />
            </>
          )}
          {panel === 'browse' && <Filters search={search} seed={draft.slice(0, 120)} />}
          {panel === 'bag' && (
            <>
              {warning && <p role="alert">{warning}</p>}
              {bag}
            </>
          )}
          {panel === 'clear' && (
            <>
              <p>Remove all items and temporary limits? Saved preferences won’t change.</p>
              <button className="primary" disabled={locked} onClick={clear}>
                Clear bag
              </button>
              <button className="secondary" onClick={dismiss} disabled={locked}>
                Keep bag
              </button>
            </>
          )}
          {panel === 'menu' && (
            <Restaurant
              id={restaurant}
              choose={(name) =>
                search({ restaurant_id: restaurant, dish_name: name, exact_dish: true }, name)
              }
            />
          )}
          {panel === 'review' && (
            <Review
              pending={unverified}
              remember={remember}
              onLock={setLocked}
              onClose={() => {
                changePanel('bag');
                void sync();
              }}
              onOrder={(o, recovered, name) => {
                track({
                  id: o.order_id,
                  initial: o,
                  caption: (recovered ? 'Order recovered' : 'Order confirmed') + ' · ' + name,
                });
                setFeed([]);
                setCart(null);
                changePanel('track');
                void sync();
              }}
            />
          )}
          {panel === 'orders' && (
            <History
              select={(id) => {
                track({ id, caption: 'Order tracking' });
                changePanel('track');
              }}
            />
          )}
          {panel === 'track' && tracking && (
            <Track
              id={tracking.id}
              initial={tracking.initial}
              caption={tracking.caption}
              onLock={setLocked}
            />
          )}
        </Dialog>
      )}
    </div>
  );
}

function App() {
  const [email, user] = useState(''),
    [loading, load] = useState(true),
    [profile, set] = useState<Profile | null>(null),
    [error, fail] = useState('');
  const [version, bump] = useState(0);
  function save(p: Profile) {
    set(p);
    bump((v) => v + 1);
  }
  function reset(message: string) {
    user('');
    set(null);
    fail(message);
    load(false);
    history.replaceState(null, '', location.pathname);
  }
  async function restore(email?: string) {
    load(true);
    try {
      const who = email ?? (await api<{ email: string }>('/auth/me')).email;
      const p = await api<Profile>('/profile').catch((e) => {
        if (e.message === 'PROFILE_NOT_SET') return null;
        throw e;
      });
      user(who);
      set(p);
      fail('');
    } catch (e) {
      reset(e instanceof Error && e.message === 'UNAUTHORIZED' ? '' : explain(e));
    } finally {
      load(false);
    }
  }
  useEffect(() => {
    const expire = () => reset('Your session ended. Please sign in.');
    window.addEventListener('expired', expire);
    void restore();
    return () => window.removeEventListener('expired', expire);
  }, []);
  async function logout() {
    try {
      await api('/auth/logout', {});
      reset('');
    } catch {
      fail('Sign out was not verified. Please try again.');
    }
  }
  if (loading)
    return (
      <main className="center" role="status">
        <Mark />
        Checking session…
      </main>
    );
  if (!email) return <Auth onLogin={restore} expired={error} />;
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {profile ? (
        <Workspace key={version} profile={profile} save={save} email={email} logout={logout} />
      ) : (
        <main className="center">
          <section className="onboard">
            <div className="row">
              <Mark />
              <button className="link" onClick={logout}>
                Sign out
              </button>
            </div>
            <h1>Set your table</h1>
            <Preferences profile={null} save={save} />
          </section>
        </main>
      )}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
