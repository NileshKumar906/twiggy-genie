import { useEffect, useRef, useState } from 'react';
import {
  Clock,
  MapPin,
  Minus,
  Plus,
  ShoppingBag,
  Trash2,
  Check,
  ChevronRight,
  ShieldCheck,
  Bike,
} from 'lucide-react';
import type { CheckoutAction, CheckoutReply } from '../src/genie/browser.ts';
import { api, diets, explain, label, money, notes, type Cart, type Order, type Past } from './api.ts';

export function Limits({ cart }: { cart: Cart }) {
  const e = cart.effective;
  return (
    <>
      <small>
        {[
          diets[e.diet],
          e.max_total && money(e.max_total) + ' total cap',
          e.max_price && money(e.max_price) + ' each',
          e.max_spice != null && 'Spice ≤ ' + e.max_spice,
          e.min_spice != null && 'Spice ≥ ' + e.min_spice,
          e.max_eta_minutes && e.max_eta_minutes + ' min max',
          e.allergens.length > 0 && 'Excluding ' + e.allergens.map(label).join(', '),
        ]
          .filter(Boolean)
          .join(' · ')}
      </small>
      {[...cart.reasons, ...cart.warnings]
        .filter((v) => v !== 'CART_EMPTY')
        .map((v) => (
          <p key={v} className="warning">
            {notes[v] ?? label(v)}
          </p>
        ))}
    </>
  );
}
export function Bag({
  cart,
  busy,
  change,
  review,
  refresh,
  clear,
}: {
  cart: Cart | null;
  busy: boolean;
  change: (id: string, n: number, name: string) => void;
  review: () => void;
  refresh: () => void;
  clear: () => void;
}) {
  return (
    <div className="bag">
      <div className="row">
        <h2>
          <ShoppingBag />
          Your bag
        </h2>
        <button className="link" disabled={busy} onClick={refresh}>
          Refresh
        </button>
      </div>
      {!cart ? (
        <p role="status">Refresh to check your latest bag.</p>
      ) : cart.empty ? (
        <div className="empty">
          <svg
            width="134"
            viewBox="0 0 134 123"
            aria-hidden="true"
            fill="none"
            strokeWidth="2.6"
            stroke="#634231"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <ellipse cx="66" cy="110" rx="48" ry="6" fill="#f5e9d8" stroke="none" />
            <path d="M42 55V34a23 23 0 0146 0v21" />
            <path d="M30 41h72l9 64-13 6H24Z" fill="#ffbe72" />
            <path d="M30 41h61l7 70H24Z" fill="#ffe5bd" />
            <path d="M42 51q18 44 38 0" strokeWidth="4" />
            <path d="M47 83v4m30-4v4m-22 3q6 7 13 0" />
            <path d="m19 18 6 9m-14 3 9 3m89-15-5 8m15 5-11 2" stroke="#de5024" />
          </svg>
          <h3>Your bag is empty</h3>
          <p>Add something you love and it’ll appear here.</p>
          {Object.keys(cart.constraints).length > 0 && (
            <>
              <Limits cart={cart} />
              <button className="link" onClick={clear} disabled={busy}>
                Reset bag limits
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <h3>{cart.restaurant?.name}</h3>
          <small>
            <Clock size={15} /> {cart.eta_minutes} min estimated delivery
          </small>
          {cart.items.map((line) => (
            <div className="bagLine" key={line.dish_id}>
              <div className="row">
                <strong>{line.name}</strong>
                <b>{money(line.subtotal)}</b>
              </div>
              <div className="row">
                <div className="step">
                  <button
                    disabled={busy}
                    aria-label={'Decrease ' + line.name}
                    onClick={() => change(line.dish_id, line.quantity - 1, line.name!)}
                  >
                    <Minus />
                  </button>
                  {line.quantity}
                  <button
                    disabled={busy || line.quantity >= 99}
                    aria-label={'Increase ' + line.name}
                    onClick={() => change(line.dish_id, line.quantity + 1, line.name!)}
                  >
                    <Plus />
                  </button>
                </div>
                <small>{money(line.unit_price)} each</small>
                <button
                  className="icon"
                  aria-label={'Remove ' + line.name}
                  onClick={() => change(line.dish_id, 0, line.name!)}
                  disabled={busy}
                >
                  <Trash2 />
                </button>
              </div>
            </div>
          ))}
          <Limits cart={cart} />
          <div className="row total">
            Total <b>{money(cart.total)}</b>
          </div>
          <button className="primary" disabled={busy || !!cart.reasons.length} onClick={review}>
            Review order <ChevronRight />
          </button>
          <button className="link reset" disabled={busy} onClick={clear}>
            Clear bag and temporary limits
          </button>
        </>
      )}
    </div>
  );
}

const act = (body: CheckoutAction, signal?: AbortSignal) =>
  api<CheckoutReply>('/genie/orders', body, 'POST', signal);
type Preview = Extract<CheckoutReply, { state: 'awaiting_approval' }>['preview'];
function Summary({ preview: p }: { preview: Preview }) {
  return (
    <>
      <h3>{p.restaurant?.name}</h3>
      <p>
        <MapPin size={16} /> {p.destination.address}, {p.destination.city} · {p.eta_minutes} min
      </p>
      {p.items.map((i) => (
        <div key={i.dish_id} className="row reviewLine">
          <span>
            {i.quantity} × {i.name}
            <small>{money(i.unit_price)} each</small>
          </span>
          <b>{money(i.subtotal)}</b>
        </div>
      ))}
      <div className="row total">
        Total <b>{money(p.total)}</b>
      </div>
      <Limits cart={p} />
      <p>Simulated order · No payment or real delivery.</p>
    </>
  );
}
export type PendingReview = { preview: Preview; reference: string };
export function Review({
  pending,
  remember,
  onClose,
  onOrder,
  onLock,
}: {
  pending: PendingReview | undefined;
  remember: (item: PendingReview | undefined) => void;
  onClose: () => void;
  onOrder: (o: Order, recovered: boolean, restaurant: string) => void;
  onLock: (lock: boolean) => void;
}) {
  const [checked, check] = useState(false);
  const [preview, setPreview] = useState<Preview | undefined>(pending?.preview),
    [reply, setReply] = useState<CheckoutReply>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [uncertain, setUncertain] = useState(pending?.reference ?? '');
  const lock = useRef(false),
    [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!pending) void run({ action: 'preview' });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  async function run(action: CheckoutAction) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    onLock(true);
    setError('');
    const ref = 'reference' in action ? action.reference : '';
    try {
      const result = await act(action);
      if ((result.state === 'confirmed' || result.state === 'recovered') && result.order) {
        remember(undefined);
        onOrder(result.order, result.state === 'recovered', preview?.restaurant?.name ?? '');
        return;
      }
      if (result.state === 'declined') {
        onClose();
        return;
      }
      if (result.state === 'awaiting_approval') setPreview(result.preview);
      const unknown =
        ['placing', 'placement_uncertain', 'unavailable'].includes(result.state) &&
        ref &&
        action.action !== 'decline';
      remember(unknown && preview ? { preview, reference: ref } : undefined);
      setUncertain(unknown ? ref : '');
      setReply(result);
      if ('code' in result && !unknown)
        setError(
          notes[result.code] ?? 'This review is no longer valid. Check your bag before starting again.',
        );
    } catch (e) {
      if (ref && preview && action.action !== 'decline') {
        remember({ preview, reference: ref });
        setUncertain(ref);
      } else {
        setError(explain(e));
        setReply(undefined);
      }
    } finally {
      lock.current = false;
      setBusy(false);
      onLock(false);
    }
  }
  const second = reply?.state === 'reconfirmation_required';
  const expires = second ? reply.expires_at : preview?.expires_at;
  const expired = !!expires && Date.parse(expires) <= now;
  const ref = reply && 'reference' in reply ? reply.reference : '';
  return (
    <div className="review">
      {preview && <Summary preview={preview} />}
      {busy && <p role="status">Checking your order…</p>}
      {uncertain ? (
        <>
          <p role="alert">
            Placement not verified. Don’t order again. Check this exact request or review your orders.
          </p>
          <button
            disabled={busy}
            className="primary"
            onClick={() => run({ action: 'status', reference: uncertain })}
          >
            Check order status
          </button>
        </>
      ) : error || expired ? (
        <>
          <p role="alert">{error || 'This preview expired. Review your bag again.'}</p>
          <button className="primary" onClick={onClose}>
            Back to bag
          </button>
        </>
      ) : (
        preview &&
        ref && (
          <>
            {second ? (
              <section className="warning" role="alert">
                <h3>Step 2 of 2 · Confirm once more</h3>Orders over ₹2,000 need a second approval. No order
                has been placed. Confirm {money(reply.total)} to place it.
              </section>
            ) : (
              preview.additional_confirmation && (
                <p className="warning">
                  Step 1 of 2 · Over ₹2,000. Continue to a separate confirmation. This step does not place the
                  order.
                </p>
              )
            )}
            <small>Review valid until {new Date(expires!).toLocaleTimeString()}</small>
            {second && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() => run({ action: 'decline', reference: ref })}
              >
                Decline
              </button>
            )}
            {second && (
              <label className="check">
                <input type="checkbox" checked={checked} onChange={(e) => check(e.target.checked)} />I
                reviewed the {money(reply.total)} total
              </label>
            )}
            <button
              key={ref}
              className="primary"
              disabled={busy || (second && !checked)}
              onClick={() => run({ action: second ? 'reconfirm' : 'approve', reference: ref })}
            >
              <ShieldCheck />
              {second
                ? 'Confirm again · ' + money(reply.total)
                : (preview.additional_confirmation ? 'Approve review & continue · ' : 'Approve · ') +
                  money(preview.total)}
            </button>
            {!second && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() => run({ action: 'decline', reference: ref })}
              >
                Decline
              </button>
            )}
          </>
        )
      )}
    </div>
  );
}

