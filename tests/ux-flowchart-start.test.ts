import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { BuiltChart, BuiltNode, PageData } from '../skills/ux-flowchart/build.ts';
import { load, start } from '../skills/ux-flowchart/page.ts';

// The page as build.ts writes it, minus its scripts, which jsdom does not run: start() runs here instead, against the
// same dagre 0.8.5 the page loads from cdnjs, from node_modules so the tests stay offline.
const TEMPLATE = readFileSync(new URL('../skills/ux-flowchart/template.html', import.meta.url), 'utf8');
const dagre: unknown = createRequire(import.meta.url)('dagre');

const shots = (id: string): BuiltNode['img'] => ({
  'phone-light': `img/${id}-pl.webp`, 'phone-dark': `img/${id}-pd.webp`, 'desktop-light': `img/${id}-dl.webp`, 'desktop-dark': `img/${id}-dd.webp`,
});
const CHART: BuiltChart = {
  id: 'signin', title: 'Sign in', about: 'Made up.', clusters: { email: 'Email step' },
  nodes: [
    { id: 'open', label: 'Form', c: 'email', img: shots('open'), flow: 'signin' },
    { id: 'sent', label: 'Sent', note: 'to test@example.com', img: shots('sent'), flow: 'signin' },
    { id: 'hint', label: 'Hint', optional: true, img: { 'phone-light': 'img/hint-pl.webp' }, flow: 'signin' },
    { id: 'done', label: 'Done', img: shots('done'), flow: 'signin' },
  ],
  edges: [
    { from: 'open', to: 'sent', label: 'Send' }, { from: 'sent', to: 'hint', label: 'Wait' },
    { from: 'hint', to: 'done', label: 'Type the code' }, { from: 'sent', to: 'done', label: 'Skip' },
  ],
};
const DATA: PageData = {
  charts: [CHART], checks: { signin: ['saw it'] },
  views: [['phone-light', 'Phone light'], ['phone-dark', 'Phone dark'], ['desktop-light', 'Desktop light'], ['desktop-dark', 'Desktop dark']],
};
const IOS_DATA: PageData = {
  charts: [{ ...CHART, nodes: [{ id: 'open', label: 'Form', img: { 'ios-light': 'img/open-il.webp', 'ios-dark': 'img/open-id.webp' } }], edges: [] }],
  checks: {}, views: [['ios-light', 'iOS light'], ['ios-dark', 'iOS dark']], aspect: 2.1641,
};

function setGlobal(name: string, descriptor: PropertyDescriptor): void {
  Object.defineProperty(globalThis, name, { configurable: true, ...descriptor });
}

/** A fresh page with start() run on it. `stored` is the view kept from a last visit, and a `refused` storage throws on
 * every use, the way a private window can. */
function open(storage: 'kept' | 'refused' = 'kept', stored?: string, data: PageData = DATA): JSDOM {
  const dom = new JSDOM(TEMPLATE, { url: 'http://127.0.0.1/' });
  if (stored !== undefined) dom.window.localStorage.setItem('view', stored);
  useWindow(dom, storage);
  start(data);
  return dom;
}
/** Points the globals page.ts reads at a jsdom window. */
function useWindow(dom: JSDOM, storage: 'kept' | 'refused'): void {
  setGlobal('document', { value: dom.window.document, writable: true });
  setGlobal('Element', { value: dom.window.Element, writable: true });
  setGlobal('addEventListener', { value: dom.window.addEventListener.bind(dom.window), writable: true });
  setGlobal('dagre', { value: dagre, writable: true });
  setGlobal('localStorage', storage === 'kept'
    ? { value: dom.window.localStorage, writable: true }
    : { get: (): never => { throw new dom.window.DOMException('storage is off', 'SecurityError'); } });
}
function one(dom: JSDOM, selector: string): HTMLElement {
  const el = dom.window.document.querySelector<HTMLElement>(selector);
  assert.ok(el, `no ${selector}`);
  return el;
}
const all = (dom: JSDOM, selector: string): HTMLElement[] => [...dom.window.document.querySelectorAll<HTMLElement>(selector)];
const pressed = (dom: JSDOM): (string | undefined)[] =>
  all(dom, '#views button[aria-pressed="true"]').map((b) => b.dataset['v']);
const pick = (dom: JSDOM, view: string): void => { one(dom, `#views [data-v="${view}"]`).click(); };

