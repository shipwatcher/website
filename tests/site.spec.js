const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test, expect } = require('@playwright/test');
const { AxeBuilder } = require('@axe-core/playwright');

const PAGES = ['/', '/buy/', '/help/', '/terms/', '/404.html'];
const HTML_FILES = ['index.html', 'buy/index.html', 'help/index.html', 'terms/index.html', '404.html'];
const ALLOWED_EXTERNAL = new Set([
  'https://shipwatcher.app/',
  'https://shipwatcher.app/buy/',
  'https://shipwatcher.app/help/',
  'https://shipwatcher.app/terms/',
  'https://polar.sh/legal/checkout-buyer-terms',
  'https://polar.sh/legal/privacy',
  'mailto:support@shipwatcher.app',
]);
// What is off until the release, in reading order. A link that gets its address is taken out of here.
const OFF = {
  '/': ['Download for Mac', 'Download free trial', 'Buy a licence', 'Polar customer portal', 'Polar customer portal', 'Manage licence'],
  '/buy/': ['Buy 1-device licence — $5', 'Buy 5-device licence — $10', 'Polar customer portal', 'Manage licence'],
  '/help/': ['Polar customer portal', 'Polar customer portal', 'Polar customer portal', 'Manage licence'],
  '/terms/': ['Polar customer portal', 'Manage licence'],
  '/404.html': ['Manage licence'],
};
// How many links and questions Tab stops at.
const STOPS = { '/': 20, '/buy/': 13, '/help/': 22, '/terms/': 17, '/404.html': 12 };

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (file) => fs.readFileSync(path.join(PUBLIC, file));

// Opens a page and collects everything that must stay empty.
async function open(page, url = '/') {
  const seen = { errors: [], requests: [], responses: [] };
  page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') seen.errors.push(message.text()); });
  page.on('pageerror', (error) => seen.errors.push(error.message));
  page.on('request', (request) => seen.requests.push(request.url()));
  page.on('response', (response) => seen.responses.push(response));
  await page.addInitScript(() => {
    window.violations = [];
    document.addEventListener('securitypolicyviolation', (event) => window.violations.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
  seen.response = await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  return seen;
}

const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// Text-only enlargement: every element's text that many times the size, boxes unchanged.
const doubleText = (page) => page.evaluate(() => {
  const sizes = [...document.querySelectorAll('body, body *')].filter((element) => element instanceof HTMLElement)
    .map((element) => [element, parseFloat(getComputedStyle(element).fontSize)]);
  for (const [element, size] of sizes) element.style.fontSize = `${size * 2}px`;
});

// Lines of text that stick out past either side of the window.
const cutOff = (page) => page.evaluate(() => {
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!node.textContent.trim() || !parent.checkVisibility() || parent.closest('[aria-hidden="true"], script')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      if (box.left < -1 || box.right > document.documentElement.clientWidth + 1) out.push(node.textContent.trim().slice(0, 30));
    }
  }
  return out;
});

const axe = async (page) => {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
  return results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`);
};

// The contrast between two colors, each as "rgb(…)".
const contrast = (...colors) => {
  const [low, high] = colors.map((color) => color.match(/\d+/g).slice(0, 3)
    .map((part) => part / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
    .reduce((sum, part, index) => sum + part * [0.2126, 0.7152, 0.0722][index], 0)).sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
};

const rowStates = (page) => page.locator('.list li').evaluateAll((all) => all.map((li) => li.dataset.s));
const DONE = ['ok', 'ok', 'ok', 'ok', 'ok'];
const icon = (page) => page.locator('.demo .icon');

async function setStates(page, states, iconState) {
  await page.evaluate(([rows, own]) => {
    document.querySelectorAll('.list li').forEach((li, i) => { li.dataset.s = rows[i] || li.dataset.s; });
    document.querySelector('.demo .icon').dataset.s = own;
    document.querySelector('.demo').dataset.glow = own;
  }, [states, iconState]);
  await page.waitForFunction(() => document.getAnimations().length === 0);
}

for (const scheme of ['light', 'dark']) {
  for (const width of [390, 820, 1440]) {
    const urls = scheme === 'dark' ? ['/', '/buy/', '/help/', '/terms/'] : ['/'];
    test.describe(`${scheme} at ${width}px`, () => {
      test.use({ colorScheme: scheme, viewport: { width, height: 900 } });

      test('passes axe for WCAG 2.2 AA', async ({ page }) => {
        for (const url of urls) {
          await open(page, url);
          expect(await axe(page), url).toEqual([]);
        }
      });

      test('does not scroll sideways', async ({ page }) => {
        for (const url of urls) {
          await open(page, url);
          expect(await sideways(page), url).toBe(0);
          expect(await cutOff(page), url).toEqual([]);
        }
      });

      test('stays on this site, stores nothing and logs nothing', async ({ page, context, baseURL }) => {
        for (const url of urls) {
          const seen = await open(page, url);
          await page.waitForLoadState('networkidle');
          expect(seen.requests.filter((req) => !req.startsWith(baseURL)), url).toEqual([]);
          expect(await context.cookies(), url).toEqual([]);
          expect(await page.evaluate(() => localStorage.length + sessionStorage.length), url).toBe(0);
          expect(await page.evaluate(() => window.violations), url).toEqual([]);
          expect(seen.errors, url).toEqual([]);
        }
      });
    });
  }
}

test('is dark whatever the computer is set to', async ({ page }) => {
  for (const url of PAGES) {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(url);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), url).toBe('rgb(17, 18, 20)');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), url).toBe('dark');
    await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#111214');
    await expect(page.locator('source, [media]')).toHaveCount(0);
  }
  expect(read('style.css').toString()).not.toMatch(/prefers-color-scheme|light-dark|color-scheme:\s*light/);
});

test('the headline takes two lines on a desktop screen, as designed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await expect(page.locator('h1')).toHaveText('See if your change works');
  const lines = await page.locator('h1').evaluate((h1) => Math.round(h1.getBoundingClientRect().height / parseFloat(getComputedStyle(h1).lineHeight)));
  expect(lines).toBe(2);
});

test('nothing scrolls sideways at 320px on all pages', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  for (const url of PAGES) {
    await open(page, url);
    expect(await sideways(page), url).toBe(0);
    expect(await cutOff(page), url).toEqual([]);
  }
});

for (const width of [320, 390, 1440]) {
  test(`text at 200% is not cut off at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    for (const url of ['/', '/buy/', '/help/', '/terms/']) {
      await open(page, url);
      await doubleText(page);
      if (url === '/') await expect(page.locator('.story')).toHaveClass('wrap story');
      expect(await sideways(page), url).toBe(0);
      expect(await cutOff(page), url).toEqual([]);
    }
  });
}