export function History({ select }: { select: (id: string) => void }) {
  const [orders, set] = useState<Past[]>(),
    [error, fail] = useState('');
  useEffect(() => {
    api<{ orders: Past[] }>('/orders')
      .then((x) => set(x.orders))
      .catch((e) => fail(explain(e)));
  }, []);
  return (
    <>
      {error ? (
        <p role="alert">{error}</p>
      ) : !orders ? (
        <p>Loading orders…</p>
      ) : !orders.length ? (
        <p>You haven’t ordered yet.</p>
      ) : (
        orders.map((o) => (
          <button className="past" key={o.orderId} onClick={() => select(o.orderId)}>
            <span>
              <b>{o.items.map((i) => i.quantity + ' × ' + i.name).join(', ')}</b>
              <small>
                {new Date(o.createdAt).toLocaleString()} · {label(o.status)}
              </small>
            </span>
            {money(o.total)} <ChevronRight />
          </button>
        ))
      )}
    </>
  );
}
const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
export function Track({
  id,
  initial,
  caption,
  onLock,
}: {
  id: string;
  initial: Order | undefined;
  caption: string;
  onLock: (lock: boolean) => void;
}) {
  const [order, set] = useState(initial),
    [confirm, ask] = useState(false),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  const lock = useRef(false),
    current = useRef<AbortController | null>(null);
  const terminal = order?.status === 'CANCELLED' || order?.status === 'DELIVERED';
  async function update(cancel = false) {
    if (lock.current || (!cancel && current.current)) return;
    current.current?.abort();
    const abort = new AbortController();
    current.current = abort;
    if (cancel) {
      lock.current = true;
      wait(true);
      onLock(true);
      ask(false);
    }
    try {
      const r = await act(
        { action: cancel ? 'cancel' : 'track', order_id: id },
        AbortSignal.any([abort.signal, AbortSignal.timeout(26000)]),
      );
      if (abort.signal.aborted) return;
      if ('order' in r && r.order) set(r.order);
      fail(
        r.state === 'cancel_rejected'
          ? 'Cancellation was rejected. Check the current order status.'
          : r.state === 'cancellation_uncertain'
            ? 'Cancellation not verified. Refresh status before doing anything else.'
            : !('order' in r && r.order)
              ? 'Status unavailable. Refresh to check again.'
              : '',
      );
    } catch {
      if (!abort.signal.aborted) fail('Status not verified. Refresh this order to check.');
    } finally {
      if (current.current === abort) current.current = null;
      if (cancel) {
        lock.current = false;
        wait(false);
        onLock(false);
      }
    }
  }
  useEffect(() => {
    if (!initial) void update();
    return () => current.current?.abort();
  }, []);
  useEffect(() => {
    if (terminal || busy || confirm || error) return;
    let ticks = 0;
    const timer = setInterval(() => {
      if (++ticks >= 40) clearInterval(timer);
      if (!document.hidden) void update();
    }, 6000);
    return () => clearInterval(timer);
  }, [terminal, busy, confirm, error]);
  return (
    <div className="tracking">
      {order && (
        <>
          <div className="receipt" role="status">
            <Bike />
            <h3>{label(order.status)}</h3>
            <p>{order.status === 'CANCELLED' ? 'Cancellation confirmed' : caption}</p>
            <small>
              Order #{id.slice(0, 8)} · {order.remaining_minutes} min remaining · Simulated delivery
            </small>
          </div>
          {order.status !== 'CANCELLED' && (
            <ol>
              {stages.map((s, i) => (
                <li key={s} className={i <= stages.indexOf(order.status) ? 'reached' : ''}>
                  <span>{i <= stages.indexOf(order.status) && <Check />}</span>
                  {label(s)}
                </li>
              ))}
            </ol>
          )}
          {order.status !== 'CANCELLED' && (
            <p>
              {order.can_cancel
                ? 'You can cancel until the kitchen starts preparing your order.'
                : 'Cancellation is unavailable because the kitchen has already started preparing your order.'}
            </p>
          )}
          {order.items.map((i) => (
            <div className="row reviewLine" key={i.dish_id}>
              <span>
                {i.quantity} × {i.name}
              </span>
              <b>{money(i.subtotal)}</b>
            </div>
          ))}
          <div className="row total">
            Total <b>{money(order.total)}</b>
          </div>
        </>
      )}
      {!order && !error && <p role="status">Checking order…</p>}
      {error && <p role="alert">{error}</p>}
      {(!terminal || error) && (
        <button className="secondary" disabled={busy} onClick={() => update()}>
          Refresh status
        </button>
      )}
      {order?.can_cancel &&
        !error &&
        (confirm ? (
          <>
            <p>
              Cancel order #{id.slice(0, 8)} for {money(order.total)}?
            </p>
            <button className="primary" disabled={busy} onClick={() => update(true)}>
              Yes, cancel order
            </button>
            <button className="secondary" onClick={() => ask(false)}>
              Keep order
            </button>
          </>
        ) : (
          <button className="link reset" disabled={busy} onClick={() => ask(true)}>
            Cancel order
          </button>
        ))}
    </div>
  );
}
