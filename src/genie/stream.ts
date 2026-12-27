import { once } from 'node:events';
import type { Response } from 'express';
import type { GenieEvent, Progress } from './browser.ts';

const labels: Record<Progress['action'], [string, string]> = {
  inspect_cart: ['Checking your cart and preferences', 'Cart and preferences checked'],
  search: ['Searching eligible restaurants and dishes', 'Search complete'],
  check_menu: ['Checking available dishes', 'Menu checked'],
  apply_limits: ['Applying cart limits', 'Cart limits saved'],
  add: ['Adding the selected item', 'Add response received'],
  set: ['Updating the quantity', 'Quantity response received'],
  remove: ['Removing the selected item', 'Removal response received'],
  swap: ['Replacing the selected item', 'Replacement response received'],
  clear: ['Emptying your bag', 'Clear response received'],
};
export function describeProgress(operation: Progress): GenieEvent {
  const [start, end] = labels[operation.action];
  const message = operation.status === 'failed' ? 'Could not verify this step'
    : operation.status === 'started' ? start : end;
  return { type: 'progress', operation, message };
}

export function openStream(res: Response, signal: AbortSignal) {
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
  res.flushHeaders();
  let frames = 0, bytes = 0;
  function send(event: GenieEvent) {
    signal.throwIfAborted();
    const frame = 'data: ' + JSON.stringify(event) + '\n\n';
    bytes += Buffer.byteLength(frame);
    if (++frames > 32 || bytes > 128 * 1024 || res.destroyed) throw new Error('STREAM_LIMIT');
    return res.write(frame);
  }
  function progress(event: GenieEvent) {
    // Never queue unbounded updates or keep executing tools for a blocked reader.
    if (!send(event)) { res.destroy(); throw new Error('STREAM_BLOCKED'); }
  }
  progress({ type: 'accepted' });
  let ending = false;
  return { progress, get ending() { return ending; }, async finish(event: Extract<GenieEvent, { type: 'final' | 'failure' }>) {
    ending = true;
    if (!send(event)) await once(res, 'drain', { signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) });
    send({ type: 'done' });
    res.end();
  } };
}