test('the browser\'s own font size setting enlarges the text', async ({ page }) => {
  await open(page);
  const size = () => page.locator('.lead').evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  const before = await size();
  const session = await page.context().newCDPSession(page);
  await session.send('Page.enable');
  await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  await page.reload();
  expect(await size()).toBeCloseTo(before * 2, 0);
});

test('the running ring stands out from the dark menu bar', async ({ page }) => {
  await open(page);
  await setStates(page, ['run'], 'run');
  const { ring, bar } = await page.locator('.bar .dot').evaluate((dot) => ({
    ring: getComputedStyle(dot).borderRightColor,
    bar: getComputedStyle(dot.closest('.bar')).backgroundColor,
  }));
  expect(contrast(ring, bar)).toBeGreaterThan(4.5);
});

test('has one heading, landmarks, the features, pricing and a described picture', async ({ page }) => {
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.getByRole('banner')).toHaveCount(1);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('contentinfo')).toHaveCount(1);
  await expect(page.locator('.what h2')).toHaveText('What it does today');
  await expect(page.locator('.what dt')).toHaveText(['Runs and pipelines', 'All your projects', 'A window for the details', 'Your token']);
  await expect(page.locator('#pricing h2')).toHaveText('Free tier, or pay once');
  await expect(page.getByRole('img', { name: /Shipwatcher in the Mac menu bar/ })).toHaveCount(1);
});

test('shows where the keyboard is, on targets at least 24px high', async ({ page }) => {
  await open(page);
  const stops = await page.locator('a[href]:visible, summary:visible').count();
  expect(stops).toBe(STOPS['/']);
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle)).toBe('solid');
  }
  const buttons = page.locator('a.cta:visible, a.cta-soft:visible');
  await expect(buttons).toHaveText(['Download for Mac', 'Download free trial', 'Buy a licence']);
  for (const target of await buttons.all()) {
    expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(24);
  }
});

