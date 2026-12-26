// What Folio's browser-test runner needs to know about TCGSL (folio/e2e/README.md). From development/:
//   node folio/e2e/run.mjs tcgsl            [--grep words] [--browser webkit]
// Local only, never in CI. One picture stands in for every logo and card, and the daily refresh is off: nothing
// is asked of pokemontcg.io, TCGdex or Scrydex.
import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PICTURE = readFileSync(new URL('../../public/icons/apple-touch-icon.png', import.meta.url));
const SEED = new URL('../../data', import.meta.url);
const FIRST = '[data-set-row] a:visible';
const SET = '/#/set/sv8';
// The sets', series' and cards' names come from the data and are the same in both languages.
const json = (file) => JSON.parse(readFileSync(new URL(`../../data/${file}`, import.meta.url), 'utf8'));
const NAMES = [...json('sets.json').sets, ...json('sets-ja.json').sets].flatMap((s) => [s.name, s.series]).concat(json('sets/sv8.json').cards.map((c) => c[2]));
const sameWords = new RegExp(`^(${[...new Set(NAMES)].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`);
const visibleRows = (page) => page.locator('[data-set-row]:visible').count();
const y = (page) => page.evaluate(() => Math.round(scrollY));

// With its motion: the moves between the list and a set are where a second tap can go wrong.
async function list(t, options = {}) {
  const page = await t.page({ ...t.DESK, reducedMotion: 'no-preference', ...options });
  await page.goto(t.base);
  await page.locator(FIRST).first().waitFor();
  return page;
}

