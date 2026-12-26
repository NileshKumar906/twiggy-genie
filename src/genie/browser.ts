// Browser entry point: imports are erased; no Node or SDK runtime dependency.
import type { z } from 'zod';
import type { reply, progress, turn } from './contracts.ts';
import type { orderAction, orderReply } from './checkout.ts';

export type GenieTurn = z.input<typeof turn>;
export type GenieReply = z.output<typeof reply>;
export type CheckoutAction = z.input<typeof orderAction>;
export type CheckoutReply = z.output<typeof orderReply>;
export type Progress = z.output<typeof progress>;
export type GenieEvent =
  | { type: 'accepted' }
  | { type: 'understanding'; message: string }
  | { type: 'progress'; operation: Progress; message: string }
  | { type: 'final'; result: GenieReply }
  | { type: 'failure'; code: 'INTERRUPTED'; recoverable: true }
  | { type: 'done' };

// One POST, never reconnect. Only return the result after an explicit terminal frame.
export async function streamGenie(input: GenieTurn, key: string, signal: AbortSignal,
  update: (event: GenieEvent) => void): Promise<GenieReply> {
  const response = await fetch('/api/genie/stream', {
    method: 'POST', credentials: 'same-origin', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'Idempotency-Key': key },
    body: JSON.stringify(input),
  });
  if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream'))
    throw new Error('GENIE_HTTP_' + response.status);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '', bytes = 0, count = 0, result: GenieReply | undefined;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('INCOMPLETE_STREAM');
      bytes += chunk.value.byteLength;
      if (bytes > 128 * 1024) throw new Error('INVALID_STREAM');
      buffer += decoder.decode(chunk.value, { stream: true });
      let split: number;
      while ((split = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        if (!frame.startsWith('data: ') || ++count > 32) throw new Error('INVALID_STREAM');
        const event = JSON.parse(frame.slice(6)) as GenieEvent;
        if ((count === 1) !== (event.type === 'accepted') || (result && event.type !== 'done'))
          throw new Error('INVALID_STREAM');
        switch (event.type) {
          case 'accepted': case 'understanding': case 'progress': update(event); break;
          case 'failure': update(event); throw new Error(event.code);
          case 'final': result = event.result; break;
          case 'done':
            if (!result) throw new Error('INCOMPLETE_STREAM');
            update({ type: 'final', result });
            update(event);
            return result;
          default: throw new Error('INVALID_STREAM');
        }
      }
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