test('has the metadata for search and shared links', async ({ page }) => {
  const title = 'Shipwatcher: see if your change works';
  const description = 'Shipwatcher shows your GitHub Actions runs and GitLab pipelines in the Mac menu bar, so you quickly see what passed and what failed. Free tier, pay once to unlock more.';
  await open(page);
  await expect(page).toHaveTitle(title);
  const meta = (selector) => page.locator(`head meta${selector}`).getAttribute('content');
  for (const name of ['[name="description"]', '[property="og:description"]', '[name="twitter:description"]']) expect(await meta(name), name).toBe(description);
  for (const name of ['[property="og:title"]', '[name="twitter:title"]']) expect(await meta(name), name).toBe(title);
  expect(await meta('[property="og:image:alt"]')).toContain('See if your change works');
  expect(await meta('[property="og:url"]')).toBe('https://shipwatcher.app/');
  expect(await meta('[property="og:image"]')).toBe('https://shipwatcher.app/images/share.png');
  expect(await meta('[name="twitter:card"]')).toBe('summary_large_image');
});

test('the share picture is 1200 by 630', () => {
  const png = read('images/share.png');
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
});

test('weighs under 300 KB', async ({ page }) => {
  const seen = await open(page);
  await page.waitForLoadState('networkidle');
  const sizes = await Promise.all(seen.responses.map(async (response) => (await response.body()).length));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  console.log(`page weight: ${(total / 1024).toFixed(1)} KB in ${sizes.length} files`);
  expect(total).toBeLessThan(300 * 1024);
});

test('the content policy allows only this site, with nothing inline', () => {
  const config = JSON.parse(read('staticwebapp.config.json'));
  const policy = config.globalHeaders['content-security-policy'];
  expect(policy).toContain("default-src 'none'");
  expect(policy).not.toContain('unsafe');
  for (const file of HTML_FILES) {
    expect(read(file).toString(), file).not.toMatch(/\sstyle=|<style|<script(?![^>]*\ssrc=)|\son[a-z]+=/);
  }
});

test('all internal and external links lead to expected destinations', async ({ page, request }) => {
  for (const url of PAGES) {
    await page.goto(url);
    const links = await page.locator('a[href], link[href]').evaluateAll((all) => all.map((a) => a.getAttribute('href')));
    expect(links.length, url).toBeGreaterThan(0);
    for (const href of links) {
      if (href.startsWith('#')) {
        const id = href.slice(1);
        await expect(page.locator(`[id="${id}"]`), `${url} -> ${href}`).toHaveCount(1);
      } else if (href.startsWith('/')) {
        const [pathname, id] = href.split('#');
        const answer = await request.get(pathname);
        expect(answer.status(), `${url} -> ${href}`).toBe(200);
        if (id) expect(await answer.text(), `${url} -> ${href}`).toContain(`id="${id}"`);
      } else {
        expect(ALLOWED_EXTERNAL.has(href), `${url} -> ${href}`).toBe(true);
      }
    }
  }
});

for (const url of PAGES) {
  test(`what is not out yet is shown, but cannot be used, on ${url}`, async ({ page }) => {
    await open(page, url);
    await page.evaluate(() => { for (const answer of document.querySelectorAll('details')) answer.open = true; });
    const off = page.locator('a:not([href]), [aria-disabled]');
    await expect(off).toHaveText(OFF[url]);
    for (const link of await off.all()) {
      await expect(link).toBeVisible();
      await expect(link).toHaveRole('link');
      await expect(link).toBeDisabled();
      await expect(link).not.toHaveAttribute('href');
      await expect(link).not.toHaveAttribute('tabindex');
      const look = () => link.evaluate((element) => {
        const { color, backgroundColor, borderColor, boxShadow, textDecorationLine, textDecorationStyle, cursor } = getComputedStyle(element);
        return { color, backgroundColor, borderColor, boxShadow, textDecorationLine, textDecorationStyle, cursor };
      });
      const before = await look();
      if (await link.evaluate((element) => element.matches('.cta, .cta-soft'))) {
        expect(before).toMatchObject({ cursor: 'not-allowed', textDecorationLine: 'none' });
      } else {
        expect(before).toMatchObject({ cursor: 'not-allowed', textDecorationLine: 'underline', textDecorationStyle: 'dotted' });
        // Told from the words around it, and from a link that works in the same place.
        const others = await link.evaluate((element) => {
          const works = document.querySelector(element.closest('footer') ? '.foot-links a[href]' : 'main :is(p, li) a[href]');
          return [getComputedStyle(element.parentElement).color, getComputedStyle(works).color, getComputedStyle(works).textDecorationStyle];
        });
        expect(others.slice(0, 2)).not.toContain(before.color);
        expect(others[2]).toBe('solid');
      }
      // axe does not look at the contrast of what is disabled.
      const solid = before.backgroundColor.startsWith('rgb(');
      expect(contrast(before.color, solid ? before.backgroundColor : 'rgb(17, 18, 20)')).toBeGreaterThan(4.5);
      await link.hover();
      expect(await look()).toEqual(before);
      const address = page.url();
      await link.click({ force: true });
      expect(page.url()).toBe(address);
    }
    expect(await axe(page)).toEqual([]);

    // From the top through every stop.
    await page.reload();
    const stops = await page.locator('a[href]:visible, summary:visible').count();
    expect(stops).toBe(STOPS[url]);
    for (let i = 0; i < stops; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement.matches('a[href]:not([aria-disabled]), summary')), `Tab ${i + 1}`).toBe(true);
    }

    await page.emulateMedia({ forcedColors: 'active' });
    const gray = await off.last().evaluate((element) => {
      const probe = document.body.appendChild(document.createElement('p'));
      probe.style.color = 'GrayText';
      return [getComputedStyle(element).color, getComputedStyle(probe).color];
    });
    expect(gray[0]).toBe(gray[1]);
  });
}

