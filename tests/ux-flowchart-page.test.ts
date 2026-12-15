import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BuiltChart, BuiltNode, ChartEdge, Views } from '../skills/ux-flowchart/build.ts';
import {
  chartMarkup, checkLineHtml, edgePath, graphFor, layoutInput, nodeBox, outCounts, pickView, scaleFor, sectionHtml, tocLinks, viewButtons,
  zoomIn, zoomLabel, zoomOut, type Layout, type Placed,
} from '../skills/ux-flowchart/page.ts';

const chart = (nodes: BuiltNode[], edges: ChartEdge[] = [], clusters: Record<string, string> = {}): BuiltChart =>
  ({ id: 'main', title: 'Main', about: 'About', clusters, nodes, edges });
const shot = (id: string): BuiltNode => ({ id, label: id, img: { 'phone-light': `img/${id}.webp` } });
const place = (x: number, y: number, width: number, height: number): Placed => ({ x, y, width, height });
const layout = (parts: Partial<Layout> = {}): Layout =>
  ({ width: 400, height: 300, clusters: new Map(), nodes: new Map(), edges: [], ...parts });

const IOS: Views = [['ios-light', 'iOS light'], ['ios-dark', 'iOS dark']];

void describe('pickView', () => {
  void it('opens at the view stored from the last visit', () => {
    assert.equal(pickView('ios-dark', IOS), 'ios-dark');
  });

  void it("opens at the run's first view when the stored one is not among its views", () => {
    assert.equal(pickView('phone-light', IOS), 'ios-light');
  });
});

void describe('viewButtons', () => {
  void it('gives each view a button with its label, pressing the current one', () => {
    assert.equal(viewButtons('ios-dark', IOS),
      '<button type="button" data-v="ios-light" aria-pressed="false">iOS light</button><button type="button" data-v="ios-dark" aria-pressed="true">iOS dark</button>');
  });

  void it("escapes a view's id and label", () => {
    assert.equal(viewButtons('x', [['a"b', 'A & <B>']]), '<button type="button" data-v="a&quot;b" aria-pressed="false">A &amp; &lt;B&gt;</button>');
  });
});

void describe('tocLinks', () => {
  void it("links each chart's section by its id, with the title escaped", () => {
    assert.equal(tocLinks([{ ...chart([]), title: 'A & B' }]), '<a href="#main">A &amp; B</a>');
  });
});