void describe('load', () => {
  interface Loaded { dom: JSDOM; asked: string[] }
  /** A fresh page with load() run on it against `get` in place of fetch, and the urls it asked for. */
  async function loaded(get: () => Promise<Response>): Promise<Loaded> {
    const dom = new JSDOM(TEMPLATE, { url: 'http://127.0.0.1/' });
    useWindow(dom, 'kept');
    const asked: string[] = [];
    await load(async (url) => { asked.push(url); return get(); });
    return { dom, asked };
  }

  void it('draws the charts from data.json when it answers', async () => {
    const { dom, asked } = await loaded(() => Promise.resolve(new Response(JSON.stringify(DATA))));
    assert.deepEqual([asked, all(dom, '#views button').length], [['data.json'], 4]);
  });

  void it('says what data.json answered in place of the charts when it answers an error', async () => {
    const { dom } = await loaded(() => Promise.resolve(new Response('', { status: 404 })));
    assert.equal(one(dom, '#charts').textContent, 'The charts did not load: data.json answered 404.');
  });

  void it('says data.json holds no charts when it answers something else', async () => {
    const { dom } = await loaded(() => Promise.resolve(new Response(JSON.stringify({ charts: [] }))));
    assert.equal(one(dom, '#charts').textContent, 'The charts did not load: data.json holds no charts and views.');
  });

  void it('says data.json is not JSON when it answers a page in its place', async () => {
    const { dom } = await loaded(() => Promise.resolve(new Response('<html>')));
    assert.equal(one(dom, '#charts').textContent, 'The charts did not load: data.json is not JSON.');
  });

  void it('says the fetch failed in place of the charts when it cannot be made', async () => {
    const { dom } = await loaded(() => Promise.reject(new TypeError('Failed to fetch')));
    assert.equal(one(dom, '#charts').textContent,
      'The charts did not load: data.json could not be fetched (TypeError: Failed to fetch), as when the page is opened from disk.');
  });

});