test('buy page supports the sales-paused panic switch cleanly', async ({ page }) => {
  await open(page, '/buy/');
  await expect(page.locator('.buy-live')).toBeVisible();
  await expect(page.locator('.paused-banner')).toBeHidden();
  await page.evaluate(() => { document.documentElement.dataset.sales = 'paused'; });
  await expect(page.locator('.buy-live')).toBeHidden();
  await expect(page.locator('.paused-banner')).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test('help and terms pages expose the required anchors and support email', async ({ page }) => {
  await open(page, '/help/');
  for (const id of ['lost-key', 'move-device', 'receipt', 'refund', 'install', 'contact']) {
    await expect(page.locator(`#${id}`)).toHaveCount(1);
  }
  await expect(page.locator('a[href="mailto:support@shipwatcher.app"]').first()).toBeVisible();

  await open(page, '/terms/');
  for (const id of ['terms', 'privacy', 'refunds']) {
    await expect(page.locator(`#${id}`)).toHaveCount(1);
  }
});

test('clean URLs without trailing slash resolve on the local test server', async ({ request }) => {
  for (const url of ['/buy', '/help', '/terms']) {
    expect((await request.get(url)).status(), url).toBe(200);
  }
});

test('the pages agree on updates, plans, providers and what the app reads', () => {
  const pages = Object.fromEntries(HTML_FILES.map((file) => [file, read(file).toString()]));
  for (const [file, text] of Object.entries(pages)) {
    expect(text, file).not.toMatch(/\bre-?run|yearly|annual|early buyers|download repository/i);
    // Said of GitHub only, these were not true for GitLab.
    expect(text, file).not.toMatch(/api\.github\.com|GitHub tokens?\b|source-code access|read access to your source code/i);
    expect(text, file).toContain('<span>GitHub, GitLab and more in your Mac menu bar</span>');
    expect(text, file).toContain('Not affiliated with GitHub, Inc., GitLab Inc. or Apple Inc.');
  }
  expect(pages['index.html'].match(/all future updates/g)).toHaveLength(1);
  expect(pages['buy/index.html'].match(/all future updates/gi)).toHaveLength(1);
  expect(pages['terms/index.html']).toContain('Every full licence includes all future updates in perpetuity.');
  expect(pages['help/index.html']).toContain('<code>read_api</code>');
});

// A link there could lead visitors to "not found". The texts may name GitHub.com; the font licence may link.
test('nothing the site publishes links to GitHub', () => {
  const files = fs.readdirSync(PUBLIC, { recursive: true }).filter((file) => /\.(html|js|css|svg|json)$/i.test(file));
  expect(files).toEqual(expect.arrayContaining(HTML_FILES.map((file) => path.normalize(file))));
  expect(files.filter((file) => /github\.(com|io)\/|\/\/[^\s"'<>]*github|(href|src)\s*=\s*["']?[^"'\s>]*github/i.test(read(file).toString()))).toEqual([]);
});

test('an unknown address gets the 404 page, styled', async ({ page }) => {
  const seen = await open(page, '/no/such/page');
  expect(seen.response.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText('Page not found');
  await expect(page.getByRole('link', { name: 'Go to Shipwatcher' })).toHaveAttribute('href', '/');
  expect(await page.evaluate(() => window.violations)).toEqual([]);
  expect(await page.evaluate(() => getComputedStyle(document.body).marginTop)).toBe('0px');
  expect(await axe(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await sideways(page)).toBe(0);
});

const agent = (system) => `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36`;
const mac = { text: 'Download for Mac', href: null }; // off until the release
const away = { text: 'See pricing', href: '/buy/' };
const devices = [
  { name: 'Mac', system: 'Macintosh; Intel Mac OS X 10_15_7', touch: 0, device: 'mac', want: mac },
  { name: 'Windows', system: 'Windows NT 10.0; Win64; x64', touch: 0, device: 'windows', want: away },
  { name: 'iPhone', system: 'iPhone; CPU iPhone OS 18_0 like Mac OS X', touch: 5, device: 'phone', want: away },
  { name: 'iPad', system: 'Macintosh; Intel Mac OS X 10_15_7', touch: 5, device: 'phone', want: away },
  { name: 'Android', system: 'Linux; Android 15; Pixel 9', touch: 5, device: 'phone', want: away },
  { name: 'Linux', system: 'X11; Linux x86_64', touch: 0, device: 'other', want: mac },
  { name: 'JavaScript off', system: 'Windows NT 10.0; Win64; x64', touch: 0, device: null, want: mac, javaScript: false },
];

for (const { name, system, touch, device, want, javaScript = true } of devices) {
  test.describe(name, () => {
    test.use({ userAgent: agent(system), javaScriptEnabled: javaScript });

    test('shows the right hero button', async ({ page }) => {
      await page.addInitScript((points) => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => points }), touch);
      await page.goto('/');
      const buttons = page.locator('.intro a.cta:visible');
      await expect(buttons).toHaveText([want.text]);
      expect(await buttons.getAttribute('href')).toBe(want.href);
      expect(await page.locator('html').getAttribute('data-device')).toBe(device);
    });
  });
}

const size = (page, selector) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).width);