void describe('graphFor', () => {
  const hint: BuiltNode = { id: 'hint', label: 'Hint', img: {}, optional: true };

  void it('leaves out an optional screen with no screenshot at the view', () => {
    const { nodes } = graphFor(chart([shot('a'), hint, shot('b')]), 'phone-light');
    assert.deepEqual(nodes.map((nd) => nd.id), ['a', 'b']);
  });

  void it('keeps an optional screen that has its screenshot', () => {
    const { nodes } = graphFor(chart([{ ...hint, img: { 'phone-light': 'img/hint.webp' } }]), 'phone-light');
    assert.deepEqual(nodes.map((nd) => nd.id), ['hint']);
  });

  void it('keeps a screen not marked optional though it has no screenshot', () => {
    const { nodes } = graphFor(chart([{ id: 'gone', label: 'Gone', img: {} }]), 'phone-light');
    assert.deepEqual(nodes.map((nd) => nd.id), ['gone']);
  });

  void it('joins the arrows across a left-out screen, naming both interactions', () => {
    const edges = [{ from: 'a', to: 'hint', label: 'Wait' }, { from: 'hint', to: 'b', label: 'Type a code' }];
    assert.deepEqual(graphFor(chart([shot('a'), hint, shot('b')], edges), 'phone-light').edges,
      [{ from: 'a', to: 'b', label: 'Wait, then type a code' }]);
  });

  void it('names the interaction once when both arrows name the same one', () => {
    const edges = [{ from: 'a', to: 'hint', label: 'Next' }, { from: 'hint', to: 'b', label: 'Next' }];
    assert.deepEqual(graphFor(chart([shot('a'), hint, shot('b')], edges), 'phone-light').edges, [{ from: 'a', to: 'b', label: 'Next' }]);
  });

  void it('drops an arrow into a left-out screen that has no way on', () => {
    assert.deepEqual(graphFor(chart([shot('a'), hint], [{ from: 'a', to: 'hint', label: 'Wait' }]), 'phone-light').edges, []);
  });

  void it('joins the arrows across two left-out screens in a row, naming each interaction', () => {
    const edges = [{ from: 'a', to: 'hint', label: 'Wait' }, { from: 'hint', to: 'tip', label: 'Close' }, { from: 'tip', to: 'b', label: 'Send' }];
    assert.deepEqual(graphFor(chart([shot('a'), hint, { ...hint, id: 'tip' }, shot('b')], edges), 'phone-light').edges,
      [{ from: 'a', to: 'b', label: 'Wait, then close, then send' }]);
  });

  void it('joins a screen to the next only by the fewest left-out screens when they form a loop', () => {
    const edges = [
      { from: 'a', to: 'hint', label: 'Open Hint' }, { from: 'hint', to: 'tip', label: 'Open Tip' },
      { from: 'tip', to: 'hint', label: 'Open Hint' }, { from: 'tip', to: 'b', label: 'Go home' }, { from: 'hint', to: 'b', label: 'Leave' },
    ];
    assert.deepEqual(graphFor(chart([shot('a'), hint, { ...hint, id: 'tip' }, shot('b')], edges), 'phone-light').edges,
      [{ from: 'a', to: 'b', label: 'Open Hint, then leave' }]);
  });

  void it('keeps each interaction out of a left-out screen that leads to the same screen', () => {
    const edges = [{ from: 'a', to: 'hint', label: 'Wait' }, { from: 'hint', to: 'b', label: 'Close' }, { from: 'hint', to: 'b', label: 'Skip' }];
    assert.deepEqual(graphFor(chart([shot('a'), hint, shot('b')], edges), 'phone-light').edges,
      [{ from: 'a', to: 'b', label: 'Wait, then close' }, { from: 'a', to: 'b', label: 'Wait, then skip' }]);
  });

  void it('keeps each interaction into a left-out screen that leads on to the same screen', () => {
    const edges = [{ from: 'a', to: 'hint', label: 'Wait' }, { from: 'a', to: 'hint', label: 'Tap' }, { from: 'hint', to: 'b', label: 'Close' }];
    assert.deepEqual(graphFor(chart([shot('a'), hint, shot('b')], edges), 'phone-light').edges,
      [{ from: 'a', to: 'b', label: 'Wait, then close' }, { from: 'a', to: 'b', label: 'Tap, then close' }]);
  });

  void it('draws a joined arrow once when two ways across left-out screens name the same interactions', () => {
    const edges = [
      { from: 'a', to: 'hint', label: 'Wait' }, { from: 'a', to: 'tip', label: 'Wait' },
      { from: 'hint', to: 'b', label: 'Close' }, { from: 'tip', to: 'b', label: 'Close' },
    ];
    assert.deepEqual(graphFor(chart([shot('a'), hint, { ...hint, id: 'tip' }, shot('b')], edges), 'phone-light').edges,
      [{ from: 'a', to: 'b', label: 'Wait, then close' }]);
  });

  void it('draws one arrow across left-out screens that all lead to each other', () => {
    const ids = Array.from({ length: 20 }, (_, i) => `o${String(i)}`);
    const edges = [
      { from: 'a', to: 'o0', label: 'Open' }, { from: 'o19', to: 'b', label: 'Leave' },
      ...ids.flatMap((from) => ids.filter((to) => to !== from).map((to) => ({ from, to, label: `Open ${to}` }))),
    ];
    const nodes = [shot('a'), ...ids.map((id) => ({ ...hint, id })), shot('b')];
    assert.deepEqual(graphFor(chart(nodes, edges), 'phone-light').edges, [{ from: 'a', to: 'b', label: 'Open, then open o19, then leave' }]);
  });

  void it('joins nothing across a screen the chart does not have', () => {
    const edges = [{ from: 'a', to: 'typo', label: 'Go' }, { from: 'typo', to: 'b', label: 'Next' }];
    assert.deepEqual(graphFor(chart([shot('a'), shot('b')], edges), 'phone-light').edges, []);
  });

  void it('drops an arrow to a screen the chart does not have', () => {
    assert.deepEqual(graphFor(chart([shot('a')], [{ from: 'a', to: 'typo', label: 'Go' }]), 'phone-light').edges, []);
  });
});