void describe('start', () => {
  void it('opens at phone light with its button pressed', () => {
    assert.deepEqual(pressed(open()), ['phone-light']);
  });

  void it('opens at the view stored from the last visit', () => {
    assert.deepEqual(pressed(open('kept', 'desktop-dark')), ['desktop-dark']);
  });

  void it('presses the view clicked, and no other', () => {
    const dom = open();
    pick(dom, 'desktop-dark');
    assert.deepEqual(pressed(dom), ['desktop-dark']);
  });

  void it('stores the view clicked for the next visit', () => {
    const dom = open();
    pick(dom, 'desktop-dark');
    assert.equal(dom.window.localStorage.getItem('view'), 'desktop-dark');
  });

  void it("redraws the chart with the clicked view's screenshots, leaving out the screen it does not have", () => {
    const dom = open();
    pick(dom, 'desktop-dark');
    assert.deepEqual(all(dom, '.node img').map((i) => i.getAttribute('src')), ['img/open-dd.webp', 'img/sent-dd.webp', 'img/done-dd.webp']);
  });

  void it('keeps the chart sections when it redraws', () => {
    const dom = open();
    const section = one(dom, 'section.chart');
    pick(dom, 'phone-dark');
    assert.equal(one(dom, 'section.chart'), section);
  });

  void it('ignores a click between the view buttons', () => {
    const dom = open();
    one(dom, '#views').click();
    assert.equal(dom.window.localStorage.getItem('view'), null);
  });

  void it('ignores, without an error, a click whose target is not an element', () => {
    const dom = new JSDOM(TEMPLATE, { url: 'http://127.0.0.1/', virtualConsole: new VirtualConsole() });
    const errors: string[] = [];
    dom.window.addEventListener('error', (ev) => { errors.push(ev.message); });
    useWindow(dom, 'kept');
    start(DATA);
    const label = one(dom, '#views [data-v="desktop-dark"]').firstChild;
    assert.ok(label);
    label.dispatchEvent(new dom.window.Event('click', { bubbles: true }));
    assert.deepEqual([errors, pressed(dom)], [[], ['phone-light']]);
  });

  void it('links each chart from the contents', () => {
    assert.equal(one(open(), '#toc').innerHTML, '<a href="#signin">Sign in</a>');
  });

  void it('gives every screen of the view a position from dagre', () => {
    const styles = all(open(), '.node').map((n) => n.getAttribute('style') ?? '');
    assert.deepEqual(styles.map((s) => /^left:-?[\d.]+px;top:-?[\d.]+px;width:200px$/.test(s)), [true, true, true, true]);
  });

  void it('draws the cluster dagre placed, with its label', () => {
    assert.deepEqual(all(open(), '.cluster text').map((t) => t.textContent), ['Email step']);
  });

  void it("labels each of the view's arrows", () => {
    assert.deepEqual(all(open(), '.elabel').map((l) => l.textContent).sort(), ['Send', 'Skip', 'Type the code', 'Wait']);
  });

  void it('keeps both arrows between two screens, including one joined across a screen the view leaves out', () => {
    const dom = open();
    pick(dom, 'desktop-dark');
    assert.deepEqual(all(dom, '.elabel').map((l) => l.textContent).sort(), ['Send', 'Skip', 'Wait, then type the code']);
  });

  void it('colours the arrows that leave a screen with several ways on', () => {
    assert.deepEqual(all(open(), '.elabel.branch').map((l) => l.textContent).sort(), ['Skip', 'Wait']);
  });

  void it("fits the chart to the stage's width at Fit", () => {
    const dom = open();
    const canvas = one(dom, '.canvas');
    const [gw, gh] = [parseFloat(canvas.style.width), parseFloat(canvas.style.height)];
    Object.defineProperty(one(dom, '.stage'), 'clientWidth', { value: gw / 2 + 2 });
    dom.window.dispatchEvent(new dom.window.Event('resize'));
    const sizer = one(dom, '.sizer');
    assert.deepEqual([canvas.style.transform, sizer.style.width, sizer.style.height], ['scale(0.5)', `${String(gw / 2)}px`, `${String(gh / 2)}px`]);
  });

  void it('zooms in to 60 percent', () => {
    const dom = open();
    one(dom, '#zin').click();
    assert.deepEqual([one(dom, '#zval').textContent, one(dom, '.canvas').style.transform], ['60%', 'scale(0.6)']);
  });

  void it('zooms out to 40 percent', () => {
    const dom = open();
    one(dom, '#zout').click();
    assert.equal(one(dom, '#zval').textContent, '40%');
  });

  void it('goes back to Fit from a picked zoom', () => {
    const dom = open();
    one(dom, '#zin').click();
    one(dom, '#zfit').click();
    assert.equal(one(dom, '#zval').textContent, 'Fit');
  });

  void it('refits the charts when the window is resized at Fit', () => {
    const dom = open();
    one(dom, '#zval').textContent = 'stale';
    dom.window.dispatchEvent(new dom.window.Event('resize'));
    assert.equal(one(dom, '#zval').textContent, 'Fit');
  });

  void it('leaves a picked zoom alone when the window is resized', () => {
    const dom = open();
    one(dom, '#zin').click();
    one(dom, '#zval').textContent = 'stale';
    dom.window.dispatchEvent(new dom.window.Event('resize'));
    assert.equal(one(dom, '#zval').textContent, 'stale');
  });

  void it('opens at phone light when the browser refuses storage', () => {
    assert.deepEqual(pressed(open('refused')), ['phone-light']);
  });

  void it('still switches view when the browser refuses storage', () => {
    const dom = open('refused');
    pick(dom, 'phone-dark');
    assert.deepEqual(pressed(dom), ['phone-dark']);
  });

  void it("shows one button per view the run names, with the run's labels", () => {
    assert.deepEqual(all(open('kept', undefined, IOS_DATA), '#views button').map((b) => b.textContent), ['iOS light', 'iOS dark']);
  });

  void it("opens at the run's first view when the stored view is not among its views", () => {
    assert.deepEqual(pressed(open('kept', 'phone-light', IOS_DATA)), ['ios-light']);
  });

  void it("draws the screenshots of the run's view clicked", () => {
    const dom = open('kept', undefined, IOS_DATA);
    pick(dom, 'ios-dark');
    assert.deepEqual(all(dom, '.node img').map((i) => i.getAttribute('src')), ['img/open-id.webp']);
  });

  void it("lays each screen out at the run's ASPECT", () => {
    assert.equal(one(open('kept', undefined, IOS_DATA), '.canvas').style.height, '922px');
  });

  void it("draws each screen at the run's ASPECT", () => {
    const img = one(open('kept', undefined, IOS_DATA), '.node img');
    assert.deepEqual([img.getAttribute('width'), img.getAttribute('height')], ['380', '822']);
  });

  void it('draws a link in a checked line as the one element the line makes', () => {
    const dom = open('kept', undefined, { ...DATA, checks: { signin: ['covered by [#1](https://github.com/acme/x/pull/1) <b>on dev</b>'] } });
    const made = [...one(dom, '.checks li').querySelectorAll('*')]
      .map((el) => [el.tagName, el.getAttribute('href'), el.getAttribute('target'), el.getAttribute('rel'), el.textContent]);
    assert.deepEqual(made, [['A', 'https://github.com/acme/x/pull/1', '_blank', 'noopener noreferrer', '#1']]);
  });

  void it('names the element the page is missing', () => {
    const dom = new JSDOM(TEMPLATE.replace('id="views"', 'id="gone"'), { url: 'http://127.0.0.1/' });
    setGlobal('document', { value: dom.window.document, writable: true });
    assert.throws(() => { start(DATA); }, /the page has no #views/);
  });
});