for (const [font, mark, crane, dot] of [[16, '16px', '22px', '14px'], [32, '32px', '44px', '28px']]) {
  test(`status marks and the crane grow with a ${font}px browser font`, async ({ page }) => {
    const session = await page.context().newCDPSession(page);
    await session.send('Page.enable');
    await session.send('Page.setFontSizes', { fontSizes: { standard: font, fixed: 13 } });
    await open(page);
    expect(await size(page, '.mark')).toBe(mark);
    expect(await size(page, '.brand .crane')).toBe(crane);
    expect(await size(page, '.bar .icon')).toBe(crane);
    expect(await size(page, '.bar .dot')).toBe(dot);
  });
}

test('forced colors leave the gap in the running icon open', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page);
  await setStates(page, ['run'], 'run');
  const { shadow, canvas } = await page.locator('.bar .dot').evaluate((element) => {
    const style = getComputedStyle(element);
    return { shadow: style.boxShadow, canvas: style.backgroundColor };
  });
  expect(shadow).toBe(`${canvas} 0px 0px 0px 2px`);
});

test('focus keeps the corners of the buttons, and rounds text links', async ({ page }) => {
  // The 404 page's button works whatever the front page's do, and the link after it is a text link.
  await open(page, '/404.html');
  const focused = () => page.evaluate(() => [document.activeElement.className, getComputedStyle(document.activeElement).borderRadius]);
  await page.locator('nav[aria-label="Primary"] a').last().focus();
  await page.keyboard.press('Tab');
  expect(await focused()).toEqual(['cta', '7px']);
  await page.keyboard.press('Tab');
  expect(await focused()).toEqual(['brand', '3px']);
});

test('the green button changes under the pointer', async ({ page }) => {
  await open(page, '/404.html');
  const cta = page.locator('a.cta:visible').first();
  const color = () => cta.evaluate((element) => getComputedStyle(element).backgroundColor);
  const before = await color();
  await cta.hover();
  expect(await color()).not.toBe(before);
});

test('repository names stay whole at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page);
  const lines = await page.locator('.list .repo').evaluateAll((all) => all.map((repo) => Math.round(
    repo.getBoundingClientRect().height / parseFloat(getComputedStyle(repo).lineHeight))));
  expect(lines).toEqual([1, 1, 1, 1, 1]);
});

