import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { AxeBuilder } from '@axe-core/playwright';
import { createApp } from '../src/app.ts';
import { seed } from '../src/db/maintenance.ts';
import { ProviderFailure, type Provider } from '../src/genie/provider.ts';
import { testUrl } from '../tests/test-url.ts';

const demo = process.argv[2] === '--demo';
let decision: Record<string, unknown> = {};
let mode = 'search_restaurants';
let gate: Promise<void> | undefined;
const fixture: Provider = {
  model: 'offline-browser-fixture',
  localRanking: true,
  async complete() {
    if (gate) await gate;
    if (mode === 'outage') throw new ProviderFailure('MODEL_UNAVAILABLE');
    if (mode === 'quota') throw new ProviderFailure('MODEL_RATE_LIMIT');
    return {
      finish: 'tool',
      usage: { input: 1, output: 1, cached: 0 },
      call: { id: 'test', name: mode, args: decision },
    };
  },
};
const start = () =>
  createApp(
    { NODE_ENV: 'test', DATABASE_URL: testUrl(), SIM_SECONDS_PER_MINUTE: '10' },
    demo ? undefined : fixture,
    () => {},
  );
let service = start();
let server = service.app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw Error('Listener unavailable');
let origin = 'http://127.0.0.1:' + address.port;
const dir = '.local/phase5';
const pwd = randomUUID();
const email = 'browser-' + randomUUID() + '@example.com';
const dosa = { restaurant_id: 'R001', dish_name: 'Mysore Masala Dosa', exact_dish: true };
const orderCount = async () =>
  Number((await service.db.$client.query('select count(*) n from orders')).rows[0].n);
