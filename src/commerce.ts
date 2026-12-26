import type { Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';
import type { Identity } from './auth/tokens.ts';
import type { Db } from './db/client.ts';
import { mutateCart, viewCart } from './domain/cart.ts';
import { placeOrder, previewOrder } from './domain/checkout.ts';
import { readOrders } from './domain/orders.ts';
import { menu, search } from './domain/search.ts';

type Web = (handler: (identity: Identity, req: Request, res: Response) => Promise<void>) => RequestHandler;
const empty = z.strictObject({});

export function commerceRoutes(api: Router, db: Db, web: Web, json: RequestHandler, secondsPerMinute: number) {
  api.post('/search', json, web(async ({ userId }, req, res) => {
    res.json(await search(db, userId, req.body));
  }));
  api.get('/restaurants/:id/menu', web(async ({ userId }, req, res) => {
    res.json(await menu(db, userId, z.string().parse(req.params.id)));
  }));
  api.get('/cart', web(async ({ userId }, _req, res) => { res.json(await viewCart(db, userId)); }));
  const edit = (action: Parameters<typeof mutateCart>[2]) => web(async ({ userId }, req, res) => {
    if (action === 'clear' || action === 'remove') empty.parse(req.body ?? {});
    const body = action === 'remove' ? { dishId: req.params.id } : req.body ?? {};
    if (['add', 'set', 'replace', 'swap'].includes(action)) z.string().parse(body.restaurantId);
    const revision = req.get('X-Cart-Revision');
    res.json(await mutateCart(db, userId, action, body, revision === undefined ? undefined :
      { expected_revision: z.string().regex(/^[a-f0-9]{64}$/).parse(revision) }));
  });
  api.post('/cart/items', json, edit('add'));
  api.put('/cart/items', json, edit('set'));
  api.delete('/cart/items/:id', json, edit('remove'));
  api.post('/cart/swap', json, edit('swap'));
  api.put('/cart', json, edit('replace'));
  api.delete('/cart', json, edit('clear'));
  api.post('/cart/constraints', json, edit('restrict'));
  api.patch('/cart/constraints', json, edit('revise'));
  api.post('/orders/preview', json, web(async ({ userId }, req, res) => {
    empty.parse(req.body ?? {});
    res.json(await previewOrder(db, userId));
  }));
  api.post('/orders', json, web(async ({ userId }, req, res) => {
    const result = await placeOrder(db, userId, req.body, secondsPerMinute);
    res.status('challenge' in result ? 409 : 201).json(result);
  }));
  api.get('/orders', web(async ({ userId }, _req, res) => { res.json(await readOrders(db, userId, { kind: 'history' })); }));
  api.get('/orders/latest', web(async ({ userId }, _req, res) => {
    res.json(await readOrders(db, userId, { kind: 'latest' }));
  }));
  api.get('/orders/:id', web(async ({ userId }, req, res) => {
    res.json(await readOrders(db, userId, { kind: 'track', id: z.string().parse(req.params.id) }));
  }));
  api.post('/orders/:id/cancel', json, web(async ({ userId }, req, res) => {
    empty.parse(req.body ?? {});
    res.json(await readOrders(db, userId, { kind: 'cancel', id: z.string().parse(req.params.id) }));
  }));
}