void describe('nodeBox', () => {
  void it('sizes a phone screen 200 wide at the 390x844 shape, with 40 for its caption', () => {
    assert.deepEqual(nodeBox('phone-dark'), { width: 200, imgHeight: 433, height: 473 });
  });

  void it('sizes a desktop screen 380 wide at the 1280x800 shape, with 40 for its caption', () => {
    assert.deepEqual(nodeBox('desktop-light'), { width: 380, imgHeight: 238, height: 278 });
  });

  void it('sizes a screen at a view not named phone 380 wide at ASPECT', () => {
    assert.deepEqual(nodeBox('ios-light', 2.1641), { width: 380, imgHeight: 822, height: 862 });
  });

  void it('keeps a phone screen at the 390x844 shape whatever ASPECT is', () => {
    assert.deepEqual(nodeBox('phone-dark', 1), { width: 200, imgHeight: 433, height: 473 });
  });
});

void describe('outCounts', () => {
  void it('counts the arrows leaving each screen', () => {
    const edges = [{ from: 'a', to: 'b', label: '' }, { from: 'a', to: 'c', label: '' }, { from: 'b', to: 'c', label: '' }];
    assert.deepEqual([...outCounts(edges)], [['a', 2], ['b', 1]]);
  });
});

void describe('layoutInput', () => {
  const nodes: BuiltNode[] = [{ id: 'a', label: 'A', img: {}, c: 'email' }, { id: 'b', label: 'B', img: {}, note: 'to x' }];

  void it('names each cluster c:<key> with its label', () => {
    assert.deepEqual(layoutInput(chart(nodes, [], { email: 'Email step' }), 'phone-light', { nodes, edges: [] }).clusters, [['c:email', 'Email step']]);
  });

  void it('puts a screen in its cluster, and a screen with no cluster in none', () => {
    const input = layoutInput(chart(nodes), 'phone-light', { nodes, edges: [] });
    assert.deepEqual(input.nodes.map((nd) => nd.parent), ['c:email', undefined]);
  });

  void it('makes room for a note under the caption', () => {
    const input = layoutInput(chart(nodes), 'phone-light', { nodes, edges: [] });
    assert.deepEqual(input.nodes.map((nd) => nd.height), [473, 489]);
  });

  void it("sizes each screen at the run's ASPECT", () => {
    const input = layoutInput(chart(nodes), 'ios-light', { nodes, edges: [] }, 2.1641);
    assert.deepEqual(input.nodes.map((nd) => [nd.width, nd.height]), [[380, 862], [380, 878]]);
  });

  void it("sizes an arrow's label box from its text", () => {
    const edges = [{ from: 'a', to: 'b', label: 'Press Escape' }];
    assert.deepEqual(layoutInput(chart(nodes, edges), 'phone-light', { nodes, edges }).edges, [{ from: 'a', to: 'b', label: 'Press Escape', width: 99.19999999999999, height: 24 }]);
  });
});

void describe('edgePath', () => {
  void it('draws two points as a straight line', () => {
    assert.equal(edgePath([{ x: 0, y: 0 }, { x: 10, y: 20 }]), 'M0,0 L10,20');
  });

  void it('curves through each bend towards the midpoint of the next leg', () => {
    assert.equal(edgePath([{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 40 }]), 'M0,0 Q10,20 20,30 L30,40');
  });
});