test('text side by side sits on one baseline', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const off = await page.evaluate(() => {
    const baseline = (element) => {
      const probe = document.createElement('span');
      probe.style.display = 'inline-block';
      element.prepend(probe);
      const y = probe.getBoundingClientRect().bottom;
      probe.remove();
      return y;
    };
    return [['.list li', 'b', '.age'], ['.list > p', ':first-child', ':last-child'], ['.what dl div', 'dt', 'dd']]
      .flatMap(([rows, left, right]) => [...document.querySelectorAll(rows)]
        .map((row) => [rows, Math.abs(baseline(row.querySelector(left)) - baseline(row.querySelector(right)))]))
      .filter(([, difference]) => difference > 1);
  });
  expect(off).toEqual([]);
});

test('the picture is named for what it shows', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await expect(page.locator('.demo [role="img"]')).toHaveAccessibleName(
    'Shipwatcher in the Mac menu bar: a list of five runs. All have passed, and the icon is green.');
});

test('the finished list says what the design says', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const rows = await page.locator('.list li').evaluateAll((all) => all.map((li) => ['b', '.age', 'small']
    .map((part) => li.querySelector(part).innerText.replace(/\s+/g, ' ').trim())));
  expect(rows).toEqual([
    ['Add order history', 'now', 'feat/order-history #87 portal'],
    ['Fix focus order in menu', '4 min', 'fix/menu-focus #128 mobile-app'],
    ['Cache product images', '5 min', 'main web-shop'],
    ['Share price rules', '12 min', 'refactor/price-rules #54 shop-api'],
    ['Update payment library', '1 h', 'chore/payment-library #31 billing'],
  ]);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const url of PAGES) {
    test(`${url} stays as it is for 3 seconds when left alone at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, url);
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => {
        window.changes = [];
        new MutationObserver((list) => window.changes.push(...list.map((change) => `${change.type} ${change.target.nodeName}`)))
          .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      });
      const before = await page.screenshot();
      // Reads the page all the way through, so that something that changes and goes back is seen too.
      const moving = await page.evaluate(async () => {
        const seen = new Set();
        const place = () => [...document.querySelectorAll('body *')].map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x, y, width, height, getComputedStyle(element).opacity].join();
        }).join('|');
        const first = place();
        for (const end = performance.now() + 3000; performance.now() < end;) {
          await new Promise(requestAnimationFrame);
          if (document.getAnimations().length) seen.add('an animation');
          if (scrollY) seen.add('scrolling');
          if (place() !== first) seen.add('a place or size');
        }
        return [...seen];
      });
      expect(moving).toEqual([]);
      expect(before.equals(await page.screenshot()), 'the picture is the same').toBe(true);
      expect(await page.evaluate(() => window.changes)).toEqual([]);
    });
  }
}

for (const [name, options] of [['with reduced motion', { reducedMotion: 'reduce' }], ['without JavaScript', { javaScriptEnabled: false }]]) {
  test.describe(name, () => {
    test.use(options);

    test('shows the finished list and all four texts, with no button, and nothing moves', async ({ page }) => {
      await page.goto('/');
      expect(await rowStates(page)).toEqual(DONE);
      await expect(icon(page)).toHaveAttribute('data-s', 'ok');
      await expect(page.locator('.what dt:visible, .what dd:visible')).toHaveCount(8);
      await expect(page.locator('button')).toHaveCount(0);
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      expect(read('style.css').toString()).not.toMatch(/@keyframes|animation/);
    });
  });
}

test('forced colors keep each status apart and the buttons in shape', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await open(page);
  await setStates(page, ['bad', 'run', 'queued', 'ok'], 'bad');
  const marks = await page.locator('.list li').evaluateAll((all) => all.map((li) => {
    const mark = li.querySelector('.mark');
    const style = getComputedStyle(mark);
    const drawn = (svg) => {
      const look = svg && getComputedStyle(svg);
      return Boolean(look && look.display !== 'none' && look.stroke !== style.backgroundColor);
    };
    return {
      state: li.dataset.s,
      border: `${style.borderTopStyle} ${parseFloat(style.borderTopWidth) > 0}`,
      gap: style.borderLeftColor !== style.borderRightColor,
      tick: drawn(mark.querySelector('.tick')),
      cross: drawn(mark.querySelector('.cross')),
    };
  }));
  const of = (state) => marks.find((mark) => mark.state === state);
  expect(of('queued').border).toBe('dashed true');
  expect(of('run')).toMatchObject({ border: 'solid true', gap: true, tick: false, cross: false });
  expect(of('ok')).toMatchObject({ gap: false, tick: true, cross: false });
  expect(of('bad')).toMatchObject({ gap: false, tick: false, cross: true });
  const borders = await page.locator('.cta, .cta-soft').evaluateAll((all) => all.map((cta) => {
    const style = getComputedStyle(cta);
    return style.borderTopStyle === 'solid' && parseFloat(style.borderTopWidth) >= 1;
  }));
  expect(borders).toEqual([true, true, true, true]);
});

test('the price table breaks no word at 320px, and its row titles have the full width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page);
  const { words, broken, narrow } = await page.evaluate(() => {
    const table = document.querySelector('.compare');
    const found = { words: 0, broken: [], narrow: [] };
    const walker = document.createTreeWalker(table.tBodies[0], NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // A line may end after a hyphen, a dash or a slash.
      for (const word of node.textContent.matchAll(/[^\s\-—/]+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        found.words += 1;
        if (new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size > 1) found.broken.push(word[0]);
      }
    }
    for (const title of table.querySelectorAll('tbody th')) if (title.offsetWidth < table.offsetWidth - 1) found.narrow.push(title.textContent);
    return found;
  });
  expect(words).toBeGreaterThan(80);
  expect(broken).toEqual([]);
  expect(narrow).toEqual([]);
});

test('only a main as wide as the window clips, so outlines and glows are whole', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const clipping = [];
  for (const url of PAGES) {
    await page.goto(url);
    const main = await page.locator('main').evaluate((element) => ({
      clips: getComputedStyle(element).overflowX !== 'visible',
      full: element.offsetWidth === document.documentElement.clientWidth,
    }));
    if (main.clips) clipping.push([url, main.full]);
  }
  expect(clipping).toEqual([['/', true]]);
});

test('the status legend has no row color, also for failed', async ({ page }) => {
  await open(page);
  const colors = await page.locator('.legend li').evaluateAll((all) => all.map((li) => [li.dataset.s, getComputedStyle(li).backgroundColor]));
  expect(colors).toEqual(['queued', 'run', 'ok', 'bad'].map((state) => [state, 'rgba(0, 0, 0, 0)']));
});

for (const colorScheme of ['light', 'dark']) {
  test(`forced colors (${colorScheme}) keep all text apart from what is behind it`, async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active', colorScheme });
    for (const url of PAGES) {
      await page.goto(url);
      const hidden = await page.evaluate(() => {
        const behind = (element) => {
          const color = getComputedStyle(element).backgroundColor;
          return /^rgba\(.*, 0\)$/.test(color) && element.parentElement ? behind(element.parentElement) : color;
        };
        return [...document.querySelectorAll('body *')]
          .filter((element) => element.checkVisibility() && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()))
          .filter((element) => getComputedStyle(element).color === behind(element)).map((element) => element.textContent);
      });
      expect(hidden, url).toEqual([]);
    }
    expect(await page.locator('.cta').first().evaluate((cta) => getComputedStyle(cta).borderTopColor !== getComputedStyle(document.body).backgroundColor)).toBe(true);
  });
}

test('the headline and text are read before the picture', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(() => Boolean(document.querySelector('h1')
    .compareDocumentPosition(document.querySelector('.demo')) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
});

test('headings have room above the text below them', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const gaps = await page.evaluate(() => [...document.querySelectorAll('h1, h2')]
    .filter((heading) => ['P', 'DL'].includes(heading.nextElementSibling?.tagName))
    .map((heading) => [heading.tagName, heading.nextElementSibling.getBoundingClientRect().top - heading.getBoundingClientRect().bottom]));
  expect(gaps.length).toBeGreaterThanOrEqual(2);
  for (const [tag, gap] of gaps) expect(gap, tag).toBeGreaterThanOrEqual(23.5);
});

test('the tests take a free port unless PORT names one', () => {
  const env = { ...process.env };
  delete env.PORT;
  const config = path.join(__dirname, '..', 'playwright.config.js');
  const url = execFileSync(process.execPath, ['-p', `require(${JSON.stringify(config)}).use.baseURL`], { env }).toString().trim();
  expect(url).toMatch(/^http:\/\/localhost:\d+$/);
  expect(url).not.toBe('http://localhost:4173');
});
