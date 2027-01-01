const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { AxeBuilder } = require('@axe-core/playwright');

const PUBLIC = path.join(__dirname, '..', 'public');
const START = ['queued', 'queued', 'queued', 'ok', 'ok'];
const DONE = ['ok', 'ok', 'ok', 'ok', 'ok'];
const STEP = 20; // px between the positions a walk looks at

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const name = ({ width, height }) => `${width}x${height}`;

// Runs in the page: tools for the tests, there before the page's own scripts.
function tools() {
  window.violations = [];
  document.addEventListener('securitypolicyviolation', (event) => window.violations.push(`${event.violatedDirective} ${event.blockedURI}`));
  // Two pictures later the page has heard about the scrolling and has drawn its answer.
  window.drawn = () => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
  window.look = () => {
    const demo = document.querySelector('.demo');
    const list = demo.getBoundingClientRect();
    const bright = document.querySelector('[data-now]');
    const text = bright?.getBoundingClientRect();
    const rows = [...demo.querySelectorAll('li')];
    return {
      y: scrollY,
      mode: ['side', 'stack'].find((mode) => document.querySelector('.story.pinned')?.classList.contains(mode)) || 'plain',
      rows: rows.map((li) => li.dataset.s),
      icon: demo.querySelector('.icon').dataset.s,
      glow: demo.dataset.glow,
      words: demo.textContent.replace(/\s+/g, ' '),
      turn: demo.style.getPropertyValue('--turn'),
      heights: rows.map((li) => li.offsetHeight).join(),
      bright: bright?.querySelector('dt').textContent || '',
      text: text && { top: text.top, bottom: text.bottom },
      list: { top: list.top, bottom: list.bottom },
      // Texts still shown while the list covers a part of them.
      cut: [...document.querySelectorAll('.what h2, .what dl > div')].filter((part) => {
        const box = part.getBoundingClientRect();
        return !part.hasAttribute('data-past') && box.top < list.bottom - 1 && box.bottom > list.bottom;
      }).length,
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  };
  window.go = async (y) => { scrollTo(0, y); await window.drawn(); return window.look(); };
  window.walk = async (step) => {
    const seen = [];
    const last = document.documentElement.scrollHeight - innerHeight;
    const story = document.querySelector('.story');
    const storyEnd = story ? Math.min(last, Math.ceil(story.getBoundingClientRect().bottom + scrollY)) : last;
    for (let y = 0; y <= storyEnd; y += step) seen.push(await window.go(y));
    if (seen.at(-1)?.y < last) seen.push(await window.go(last));
    return seen;
  };
}

async function open(page, size) {
  const errors = [];
  if (size) await page.setViewportSize(size);
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(tools);
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.go(0));
  return errors;
}

const look = (page) => page.evaluate(() => window.look());
const go = (page, y) => page.evaluate((to) => window.go(to), y);
const settled = (page) => page.waitForFunction(() => document.getAnimations().length === 0);

// Goes down the whole page, and finds the moments the tests are about.
async function walk(page) {
  const all = await page.evaluate((step) => window.walk(step), STEP);
  const end = all.find((at) => at.words === all.at(-1).words);
  const red = all.filter((at) => at.icon === 'bad');
  const again = all.filter((at) => at.y > (red.at(-1)?.y ?? Infinity) && at.rows[0] === 'run');
  const middle = (part) => part[Math.floor(part.length / 2)];
  return { all, end, red, again, failed: middle(red), rerun: middle(again), story: all.filter((at) => at.y <= end.y) };
}