void describe('chartMarkup', () => {
  const a = shot('a');
  const yes = { from: 'a', to: 'b', label: 'Yes' };
  const edgesFromA = [yes, { from: 'a', to: 'c', label: 'No' }];
  const branching = { nodes: [a], edges: edgesFromA };
  const placedOf = (e: ChartEdge): Layout['edges'][number] => ({ from: e.from, label: e.label, points: [{ x: 0, y: 0 }, { x: 0, y: 10 }], x: 5, y: 6 });
  const placedEdges = edgesFromA.map(placedOf);

  void it('sizes the canvas to the layout', () => {
    assert.ok(chartMarkup(chart([a]), 'phone-light', { nodes: [], edges: [] }, layout()).startsWith('<div class="sizer"><div class="canvas" style="width:400px;height:300px">'));
  });

  void it('draws a placed cluster with its label', () => {
    const markup = chartMarkup(chart([a], [], { email: 'Email step' }), 'phone-light', { nodes: [], edges: [] },
      layout({ clusters: new Map([['email', place(100, 100, 50, 40)]]) }));
    assert.ok(markup.includes('<g class="cluster"><rect x="61" y="46" width="78" height="88" rx="14"/><text x="75" y="68">Email step</text></g>'));
  });

  void it('leaves out a cluster dagre gave no width', () => {
    const markup = chartMarkup(chart([a], [], { email: 'Email step' }), 'phone-light', { nodes: [], edges: [] },
      layout({ clusters: new Map([['email', place(0, 0, 0, 0)]]) }));
    assert.equal(markup.includes('class="cluster"'), false);
  });

  void it('draws an arrow from a screen with several ways on in the branch color', () => {
    const markup = chartMarkup(chart([a]), 'phone-light', branching, layout({ edges: placedEdges }));
    assert.ok(markup.includes('<g class="edge branch"><path d="M0,0 L0,10" marker-end="url(#ahb-main)"/></g>'));
  });

  void it('draws an arrow from a screen with one way on in the plain color', () => {
    const markup = chartMarkup(chart([a]), 'phone-light', { nodes: [a], edges: [yes] }, layout({ edges: [placedOf(yes)] }));
    assert.ok(markup.includes('<g class="edge"><path d="M0,0 L0,10" marker-end="url(#ah-main)"/></g>'));
  });

  void it("places each arrow's label where dagre put it", () => {
    const markup = chartMarkup(chart([a]), 'phone-light', branching, layout({ edges: placedEdges }));
    assert.ok(markup.includes('<div class="elabel branch" style="left:5px;top:6px">Yes</div>'));
  });

  void it('marks a screen with several ways on', () => {
    const markup = chartMarkup(chart([a]), 'phone-light', branching, layout({ nodes: new Map([['a', place(200, 300, 200, 473)]]) }));
    assert.ok(markup.includes('<span class="split">2 ways on</span>'));
  });

  void it("places a screen's box centred where dagre put it", () => {
    const markup = chartMarkup(chart([a]), 'phone-light', { nodes: [a], edges: [] }, layout({ nodes: new Map([['a', place(200, 300, 200, 473)]]) }));
    assert.ok(markup.includes('<div class="node" style="left:100px;top:63.5px;width:200px"><div class="cap"><span>a</span></div>'));
  });

  void it("shows a screen's screenshot, linked full size", () => {
    const markup = chartMarkup(chart([a]), 'phone-light', { nodes: [a], edges: [] }, layout({ nodes: new Map([['a', place(200, 300, 200, 473)]]) }));
    assert.ok(markup.includes('<a href="img/a.webp" target="_blank" rel="noopener"><img src="img/a.webp" alt="a, phone light" width="200" height="433" loading="lazy"></a>'));
  });

  void it("draws a screenshot at the run's ASPECT", () => {
    const ios: BuiltNode = { id: 'a', label: 'a', img: { 'ios-light': 'img/a.webp' } };
    const markup = chartMarkup(chart([ios]), 'ios-light', { nodes: [ios], edges: [] }, layout({ nodes: new Map([['a', place(200, 300, 380, 862)]]) }), 2.1641);
    assert.ok(markup.includes('alt="a, ios light" width="380" height="822"'));
  });

  void it('says a screen with no screenshot at the view was not reached', () => {
    const markup = chartMarkup(chart([a]), 'desktop-dark', { nodes: [a], edges: [] }, layout({ nodes: new Map([['a', place(200, 300, 380, 278)]]) }));
    assert.ok(markup.includes('<div class="miss" style="height:238px">Not reached at this view</div>'));
  });

  void it("shows a screen's note under its caption", () => {
    const noted = { ...a, note: 'to test@example.com' };
    const markup = chartMarkup(chart([noted]), 'phone-light', { nodes: [noted], edges: [] }, layout({ nodes: new Map([['a', place(200, 300, 200, 489)]]) }));
    assert.ok(markup.includes('</div><div class="note">to test@example.com</div><a '));
  });

  void it('leaves out a screen dagre did not place', () => {
    assert.equal(chartMarkup(chart([a]), 'phone-light', { nodes: [a], edges: [] }, layout()).includes('class="node"'), false);
  });
});