export default {
  start: {
    env: ({ port, data }) => {
      // The real snapshot without the pictures' addresses, for the requests the stand-in doesn't see (a worker's).
      const seed = path.join(data, 'seed');
      cpSync(SEED, seed, { recursive: true });
      writeFileSync(path.join(seed, 'upstream.json'), JSON.stringify({ sets: {}, cards: {}, ja: {} }));
      return { PORT: String(port), TCGSL_SEED: seed, TCGSL_DATA: path.join(data, 'snapshot'), TCGSL_CACHE: path.join(data, 'cache'), TCGSL_REFRESH: 'off' };
    },
  },
  context: (context) => context.route('**/img/**', (route) => route.fulfill({ contentType: 'image/png', body: PICTURE })),
  align: ['.bar .row', '.wrap'],
  pages: [
    { name: 'list', path: '/', ready: FIRST },
    { name: 'set', align: ['.bar .row', '.detail'], path: SET, ready: '.cards.all button', offline: false },
  ],
  storage: [
    {
      key: 'tcgsl:prefs',
      value: { language: 'de', region: 'ja', previews: false, yearBar: false },
    },
    { key: 'tcgsl:theme', value: 'dark' },
  ],
  sameWords,
  // Once the service worker has the page, WebKit's pictures pass by the stand-in, and the server has none.
  quiet: [/Failed to load resource.*404.*\/img\//],
  sheets: [
    { name: 'settings', opener: (page) => page.locator('ewo-settings-button button') },
    { name: 'card', page: 'set', opener: (page) => page.locator('.top3 button').first() },
  ],

  tests: {
    'a double tap on a set is one step: one Back returns to the list': async (t) => {
      const page = await list(t);
      const before = await page.evaluate(() => history.length);
      await page.evaluate(() => {
        const row = document.querySelector('[data-set-row] a');
        row.click();
        row.click();
      });
      await page.locator('.detail h1').waitFor();
      assert.equal(await page.evaluate(() => history.length), before + 1);
      await page.locator('.detail .back').first().click();
      await page.locator('.detail').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => location.hash), '');
    },
    'a double tap on “All sets” stays in the app': async (t) => {
      const page = await t.page({ ...t.DESK, reducedMotion: 'no-preference' });
      await page.goto(`${t.base}/healthz`);
      await page.goto(t.base);
      await page.locator(FIRST).first().click();
      await page.locator('.detail h1').waitFor();
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        const back = document.querySelector('.detail .back');
        back.click();
        back.click();
      });
      await page.waitForTimeout(700);
      assert.equal(new URL(page.url()).pathname, '/');
      assert.ok(await page.locator(FIRST).first().isVisible());
    },
    'a search typed on a set’s page shows its list from the top': async (t) => {
      const page = await list(t);
      await page.evaluate(() => scrollTo(0, 5000));
      await page.waitForTimeout(400);
      const id = await page.evaluate(() => [...document.querySelectorAll('[data-set-row]')].find((r) => r.getBoundingClientRect().top > 200).dataset.setRow);
      await page.locator(`[data-set-row="${id}"] a`).click();
      await page.locator('.detail h1').waitFor();
      await page.waitForTimeout(600);
      await page.locator('.search input').pressSequentially('sword', { delay: 15 });
      await page.locator('.detail').waitFor({ state: 'detached' });
      await page.waitForTimeout(600);
      assert.equal(await page.locator('.search input').inputValue(), 'sword');
      assert.ok((await visibleRows(page)) > 5);
      assert.equal(await y(page), 0);
      assert.equal(new URL(page.url()).pathname, '/');
    },
    'going back lands where the list was': async (t) => {
      const page = await list(t);
      await page.evaluate(() => scrollTo(0, 4000));
      await page.waitForTimeout(500);
      const at = await y(page);
      const id = await page.evaluate(() => [...document.querySelectorAll('[data-set-row]')].find((r) => r.getBoundingClientRect().top > 200).dataset.setRow);
      await page.locator(`[data-set-row="${id}"] a`).click();
      await page.locator('.detail h1').waitFor();
      await page.waitForTimeout(600);
      await page.goBack();
      await page.waitForTimeout(700);
      assert.ok(Math.abs((await y(page)) - at) < 4, `${at} → ${await y(page)}`);
    },
    'a top card tapped before the cards are there opens once they are': async (t) => {
      const page = await t.page({ ...t.DESK });
      let release;
      const held = new Promise((done) => (release = done));
      await page.route('**/data/sets/sv8.json', async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(t.base + SET);
      const top = page.locator('.top3 button').nth(1);
      await top.click();
      const name = await top.locator('.cap').innerText();
      assert.equal(await page.locator('dialog.viewer').count(), 0);
      release();
      await page.locator('dialog.viewer[open]').waitFor();
      assert.equal(await page.locator('.viewer .info b').innerText(), name);
    },
    'cards that didn’t load can be asked for again': async (t) => {
      const page = await t.page({ ...t.DESK });
      t.quiet(/sv8\.json/);
      let broken = true;
      await page.route('**/data/sets/sv8.json', (route) => (broken ? route.abort() : route.continue()));
      await page.goto(t.base + SET);
      const again = page.locator('.detail .retry');
      await again.waitFor();
      broken = false;
      await again.click();
      await page.locator('.cards.all button').first().waitFor();
    },
    'the keys of the page rest while a card is open': async (t) => {
      const page = await t.page({ ...t.DESK });
      await page.goto(t.base + SET);
      await page.locator('.cards.all button').nth(3).evaluate((el) => el.click());
      await page.locator('dialog.viewer[open]').waitFor();
      const name = await page.locator('.viewer .info .mono').innerText();
      await page.keyboard.press(',');
      await page.waitForTimeout(400);
      assert.equal(await page.locator('ewo-sheet[open]').count(), 0);
      await page.keyboard.press('ArrowRight');
      assert.notEqual(await page.locator('.viewer .info .mono').innerText(), name);
      await page.keyboard.press('Escape');
      await page.locator('dialog.viewer').waitFor({ state: 'detached' });
    },
    'every step through a whole set shows a card': async (t) => {
      const page = await t.page({ ...t.DESK, reducedMotion: 'reduce' });
      await page.goto(t.base + '/#/set/cel25');
      await page.locator('.cards.all button').first().click();
      const seen = new Set();
      const total = await page.locator('.cards.all li').count();
      for (let i = 0; i < total; i++) {
        seen.add(await page.locator('.viewer .big img').getAttribute('src'));
        await page.keyboard.press('ArrowRight');
      }
      assert.equal(seen.size, total);
    },
    'dragging along the years ends on the one under the finger': {
      only: 'chromium',
      run: async (t) => {
        const page = await list(t, t.PHONE);
        const touch = await t.touches(page);
        const box = async (year) => page.locator(`.rail a[data-y="${year}"]`).boundingBox();
        const [a, b] = [await box(2022), await box(2009)];
        const x = a.x + a.width / 2;
        await touch('touchStart', [{ x, y: a.y + a.height / 2 }]);
        for (let i = 1; i <= 12; i++) {
          await touch('touchMove', [{ x, y: a.y + a.height / 2 + ((b.y - a.y) * i) / 12 }]);
          await page.waitForTimeout(16);
        }
        await page.waitForTimeout(50);
        const ys = [];
        for (let i = 0; i < 14; i++) {
          ys.push(await y(page));
          await page.waitForTimeout(16);
        }
        await touch('touchEnd');
        await page.waitForTimeout(400);
        assert.equal(await page.locator('.bubble.on').count(), 0);
        const top = await page.evaluate(() => Math.round(document.getElementById('y2009').getBoundingClientRect().top - document.querySelector('.bar').offsetHeight));
        assert.ok(Math.abs(top) < 4, `2009 is ${top}px off`);
        assert.ok(Math.min(...ys) > ys.at(-1) - 1500, `the list was thrown back: ${ys}`);
      },
    },
    'what another tab changes in Settings holds in this one': async (t) => {
      const page = await list(t);
      const other = await page.context().newPage();
      await other.goto(t.base);
      await other.locator(FIRST).first().waitFor();
      await other.evaluate(() => {
        const prefs = JSON.parse(localStorage.getItem('tcgsl:prefs'));
        localStorage.setItem('tcgsl:prefs', JSON.stringify({ ...prefs, yearBar: false }));
      });
      await page.locator('.rail').waitFor({ state: 'detached' });
      await page.locator('.regions button').nth(1).click();
      await page.waitForTimeout(300);
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('tcgsl:prefs')));
      assert.equal(saved.yearBar, false);
      assert.equal(saved.region, 'ja');
    },
    'EN and JP: switching from a set shows the other list, a Japanese link its own': async (t) => {
      const page = await t.page({ ...t.DESK });
      await page.goto(t.base + SET);
      await page.locator('.detail h1').waitFor();
      await page.locator('.regions button').nth(1).click();
      await page.locator('[data-set-row$="_ja"] a').first().waitFor();
      assert.equal(await page.locator('.detail').count(), 0);
      const id = await page.locator('[data-set-row$="_ja"]').first().getAttribute('data-set-row');
      const link = await t.page({ ...t.DESK });
      await link.goto(`${t.base}/#/set/${id}`);
      await link.locator('.detail h1').waitFor();
    },
    'a first visit keeps both lists for offline': {
      only: 'chromium',
      run: async (t) => {
        const page = await t.page({ ...t.DESK, worker: true });
        await page.goto(t.base);
        await page.locator(FIRST).first().waitFor();
        await page.evaluate(() => navigator.serviceWorker.ready);
        await t.until(
          () => page.evaluate(async () => !!(await caches.match('/data/sets.json')) && !!(await caches.match('/data/sets-ja.json'))),
          'the lists in the cache',
        );
      },
    },
    'coming back after hours shows the morning’s new list': async (t) => {
      const page = await t.page({ ...t.DESK });
      await page.clock.install({ time: new Date('2026-12-25T08:00:00') });
      await page.goto(t.base);
      await page.locator(FIRST).first().waitFor();
      await page.route('**/data/sets.json', async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        body.built = '2026-12-26T04:00:00.000Z';
        body.sets.unshift({ ...body.sets[0], id: 'zz1', name: 'Brand New Set' });
        await route.fulfill({ json: body });
      });
      const back = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await back();
      await page.waitForTimeout(200);
      assert.equal(await page.locator('[data-set-row="zz1"]').count(), 0);
      await page.clock.setFixedTime(new Date('2026-12-26T09:00:00'));
      await back();
      await page.locator('[data-set-row="zz1"]').waitFor();
    },
  },
};