for (const size of [DESKTOP, PHONE]) {
  test.describe(`the story at ${name(size)}`, () => {
    test('goes from queued through one failure and a new run to all green', async ({ page }) => {
      const errors = await open(page, size);
      const { all, end, red, again } = await walk(page);
      expect(all[0].rows).toEqual(START);
      expect(red.length).toBeGreaterThan(0);
      for (const at of red) expect(at.rows, `at ${at.y}`).toEqual(['bad', 'ok', 'ok', 'ok', 'ok']);
      for (const at of again) expect([at.icon, ...at.rows], `at ${at.y}`).toEqual(['run', 'run', 'ok', 'ok', 'ok', 'ok']);
      expect([end.icon, ...end.rows]).toEqual(['ok', ...DONE]);
      // Each change happens once, in this order.
      const order = all.map((at) => at.rows[0]).filter((state, i, states) => state !== states[i - 1]);
      expect(order).toEqual(['queued', 'run', 'bad', 'run', 'ok']);
      expect(new Set(all.map((at) => at.heights)).size, 'no row changes height').toBe(1);
      expect(errors).toEqual([]);
      expect(await page.evaluate(() => window.violations)).toEqual([]);
    });

    test('runs backwards when scrolling back, and shows the right state after a jump', async ({ page }) => {
      await open(page, size);
      const start = await look(page);
      const { end, failed, rerun } = await walk(page);
      for (const at of [rerun, failed, end, failed]) expect(await go(page, at.y)).toEqual(at);
      expect(await go(page, 0)).toEqual(start);
    });

    test('ends with the words the page has without the script', async ({ page }) => {
      await open(page, size);
      const { end } = await walk(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.reload();
      expect((await look(page)).words).toBe(end.words);
    });

    test('shows the number of the change in the failed row', async ({ page }) => {
      await open(page, size);
      await go(page, (await walk(page)).failed.y);
      const row = page.locator('.list li[data-s="bad"]');
      await expect(row.locator('.why')).toBeVisible();
      const parts = await row.locator('.branch, .repo').evaluateAll((all) => all.map((part) => {
        const words = document.createRange();
        words.selectNodeContents(part);
        const [own, room] = [words.getBoundingClientRect(), part.closest('small').getBoundingClientRect()];
        return { text: part.textContent, whole: own.right <= room.right + 0.05 && own.width <= part.getBoundingClientRect().width + 0.05 };
      }));
      expect(parts).toEqual([{ text: 'feat/order-history #87', whole: true }, { text: 'portal', whole: true }]);
    });

    test('nothing moves for 2 seconds while the visitor does not scroll', async ({ page }) => {
      await open(page, size);
      const { failed, rerun } = await walk(page);
      for (const at of [failed, rerun]) {
        await go(page, at.y);
        await settled(page);
        await page.evaluate(() => {
          window.changes = 0;
          window.watcher = new MutationObserver((list) => { window.changes += list.length; });
          window.watcher.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
        });
        const before = await page.screenshot();
        await page.waitForTimeout(2000);
        expect(before.equals(await page.screenshot())).toBe(true);
        expect(await page.evaluate(() => { window.watcher.disconnect(); return window.changes; })).toBe(0);
        expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      }
    });

    test('the glow and every row show their own state, and only that', async ({ page }) => {
      await open(page, size);
      const { all, end, failed, rerun } = await walk(page);
      expect(all.filter((at) => at.glow !== at.icon).map((at) => at.y)).toEqual([]);
      const [blank, dark, soft, blue] = ['rgba(0, 0, 0, 0)', 'rgb(23, 25, 30)', 'rgb(163, 168, 179)', 'rgb(56, 217, 255)'];
      // Of each state: the ring, the disc, the color of the time, and the sign.
      const looks = {
        queued: [soft, dark, soft, ''], run: [blue, dark, blue, ''],
        ok: [blank, 'rgb(61, 255, 158)', soft, 'tick'], bad: [blank, 'rgb(255, 92, 108)', soft, 'cross'],
      };
      for (const at of [all[0], failed, rerun, end]) {
        await go(page, at.y);
        await settled(page);
        const [glow, rows] = await page.evaluate(() => [
          [...document.querySelectorAll('.halo')].filter((halo) => getComputedStyle(halo).opacity !== '0').map((halo) => halo.className),
          [...document.querySelectorAll('.list li')].map((li) => {
            const mark = li.querySelector('.mark');
            const { borderRightColor, backgroundColor } = getComputedStyle(mark);
            const signs = [...mark.querySelectorAll('svg')].filter((svg) => getComputedStyle(svg).display !== 'none').map((svg) => svg.getAttribute('class'));
            return [borderRightColor, backgroundColor, getComputedStyle(li.querySelector('.age')).color, signs.join()];
          }),
        ]);
        expect(glow, `at ${at.y}`).toEqual([`halo halo-${at.icon}`]);
        expect(rows, `at ${at.y}`).toEqual(at.rows.map((state) => looks[state]));
      }
    });

    test('with reduced motion nothing fades and the glow stays the same while scrolling', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, size);
      const seen = await page.evaluate(async () => {
        const looks = [];
        for (let y = 0; y <= 3000; y += 250) {
          const { icon, glow } = await window.go(y);
          looks.push([icon, glow, document.getAnimations().length].join());
        }
        return [...new Set(looks)];
      });
      expect(seen).toEqual(['ok,ok,0']);
      const fading = await page.evaluate(() => [...document.querySelectorAll('*')].filter((element) => getComputedStyle(element).transitionDuration !== '0s').length);
      expect(fading).toBe(0);
    });

    test('passes axe in every state', async ({ page }) => {
      await open(page, size);
      const { end, failed, rerun } = await walk(page);
      for (const y of [0, failed.y, rerun.y, end.y]) {
        await go(page, y);
        await settled(page);
        const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
        expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`), `at ${y}`).toEqual([]);
      }
    });

    test('every link can be seen when it has the keyboard, also coming back from the end', async ({ page }) => {
      await open(page, size);
      const { end } = await walk(page);
      const count = await page.locator('a[href]:visible, summary:visible').count();
      expect(count).toBe(20);
      const uncovered = () => page.evaluate(async () => {
        await window.go(scrollY);
        const link = document.activeElement;
        const box = link.getClientRects()[0] || link.getBoundingClientRect();
        const inside = box.top >= 0 && box.bottom <= innerHeight;
        return ['A', 'SUMMARY'].includes(link.tagName) && inside
          && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('a, summary') === link
          && getComputedStyle(link).outlineStyle === 'solid';
      });
      for (const [from, key] of [[0, 'Tab'], [end.y, 'Shift+Tab']]) {
        await go(page, from);
        for (let i = 0; i < count; i++) {
          await page.keyboard.press(key);
          // Away from the links in between, so that each one has to be scrolled to.
          expect(await uncovered(), `${key} ${i + 1}`).toBe(true);
          if (key === 'Tab') await go(page, end.y);
        }
        // Puts the keyboard's place after the last link in the footer.
        await page.evaluate(() => {
          let sentinel = document.getElementById('tab-sentinel');
          if (!sentinel) {
            sentinel = document.createElement('span');
            sentinel.id = 'tab-sentinel';
            sentinel.tabIndex = -1;
            document.body.append(sentinel);
          }
          sentinel.focus();
        });
      }
      await page.evaluate(() => { document.getElementById('tab-sentinel')?.remove(); });
    });

    test('the button is on the first screen, and the picture says what happens in it', async ({ page }) => {
      await open(page, size);
      const button = await page.locator('.intro a.cta:visible').boundingBox();
      expect(button.y + button.height).toBeLessThanOrEqual(size.height);
      await expect(page.locator('.demo [role="img"]')).toHaveAccessibleName(/^Shipwatcher in the Mac menu bar: a list of runs\. As you scroll/);
    });
  });
}

for (const size of [DESKTOP, { width: 1920, height: 1200 }, { width: 1024, height: 700 }, { width: 820, height: 1180 }, PHONE, { width: 390, height: 664 }, { width: 375, height: 553 }]) {
  test(`list and texts have room for each other at ${name(size)}`, async ({ page }) => {
    await open(page, size);
    const { all, end, red, again, story } = await walk(page);
    const side = size.width > 960;
    expect(all[0].mode).toBe(side ? 'side' : 'stack');
    expect(all.filter((at) => at.sideways > 0)).toEqual([]);
    expect(red.length * STEP, 'px of scrolling that stay red').toBeGreaterThanOrEqual(300);
    expect(again.length * STEP, 'px of scrolling for the new run').toBeGreaterThanOrEqual(300);

    const lit = story.slice(story.findIndex((at) => at.bright));
    expect([...new Set(lit.map((at) => at.bright))]).toEqual(['Runs and pipelines', 'All your projects', 'A window for the details', 'Your token']);
    expect(lit[0].y, 'the first text is bright before the failure').toBeLessThan(red[0].y);
    for (const at of lit) {
      expect(at.text.top, `the bright text is on screen at ${at.y}`).toBeGreaterThanOrEqual(side ? 0 : at.list.bottom);
      expect(at.text.bottom, `the bright text is on screen at ${at.y}`).toBeLessThanOrEqual(size.height);
      expect(at.list.top, `the whole list is on screen at ${at.y}`).toBeGreaterThanOrEqual(0);
      expect(at.list.bottom, `the whole list is on screen at ${at.y}`).toBeLessThanOrEqual(size.height);
    }
    if (!side) expect(all.filter((at) => at.cut).map((at) => at.y), 'no text is shown half behind the list').toEqual([]);
    expect(all.at(-1).list.top, 'the list is let go').toBeLessThan(end.list.top);
  });
}

for (const size of [DESKTOP, { width: 1024, height: 700 }, { width: 1280, height: 720 }, { width: 1366, height: 768 }, { width: 1920, height: 1080 },
  { width: 1280, height: 645 }, { width: 1280, height: 665 }, { width: 1280, height: 688 }, { width: 1280, height: 689 }]) {
  test(`the first screen does not cut the next heading at ${name(size)}`, async ({ page }) => {
    await open(page, size);
    const heading = await page.locator('.what h2').boundingBox();
    expect(heading.y + heading.height <= size.height || heading.y >= size.height, `heading from ${heading.y}, ${heading.height} high`).toBe(true);
  });
}

for (const width of [350, 360]) {
  test(`the failed row is not cut on a phone ${width}px wide`, async ({ page }) => {
    await open(page, { width, height: 700 });
    await go(page, (await walk(page)).failed.y);
    const [words, room] = await page.locator('.list li[data-s="bad"] .repo').evaluate((repo) => {
      const range = document.createRange();
      range.selectNodeContents(repo);
      return [range.getBoundingClientRect().width, repo.getBoundingClientRect().width];
    });
    expect(room).toBeGreaterThanOrEqual(words - 0.05);
  });
}

test('the list is centered on a tablet', async ({ page }) => {
  await open(page, { width: 820, height: 1180 });
  const picture = await page.locator('.screen').boundingBox();
  expect(picture.width).toBe(400);
  expect(Math.abs(picture.x + picture.width / 2 - 410)).toBeLessThanOrEqual(1);
});

for (const size of [DESKTOP, PHONE]) {
  for (const colorScheme of ['light', 'dark']) {
    test(`forced colors (${colorScheme}) keep every status apart by shape at ${name(size)}`, async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active', colorScheme });
      await open(page, size);
      const { end, failed, rerun } = await walk(page);
      // How the first row's mark and the icon's are drawn, without naming colors.
      const shapes = () => page.evaluate(() => ['.list li .mark', '.icon .dot'].map((selector) => {
        const mark = document.querySelector(selector);
        const style = getComputedStyle(mark);
        const paper = getComputedStyle(document.body).backgroundColor;
        const seen = (color) => color !== paper && !/^rgba\(.*, 0\)$/.test(color);
        const sign = [...mark.querySelectorAll('svg')].find((svg) => getComputedStyle(svg).display !== 'none');
        return [seen(style.backgroundColor) ? 'disc' : `${style.borderTopStyle} ring`,
          seen(style.borderTopColor) && !seen(style.borderLeftColor) ? 'open' : 'closed',
          sign && getComputedStyle(sign).stroke !== style.backgroundColor ? sign.getAttribute('class') : 'no sign'].join(', ');
      }));
      const found = [];
      for (const y of [0, rerun.y, failed.y, end.y]) {
        await go(page, y);
        await settled(page);
        found.push(await shapes());
      }
      expect(found.map(([mark]) => mark)).toEqual(['dashed ring, closed, no sign', 'solid ring, open, no sign', 'disc, closed, cross', 'disc, closed, tick']);
      expect(found.map(([, dot]) => dot)).toEqual(['disc, closed, tick', 'solid ring, open, no sign', 'disc, closed, cross', 'disc, closed, tick']);
      // The strip behind a phone's list has the page's color, so no text shows through it.
      if (size === PHONE) {
        const [strip, paper] = await page.evaluate(() => [getComputedStyle(document.querySelector('.demo')).backgroundColor, getComputedStyle(document.body).backgroundColor]);
        expect(strip).toBe(paper);
      }
    });
  }
}

test('scrolling is the browser\'s own', async ({ page }) => {
  expect(fs.readFileSync(path.join(PUBLIC, 'scroll.js'), 'utf8')).not.toMatch(/wheel|touch(start|move)|preventDefault/);
  expect(fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8')).not.toMatch(/scroll-snap|scroll-behavior|overscroll/);
  await open(page, DESKTOP);
  await page.mouse.move(400, 400);
  for (const y of [300, 600, 900]) {
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(y);
  }
});

const expectPlain = async (page) => {
  await expect(page.locator('.story')).toHaveClass('wrap story');
  const at = await look(page);
  expect([at.icon, ...at.rows]).toEqual(['ok', ...DONE]);
  expect(at.sideways).toBe(0);
  await expect(page.locator('.list li:visible')).toHaveCount(5);
  await expect(page.locator('.what dt:visible, .what dd:visible')).toHaveCount(8);
  await expect(page.locator('[data-past], [data-now]')).toHaveCount(0);
  expect(await page.locator('.demo').evaluate((demo) => getComputedStyle(demo).position)).toBe('static');
  await expect(page.locator('.demo [role="img"]')).toHaveAccessibleName(/All have passed/);
};

test.describe('the plain, finished page shows', () => {
  test('with 200% text, also where the large list and texts would fit', async ({ page }) => {
    const session = await page.context().newCDPSession(page);
    await session.send('Page.enable');
    await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    await open(page, { width: 2400, height: 2400 });
    await expectPlain(page);
  });

  for (const size of [DESKTOP, PHONE]) {
    test(`with reduced motion at ${name(size)}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, size);
      await expectPlain(page);
    });

    test(`with 200% text at ${name(size)}`, async ({ page }) => {
      const session = await page.context().newCDPSession(page);
      await session.send('Page.enable');
      await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
      await open(page, size);
      await expectPlain(page);
    });

    test(`when the script is blocked or fails at ${name(size)}`, async ({ page }) => {
      let answer = (route) => route.abort();
      await page.route('**/scroll.js', (route) => answer(route));
      await open(page, size);
      await expectPlain(page);
      answer = (route) => route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("broken")' });
      await page.reload();
      await expectPlain(page);
    });

    test(`in a browser without ResizeObserver at ${name(size)}`, async ({ page }) => {
      await page.addInitScript(() => { delete window.ResizeObserver; });
      await open(page, size);
      await expectPlain(page);
    });

    test(`in a browser that cannot listen to media queries at ${name(size)}`, async ({ page }) => {
      await page.addInitScript(() => { MediaQueryList.prototype.addEventListener = undefined; });
      await open(page, size);
      await expectPlain(page);
    });
  }

  for (const size of [{ width: 1440, height: 420 }, { width: 320, height: 640 }]) {
    test(`at ${name(size)}`, async ({ page }) => {
      await open(page, size);
      await expectPlain(page);
    });
  }

  test('as soon as reduced motion is turned on, and the story comes back after', async ({ page }) => {
    await open(page, DESKTOP);
    await go(page, 900);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expectPlain(page);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(page.locator('.story')).toHaveClass(/pinned side/);
  });

  test('while the window is too low, and the story comes back after', async ({ page }) => {
    await open(page, PHONE);
    await go(page, 900);
    await page.setViewportSize({ width: 844, height: 390 });
    await expectPlain(page);
    await page.setViewportSize(PHONE);
    await expect(page.locator('.story')).toHaveClass(/pinned stack/);
  });
});