void describe('sectionHtml', () => {
  const nodes: BuiltNode[] = [{ ...shot('a'), flow: 'start' }, { ...shot('b'), flow: 'start' }, shot('c'), { ...shot('d'), flow: 'code' }];

  void it("lists what the run checked in each of the chart's flows, once per flow", () => {
    const html = sectionHtml(chart(nodes), { start: ['saw it'], code: ['sent <it>'] });
    assert.ok(html.includes('<details class="checks"><summary>What the run checked</summary><h3>start</h3><ul><li>saw it</li></ul><h3>code</h3><ul><li>sent &lt;it&gt;</li></ul></details>'));
  });

  void it('leaves out a flow the run logged no checks for', () => {
    assert.ok(sectionHtml(chart(nodes), { code: ['sent'] }).includes('<summary>What the run checked</summary><h3>code</h3>'));
  });

  void it('has no checks list when the run logged none for its flows', () => {
    assert.equal(sectionHtml(chart(nodes), { other: ['x'] }).includes('<details'), false);
  });

  void it('holds a stage for the canvas, named after the chart', () => {
    assert.ok(sectionHtml(chart([]), {}).includes('<div class="stage" data-chart="main" tabindex="0" aria-label="Main flowchart"></div>'));
  });
});

void describe('checkLineHtml', () => {
  const link = (url: string, text: string): string => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;

  void it('draws a markdown link, keeping the text around it', () => {
    assert.equal(checkLineHtml('covered by [web-app#12](https://github.com/acme/web-app/pull/12) on dev'),
      `covered by ${link('https://github.com/acme/web-app/pull/12', 'web-app#12')} on dev`);
  });

  void it('draws each link in a line', () => {
    assert.equal(checkLineHtml('[a](https://x.test/1) and [b](https://x.test/2)'), `${link('https://x.test/1', 'a')} and ${link('https://x.test/2', 'b')}`);
  });

  void it('escapes markup outside a link', () => {
    assert.equal(checkLineHtml('<script>x</script> [a](https://x.test/)'), `&lt;script&gt;x&lt;/script&gt; ${link('https://x.test/', 'a')}`);
  });

  void it("escapes markup in a link's text", () => {
    assert.equal(checkLineHtml('[<b>x</b>](https://x.test/)'), link('https://x.test/', '&lt;b&gt;x&lt;/b&gt;'));
  });

  void it("escapes an & in a link's URL", () => {
    assert.equal(checkLineHtml('[a](https://x.test/?a=1&b=2)'), link('https://x.test/?a=1&amp;b=2', 'a'));
  });

  void it('leaves a javascript: link as text', () => {
    assert.equal(checkLineHtml('[x](javascript:alert%281%29)'), '[x](javascript:alert%281%29)');
  });

  void it('leaves an http: link as text', () => {
    assert.equal(checkLineHtml('[x](http://x.test/)'), '[x](http://x.test/)');
  });

  void it('leaves a link whose URL holds a quote as escaped text', () => {
    assert.equal(checkLineHtml('[x](https://x.test/"onmouseover="a)'), '[x](https://x.test/&quot;onmouseover=&quot;a)');
  });

  void it('escapes a line with no link as before', () => {
    assert.equal(checkLineHtml('status == 200 & <ok>'), 'status == 200 &amp; &lt;ok&gt;');
  });

  void it('leaves brackets with no URL as text', () => {
    assert.equal(checkLineHtml('[x] then (y)'), '[x] then (y)');
  });
});

void describe('zoom', () => {
  void it('zooms in from Fit to 60 percent', () => {
    assert.equal(zoomIn(null), 0.6);
  });

  void it('zooms in no further than 150 percent', () => {
    assert.equal(zoomIn(1.45), 1.5);
  });

  void it('zooms out from Fit to 40 percent', () => {
    assert.equal(zoomOut(null), 0.4);
  });

  void it('zooms out no further than 20 percent', () => {
    assert.equal(zoomOut(0.25), 0.2);
  });

  void it('draws at the zoom picked', () => {
    assert.equal(scaleFor(0.8, 500, 1000), 0.8);
  });

  void it("fits a wide chart to the stage's width at Fit", () => {
    assert.equal(scaleFor(null, 502, 1000), 0.5);
  });

  void it('draws a narrow chart no larger than full size at Fit', () => {
    assert.equal(scaleFor(null, 2002, 1000), 1);
  });

  void it('labels Fit as Fit', () => {
    assert.equal(zoomLabel(null), 'Fit');
  });

  void it('labels a zoom as a whole percentage', () => {
    assert.equal(zoomLabel(0.6000000000000001), '60%');
  });
});