const capture = async (p: Page, name: string) => {
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: dir + '/' + name + '.png', animations: 'disabled' });
  assert(
    await p.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('dialog[open], .workspace, .log')].every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
    ),
    name + ' overflow',
  );
};
async function accessibility(p: Page, name: string) {
  const { violations } = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  console.log(
    'axe',
    name,
    JSON.stringify(violations.map((v) => [v.id, v.nodes.map((n) => n.target).slice(0, 5)])),
  );
  return violations.length;
}
async function check(p: Page) {
  p.setDefaultTimeout(6500);
  const button = (name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
  const dialog = p.getByRole('dialog');
  const field = (name: string) => p.getByLabel(name, { exact: true });
  const click = async (name: string | RegExp) => button(name).click();
  const send = async (text: string) => {
    await field('Ask Genie').fill(text);
    await field('Ask Genie').press('Enter');
    await p.locator('.turn .user').filter({ hasText: text }).last().waitFor();
  };
  const done = () => button('New chat').isEnabled();
  const wait = async () =>
    p.waitForFunction(() => !(document.querySelector('.toolbar button') as HTMLButtonElement)?.disabled);
  const review = async () => {
    await click('Review order');
    await button(/^Approve/).waitFor();
  };
  const browse = async (term: string) => {
    await click('Browse food');
    await field('Dish name').fill(term);
    await click('Find food');
    await wait();
  };
  const cartTotal = async (total: string) =>
    p.locator('aside .total b').getByText(total, { exact: true }).waitFor();
  const viewport = async (width: number, height: number) => p.setViewportSize({ width, height });
  const failures: string[] = [];
  p.on('pageerror', () => failures.push('page error'));
  p.on('request', (r) => {
    if (!r.url().startsWith(origin + '/')) failures.push('unexpected external resource');
  });
  await p.goto(origin);
  await field('Email address').waitFor();
  console.log('local sign-in form visible ms', await p.evaluate(() => Math.round(performance.now())));
  for (const path of ['/healthz', '/readyz']) assert((await p.request.get(origin + path)).ok());
  for (const path of ['/api/missing', '/assets/missing', '/missing'])
    assert.equal((await p.request.get(origin + path)).status(), 404);
  assert.equal((await p.request.get(origin + '/api/profile')).status(), 401);
  await capture(p, 'login');
  let issues = await accessibility(p, 'login');
  await click('Create account');
  await field('Email address').fill(email);
  await field('Password').fill(pwd);
  await click('Create account');
  await field('Delivery address').fill('12 Sample Lane');
  await p.locator('select[name=diet]').selectOption('veg');
  await field('Budget alert (₹)').fill('500');
  await click('Start exploring');
  await field('Ask Genie').waitFor();
  await wait();
  await p.reload();
  await field('Ask Genie').waitFor();
  await wait();
  assert(await done());
  issues += await accessibility(p, 'home');
  for (const [width, height] of [
    [1440, 960],
    [768, 1024],
    [390, 844],
    [360, 800],
  ] as const) {
    await viewport(width, height);
    await capture(p, 'home-' + width);
  }
  await click('Browse food');
  assert(await dialog.evaluate((el) => el.contains(document.activeElement)));
  await capture(p, 'browse-mobile');
  await viewport(1440, 960);
  await capture(p, 'browse-desktop');
  await p.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await viewport(1440, 960);
  await click('Profile and sign out');
  await click('Sign out');
  await field('Email address').fill(email);
  await field('Password').fill(randomUUID());
  await click('Sign in');
  await p.getByText('Check your email and password.').waitFor();
  await field('Password').fill(pwd);
  await click('Sign in');
  await field('Ask Genie').waitFor();
  await wait();
  console.log('PASS auth, onboarding, reload, keyboard and logout');
  decision = { restaurant_id: 'R109', dish_name: 'Pani Puri', max_total: 350 };
  await send('Recommend a good vegetarian dinner under ₹350.');
  await p.getByText('Within ₹350').waitFor();
  await send('Actually, make it under ₹420 and keep it mild.');
  await p.getByText('Within ₹420').waitFor();
  const latest = p.locator('.turn').last();
  await latest.locator('.projection').first().getByText(/₹328 left/).waitFor();
  await latest.locator('.reasons').scrollIntoViewIfNeeded();
  await capture(p, 'amended-desktop');
  await viewport(360, 800);
  await latest.locator('.reasons').scrollIntoViewIfNeeded();
  await capture(p, 'amended-mobile');
  await latest.locator('.reasons').getByText('Mild · Spice ≤ 2/5').waitFor();
  for (const selector of ['.avatar', '.mobileCart', '.send', '.toolbar button', '.restaurant']) {
    const box = await p.locator(selector).first().boundingBox();
    assert(box && box.width >= 44 && box.height >= 44, selector + ' touch target');
  }
  await viewport(1440, 960);
  await click('New chat');
  await wait();
  decision = { diet: 'veg', max_total: 250 };
  let release!: () => void;
  gate = new Promise((resolve) => {
    release = resolve;
  });
  await field('Ask Genie').fill('Vegetarian under ₹250');
  const submitted = performance.now();
  await field('Ask Genie').press('Enter');
  await p.getByText('Interpreting your request').waitFor();
  console.log('submit to visible interpretation event ms', Math.round(performance.now() - submitted));
  assert(!(await done()));
  await field('Ask Genie').fill('Duplicate');
  await field('Ask Genie').press('Enter');
  assert.equal(await field('Ask Genie').inputValue(), 'Duplicate');
  await field('Ask Genie').fill('');
  release();
  gate = undefined;
  await wait();
  await p.getByText('Within ₹250').waitFor();
  assert.equal(await p.locator('.food').count(), 3);
  await capture(p, 'results');
  issues += await accessibility(p, 'results');
  await viewport(390, 844);
  await capture(p, 'results-mobile');
  issues += await accessibility(p, 'mobile cards');
  await viewport(1440, 960);
  await click('New chat');
  await wait();
  decision = { cuisine: 'South Indian', allergens: ['peanut', 'soy'] };
  await send('South Indian without peanuts or soy');
  await p.getByText(/Excluding labels: peanut, soy/i).waitFor();
  assert.equal(await p.locator('.food').count(), 3);
  await click('New chat');
  await wait();
  decision = { sort: 'recommended' };
  await send('Help me decide what to eat');
  await p.getByText(/What dish or cuisine/).waitFor();
  await click('New chat');
  await wait();
  decision = { restaurant_id: 'R001', dish_name: 'lemon rice', allergens: ['peanut'] };
  await send('Lemon rice without peanuts');
  await p.locator('.alternative').first().waitFor();
  console.log('PASS progressive discovery, budget, multiple exclusions, clarification and alternatives');
  await click('New chat');
  await wait();
  decision = dosa;
  await send('Find Mysore Masala Dosa');
  await click('Add Mysore Masala Dosa');
  await cartTotal('₹343');
  await send('make it two');
  await cartTotal('₹686');
  await click('Decrease Mysore Masala Dosa');
  await cartTotal('₹343');
  await click('Increase Mysore Masala Dosa');
  await cartTotal('₹686');
  await click('Remove Mysore Masala Dosa');
  await p.getByText('Your bag is empty').waitFor();
  await send('Find that dosa again');
  await click('Add Mysore Masala Dosa');
  await cartTotal('₹343');
  await send('make it 6');
  await cartTotal('₹2,058');
  await review();
  assert.match(await dialog.innerText(), /6 × Mysore Masala Dosa/);
  assert.match(await dialog.innerText(), /₹2,058/);
  assert.equal(await p.locator('.mobileCart').getAttribute('aria-label'), 'Bag, 6 items');
  await capture(p, 'checkout');
  issues += await accessibility(p, 'review');
  await click('Decline');
  await click('Close');
  assert.equal(await orderCount(), 0);
  await review();
  await click(/^Approve/);
  await button(/^Confirm again/).waitFor();
  assert.equal(await orderCount(), 0);
  assert(await button(/^Confirm again/).isDisabled());
  await capture(p, 'second-approval');
  await p.getByRole('checkbox').check();
  await click(/^Confirm again/);
  await p.getByText(/Order confirmed/).waitFor();
  assert.equal(await orderCount(), 1);
  await dialog.getByText(/You can cancel until/).waitFor();
  await capture(p, 'tracking');
  await click('Cancel order');
  await click('Yes, cancel order');
  await p.getByRole('heading', { name: 'cancelled', exact: true }).waitFor();
  await click('Close');
  await wait();
  console.log('PASS guarded cart edits, ₹2058 two-stage approval, tracking and selected cancellation');
  mode = 'outage';
  await send('Find something mild');
  await click('Browse without AI');
  await field('Dish name').fill('dosa');
  await click('Find food');
  await wait();
  await p.locator('.food .add').first().click();
  await wait();
  await review();
  await p.route(
    '**/api/genie/orders',
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await click(/^Approve/);
  await button('Check order status').waitFor();
  await click('Close');
  await click(/Placement unverified/);
  await click('Check order status');
  await p.getByText(/Order recovered/).waitFor();
  assert.equal(await orderCount(), 2);
  // Move only this disposable order's clock. The application still computes every stage.
  for (const [fraction, stage] of [
    [0.12, 'accepted'],
    [0.35, 'preparing'],
    [0.8, 'out for delivery'],
  ] as const) {
    await service.db.$client.query(
      "UPDATE orders SET created_at=now()-eta_minutes*seconds_per_minute*$1::float8*interval '1 second' WHERE cancelled_at IS NULL",
      [fraction],
    );
    await click('Refresh status');
    await p.getByRole('heading', { name: stage, exact: true }).waitFor();
    if (stage === 'preparing') {
      await dialog.getByText(/Cancellation is unavailable because/).waitFor();
      assert.equal(await button('Cancel order').count(), 0);
    }
  }
  await service.db.$client.query(
    "UPDATE orders SET created_at=created_at - interval '1 day' WHERE cancelled_at IS NULL",
  );
  await click('Refresh status');
  await p.getByRole('heading', { name: 'delivered', exact: true }).waitFor();
  assert.equal(await button('Cancel order').count(), 0);
  await click('Close');
  await wait();
  mode = 'quota';
  await send('Anything tasty');
  await p.getByText('AI limit reached').waitFor();
  console.log('PASS outage, manual browse, exact lost approval recovery, terminal lifecycle and quota');
  // A second isolated app exercises fresh-session recovery without weakening the per-IP turn limit.
  server.close();
  await service.close();
  service = start();
  server = service.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const next = server.address();
  assert(next && typeof next === 'object');
  origin = 'http://127.0.0.1:' + next.port;
  await p.goto(origin);
  await field('Ask Genie').waitFor();
  await wait();
  await browse('dosa');
  await p.locator('.food .add').first().click();
  await wait();
  const staleClear = await p.request.delete(origin + '/api/cart', {
    headers: { origin, 'X-Cart-Revision': '0'.repeat(64) },
    data: {},
  });
  assert.equal((await staleClear.json()).code, 'CART_CHANGED');
  const change = async () => {
    const r = await p.request.delete(origin + '/api/cart', { headers: { origin }, data: {} });
    assert(r.ok());
  };
  await change();
  await p.locator('aside button[aria-label^="Increase"]').click();
  await wait();
  await p.getByText('Your bag is empty').waitFor();
  await browse('dosa');
  await p.locator('.food .add').first().click();
  await wait();
  await review();
  await change();
  await click(/^Approve/);
  await dialog.getByRole('alert').waitFor();
  assert.equal(await orderCount(), 2);
  await click('Back to bag');
  await click('Close');
  await wait();
  console.log('PASS external cart conflicts at edit and approval');
  await viewport(390, 844);
  await click('Orders');
  await dialog
    .locator('.past')
    .filter({ hasText: /delivered/i })
    .click();
  await p.getByRole('heading', { name: 'delivered', exact: true }).waitFor();
  await click('Close');
  await click('New chat');
  await wait();
  await p.route(
    '**/api/genie/stream',
    (r) => r.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"accepted"}\n\n' }),
    { times: 1 },
  );
  await field('Ask Genie').fill('Test an incomplete stream');
  await field('Ask Genie').press('Enter');
  await p.getByText(/Bag refreshed/).waitFor();
  assert.equal(await p.locator('.turn').count(), 0);
  await click('Browse food');
  await p.getByRole('checkbox', { name: /combination/ }).check();
  await click('Find food');
  await wait();
  await p.locator('.mealLine').first().waitFor();
  await capture(p, 'combo');
  let mutations = 0;
  await p.route(
    '**/api/genie/stream',
    async (route) => {
      mutations++;
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await p.locator('.mealLine button').first().click();
  await wait();
  assert.equal(mutations, 1);
  await p.getByText(/Bag refreshed/).waitFor();
  await click(/1 in bag/);
  await review();
  await service.db.$client.query(
    "UPDATE confirmations SET created_at=now()-interval '6 minutes', expires_at=now()-interval '1 minute' WHERE consumed_at IS NULL",
  );
  await click(/^Approve/);
  await dialog.getByText(/expired/).waitFor();
  assert.equal(await orderCount(), 2);
  await click('Back to bag');
  await wait();
  await review();
  await capture(p, 'mobile-checkout');
  issues += await accessibility(p, 'mobile review');
  await button(/^Approve/).dblclick();
  await p.getByText(/Order confirmed/).waitFor();
  assert.equal(await orderCount(), 3);
  await click('Cancel order');
  await service.db.$client.query(
    "UPDATE orders SET created_at=created_at - interval '1 day' WHERE cancelled_at IS NULL",
  );
  await click('Yes, cancel order');
  await dialog.getByText(/rejected/).waitFor();
  await click('Refresh status');
  await p.getByRole('heading', { name: 'delivered', exact: true }).waitFor();
  await click('Close');
  await wait();
  await click('Browse food');
  await dialog.locator('[value=peanut]').check();
  await dialog.locator('[value=soy]').check();
  await click('Find food');
  await wait();
  await p.getByText(/Excluding labels: peanut, soy/i).waitFor();
  const chosen = await p.locator('.food h3').first().innerText();
  await p.locator('.restaurant').first().click();
  await dialog.locator('button.past:enabled').filter({ hasText: chosen }).first().click();
  await wait();
  assert.equal(await p.getByText(/Excluding labels: peanut, soy/i).count(), 2);
  await click('New chat');
  await wait();
  await click('Browse food');
  await p.getByRole('checkbox', { name: /combination/ }).check();
  await click('Find food');
  await wait();
  const lines = p.locator('.food').first().locator('.mealLine button');
  await lines.first().click();
  await wait();
  await lines.nth(1).click();
  await wait();
  await click(/2 in bag/);
  assert.equal(await dialog.locator('.bagLine').count(), 2);
  await click('Clear bag and temporary limits');
  await click('Clear bag');
  await wait();
  await dialog.getByText('Your bag is empty').waitFor();
  await click('Close');
  mode = 'search_restaurants';
  gate = new Promise((resolve) => {
    release = resolve;
  });
  await field('Ask Genie').fill('Find dosa');
  await field('Ask Genie').press('Enter');
  await p.getByText('Interpreting your request').waitFor();
  await click('Stop request');
  release();
  gate = undefined;
  await wait();
  await p.getByText(/Request interrupted/).waitFor();
  console.log(
    'PASS mobile combinations, incomplete SSE, lost edit, expiry, double click, rejected cancellation and stop',
  );
  // Fresh app, same session, no shared per-IP rate window with fault injection.
  server.close();
  await service.close();
  service = start();
  server = service.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const again = server.address();
  assert(again && typeof again === 'object');
  origin = 'http://127.0.0.1:' + again.port;
  await p.goto(origin);
  await field('Ask Genie').waitFor();
  await wait();
  mode = 'outage';
  await send('Show idli');
  await click('Check catalogue without AI');
  await wait();
  await p.locator('.food .add').first().waitFor();
  await click('New chat');
  await wait();
  mode = 'search_restaurants';
  decision = {};
  await send('Something nice');
  await p.getByText(/What dish or cuisine/).waitFor();
  decision = { meal: [{},{}], max_total: 1000 };
  await send('Dinner for two under 1000');
  await capture(p, 'dinner');
  await p.locator('.food .add').first().click();
  await wait();
  await click(/2 in bag/);
  assert.equal(await dialog.locator('.bagLine').count(), 2);
  await click('Close');
  await send('Raise the budget to 1200');
  await p.getByText(/Bag cap updated/).waitFor();
  await click(/2 in bag/);
  await review();
  assert.match(await dialog.innerText(), /1,200 total cap/);
  await click(/^Approve/);
  await p.getByText(/Order confirmed/).waitFor();
  assert.equal(await orderCount(), 4);
  await click('Close');
  console.log('PASS offline lookup, clarification, atomic dinner, budget amendment and checkout');
  await service.db.$client.query("UPDATE tokens SET revoked_at=now() WHERE purpose='session'");
  await p.reload();
  await field('Email address').waitFor();
  console.log('PASS expired session, assets, menu, two-line selection and guarded clear');
  assert.deepEqual(failures, []);
  assert.equal(issues, 0, 'accessibility violations');
}
try {
  await seed(service.db);
  if (demo) {
    console.log('Local catalogue demo (no inference): ' + origin + ' . Press Enter to stop.');
    await once(process.stdin, 'data');
    process.stdin.pause();
  } else {
    await mkdir(dir, { recursive: true });
    const browser = await chromium.launch(
      process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
    );
    try {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 960 },
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      try {
        await check(page);
      } catch (e) {
        await page.screenshot({ path: dir + '/failure.png' });
        console.error(e instanceof Error ? e.message.slice(0, 500) : 'Browser test failed');
        process.exitCode = 1;
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
  await service.close();
}