for (const [size, other] of [[DESKTOP, { width: 1100, height: 560 }], [PHONE, { width: 375, height: 553 }]]) {
  test(`a new window size keeps the visitor's place, from ${name(size)} to ${name(other)}`, async ({ page }) => {
    await open(page, size);
    // Chrome's own scroll anchoring could hide that the page's own correction is missing.
    await page.evaluate(() => { document.documentElement.style.overflowAnchor = 'none'; });
    const { end, red, again } = await walk(page);
    // Only compares once the page has laid out for the new size, so that the old state cannot pass.
    const resize = async (to) => {
      await page.setViewportSize(to);
      await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, to);
      await page.evaluate(() => window.drawn());
      return look(page);
    };
    // The first and last position of a state: the same number of px is another state in the other window.
    for (const at of [red[0], red.at(-1), again[0], again.at(-1), end]) {
      await go(page, at.y);
      const there = await resize(other);
      expect([there.icon, ...there.rows], `from ${at.y}`).toEqual([at.icon, ...at.rows]);
      expect(Math.abs((await resize(size)).y - at.y), `back to ${at.y}`).toBeLessThanOrEqual(2);
    }
  });

  test(`a page opened again halfway shows that moment at ${name(size)}`, async ({ page }) => {
    await open(page, size);
    const { failed } = await walk(page);
    await go(page, failed.y);
    await page.reload();
    await expect.poll(() => look(page)).toEqual(failed);
  });
}

