import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, expect } from 'vitest';
import { useServer } from './fixture.ts';
import type { Provider } from '../src/genie/provider.ts';
import type { Metrics } from '../src/genie/contracts.ts';

export const address = { city: 'Bengaluru', address: '12 Test Road', lat: 12.9716, lng: 77.5946,
  allergens: [], diet: 'veg', defaultBudget: 500 };
export const dosa = { restaurantId: 'R001', dishId: 'D0001', quantity: 1 };
export const request = (confirmation_id: string) => ({ confirmation_id });

export function shop(provider?: Provider, record?: (metrics: Metrics) => void) {
  const f = useServer(true, provider, record);
  function buyer() {
    const user = {
      id: '', cookie: '',
      async call(path: string, method = 'GET', body?: unknown, status = 200) {
        const res = await f.api(path, method, body, user.cookie);
        const result = await res.json();
        expect(res.status, path + ': ' + (result.code ?? result.error ?? 'unexpected response')).toBe(status);
        return result;
      },
      profile: (patch: object = {}) => user.call('/profile', 'PUT', { ...address, ...patch }),
      add: (patch: object = {}, status = 200) => user.call('/cart/items', 'POST', { ...dosa, ...patch }, status),
      preview: (status = 200) => user.call('/orders/preview', 'POST', {}, status),
      place: (id: string, status = 201) => user.call('/orders', 'POST', request(id), status),
      clear: () => user.call('/cart', 'DELETE'),
    };
    beforeAll(async () => {
      const res = await f.api('/auth/signup', 'POST', { email: randomUUID() + '@example.com', password: randomUUID() });
      expect(res.status).toBe(201);
      user.cookie = res.headers.get('set-cookie')!.split(';')[0]!;
      user.id = (await res.json()).id;
      await user.profile();
    });
    return user;
  }
  const a = buyer(), b = buyer();
  beforeEach(async () => {
    await a.clear();
    await b.clear();
    await a.profile();
    await b.profile();
  });
  return { f, a, b };
}