for (const size of [{ width: 1024, height: 700 }, PHONE]) {
  test(`a heading font that comes late does not move a page opened again at ${name(size)}`, async ({ page }) => {
    await open(page, size);
    const { failed } = await walk(page);
    await go(page, failed.y);
    const intro = () => page.evaluate(() => document.querySelector('.intro')?.offsetHeight);
    const height = await intro();

    // Until the font comes, a much wider one: the headline then takes more lines on every system.
    await page.route('**/style.css', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace('"Arial Narrow", sans-serif', 'monospace') });
    });
    let release;
    await page.route('**/*.woff2', async (route) => {
      await new Promise((resolve) => { release = resolve; });
      await route.continue();
    });
    for (const time of ['first', 'second']) {
      release = null;
      await page.reload({ waitUntil: 'commit' });
      await expect.poll(intro, `${time}: the fallback is taller`).toBeGreaterThan(height + 40);
      await expect.poll(() => page.evaluate(() => scrollY), `${time}: the browser has put the page back`).toBe(failed.y);
      await expect.poll(() => Boolean(release)).toBe(true);
      release();
      await expect.poll(intro, `${time}: the font has come`).toBe(height);
      await page.evaluate(() => window.drawn());
      expect(await look(page), time).toEqual(failed);
    }
  });
}

test.describe('a phone turned on its side and back', () => {
  const LANDSCAPE = { width: 844, height: 390 };
  const turn = async (page, size, mode) => {
    await page.setViewportSize(size);
    await expect(page.locator('.story')).toHaveClass(mode ? new RegExp(`pinned ${mode}`) : 'wrap story');
    await page.evaluate(() => window.go(scrollY));
  };

  test('is at the same moment of the story', async ({ page }) => {
    await open(page, PHONE);
    const { all, end, failed, rerun } = await walk(page);
    for (const [moment, at] of Object.entries({ end, failed, rerun, top: all[0], bottom: all.at(-1) })) {
      await go(page, at.y);
      await turn(page, LANDSCAPE);
      await turn(page, PHONE, 'stack');
      const back = await look(page);
      expect([back.icon, ...back.rows, back.bright], moment).toEqual([at.icon, ...at.rows, at.bright]);
      expect(Math.abs(back.y - at.y), `${moment}: from ${at.y} to ${back.y}`).toBeLessThanOrEqual(2);
    }
  });

  test('is at the text the visitor scrolled to in between', async ({ page }) => {
    await open(page, PHONE);
    const { failed } = await walk(page);
    for (const text of ['Your token', 'Runs and pipelines', 'A window for the details']) {
      await go(page, failed.y);
      await turn(page, LANDSCAPE);
      await page.locator('.what dl > div', { hasText: text }).evaluate((part) => part.scrollIntoView({ block: 'center' }));
      await page.evaluate(() => window.go(scrollY));
      await turn(page, PHONE, 'stack');
      expect((await look(page)).bright).toBe(text);
    }
    await go(page, failed.y);
    await turn(page, LANDSCAPE);
    await go(page, 0);
    await turn(page, PHONE, 'stack');
    expect((await look(page)).y).toBe(0);
  });
});
