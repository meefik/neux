import { suite, test, before, after } from "node:test";
import { equal, deepEqual, ok, throws } from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { JSDOM } from "jsdom";
import {
  render,
  type ElementConfig,
  type ElementLifecycle,
  type NodeConfigList,
} from "./render";
import { signal } from "./signal";

const tick = () => wait(0);

/** Lifecycle handlers that count `mounted` and `removed` calls. */
function lifecycle() {
  const count = { mounted: 0, removed: 0 };
  const on = {
    mounted() {
      count.mounted++;
    },
    removed() {
      count.removed++;
    },
  };
  return { count, on };
}

/** An `updated` handler that collects event details. */
function updates() {
  const details: Array<{
    property: string;
    oldValue?: unknown;
    newValue?: unknown;
  }> = [];
  const on = {
    updated(e: CustomEvent<(typeof details)[number]>) {
      details.push(e.detail);
    },
  };
  return { details, on };
}

/** Lifecycle handlers that log `name` on `mounted` and `-name` on `removed`. */
function logger(log: string[], name: string) {
  return {
    mounted() {
      log.push(name);
    },
    removed() {
      log.push(`-${name}`);
    },
  };
}

suite("render", async () => {
  let domWindow: typeof window;
  let body: HTMLElement;

  /** Re-runs all bindings of `el`, or only those with the given property paths. */
  const refresh = (el: Element, detail?: string | string[]) =>
    el.dispatchEvent(new domWindow.CustomEvent("refresh", { detail }));

  before(() => {
    const dom = new JSDOM("", {
      url: "http://localhost",
      contentType: "text/html",
    });
    domWindow = dom.window as unknown as typeof window;
    global.window = domWindow;
    body = domWindow.document.body;
  });

  after(async () => {
    await tick();
    (globalThis as Record<string, unknown>).window = undefined;
  });

  await test("renders primitives, existing nodes, and nullish configs", () => {
    const text = render("Hello");
    equal(text.nodeType, domWindow.Node.TEXT_NODE, "string is a text node");
    equal(text.textContent, "Hello");

    const num = render(5);
    equal(num.nodeType, domWindow.Node.TEXT_NODE, "number is a text node");
    equal(num.textContent, "5");

    const node = domWindow.document.createTextNode("pass");
    equal(render(node), node, "existing node is returned as is");

    for (const value of [true, false, null, undefined]) {
      equal(render(value), null, `${value} renders nothing`);
    }
  });

  await test("sets properties: tag, id, classes, attributes, dataset, style, textContent", () => {
    const el = render<HTMLElement>({
      tagName: "p",
      id: "my-id",
      className: ["my-class1", "my-class2"],
      attributes: { for: "my-input" },
      dataset: { id: "123" },
      style: { color: "red", "background-color": "blue" },
      textContent: "Hello World",
    });

    equal(el.tagName, "P");
    equal(el.id, "my-id");
    equal(el.className, "my-class1 my-class2");
    equal(el.getAttribute("for"), "my-input");
    equal(el.dataset.id, "123");
    equal(el.style.color, "red");
    equal(el.style.backgroundColor, "blue");
    equal(el.textContent, "Hello World");
  });

  await test("sets className from arrays and single entries, skipping empty ones", () => {
    const el = render<HTMLElement>({
      children: [
        { className: ["a", "b", "c"] },
        { className: "d e f" },
        { className: ["a b", false, true, null, undefined, "", 0, "c"] },
        { className: 0 },
        { className: () => 7 },
        { className: " a   b " },
        ...[false, true, null, "", () => undefined].map((className) => ({
          className,
        })),
      ],
    });
    const classes = Array.from(el.children, (c) => c.getAttribute("class"));
    deepEqual(classes, [
      "a b c",
      "d e f",
      "a b 0 c",
      "0",
      "7",
      "a b",
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  await test("infers the namespace from the tag, or takes an explicit one", () => {
    const xhtml = "http://www.w3.org/1999/xhtml";
    const svg = "http://www.w3.org/2000/svg";
    const el = render<HTMLElement>({
      children: [
        { tagName: "svg", children: [{ tagName: "path" }] },
        {
          tagName: "math",
          children: [{ tagName: "msup", children: [{ tagName: "mi" }] }],
        },
        { tagName: "svg", namespaceURI: xhtml },
        { tagName: "g", namespaceURI: svg, children: [{ tagName: "path" }] },
        {
          tagName: "svg",
          children: [
            {
              tagName: "foreignObject",
              children: [
                { tagName: "div", children: [{ tagName: "span" }] },
                { tagName: "svg", children: [{ tagName: "path" }] },
              ],
            },
          ],
        },
      ],
    });
    const [icon, math, fallback, group, canvas] = Array.from(el.children);
    const [fo] = Array.from(canvas.children);

    equal(el.namespaceURI, xhtml);
    equal(icon.namespaceURI, svg);
    equal(icon.children[0].namespaceURI, svg, "path inherits");
    equal(math.namespaceURI, "http://www.w3.org/1998/Math/MathML");
    equal(
      math.children[0].children[0].namespaceURI,
      math.namespaceURI,
      "nested MathML inherits",
    );
    equal(
      fallback.namespaceURI,
      svg,
      "explicit XHTML falls back to tag detection",
    );
    equal(group.namespaceURI, svg, "explicit namespace is applied");
    equal(group.children[0].namespaceURI, svg, "children inherit it");

    equal(fo.namespaceURI, svg, "foreignObject itself is SVG");
    equal(fo.children[0].namespaceURI, xhtml, "its children are HTML");
    equal(fo.children[0].children[0].namespaceURI, xhtml, "and descendants");
    equal(fo.children[1].namespaceURI, svg, "a nested svg is SVG again");
    equal(fo.children[1].children[0].namespaceURI, svg, "with SVG children");
  });

  await test("use: parses tag selector, HTML markup, or reuses element", () => {
    const el1 = render<HTMLElement>({ use: "p#id1.cls1.cls2" });
    equal(el1.tagName, "P");
    equal(el1.id, "id1");
    equal(el1.className, "cls1 cls2");
    equal(
      render<HTMLElement>({ use: " span " }).localName,
      "span",
      "selector whitespace is ignored",
    );
    equal(
      render<HTMLElement>({ use: "p#a:1.md:flex.w-1/2" }).outerHTML,
      '<p id="a:1" class="md:flex w-1/2"></p>',
      "other characters do not make it markup",
    );
    equal(
      render<HTMLElement>({ use: "plain text" }).outerHTML,
      "<div></div>",
      "markup without an element",
    );

    const el2 = render<HTMLElement>({
      use: "<span></span>",
      className: "cls1",
    });
    equal(el2.tagName, "SPAN");
    equal(el2.className, "cls1");

    const span = domWindow.document.createElement("span");
    equal(render({ use: span }), span, "reuses the same element");

    class MyEl extends domWindow.HTMLElement {}
    domWindow.customElements.define("my-el", MyEl);
    const el4 = render<HTMLElement>({ use: "my-el#el4-id.el4-cls" });
    equal(el4.tagName, "MY-EL", "creates a registered custom element");
    equal(el4.id, "el4-id");
    equal(el4.className, "el4-cls");

    const el5 = render<HTMLElement>({
      use: "\n  <svg viewBox='0 0 1 1'><circle/></svg>\n",
    });
    equal(el5.tagName.toLowerCase(), "svg", "markup whitespace is ignored");
    equal(el5.getAttribute("viewBox"), "0 0 1 1");

    const row = render<HTMLElement>({ use: "<tr><td>1</td></tr>" });
    equal(row.tagName, "TR", "markup that needs a specific parent is kept");
    equal(row.firstElementChild?.tagName, "TD");
    equal(row.parentNode, null, "parsed markup has no leftover parent");
    equal(
      row.ownerDocument,
      domWindow.document,
      "belongs to the main document",
    );
  });

  await test("reports an error from a binding instead of swallowing it", () => {
    const errors: unknown[] = [];
    const g = globalThis as { reportError?: (e: unknown) => void };
    const prev = g.reportError;
    g.reportError = (e) => errors.push(e);
    try {
      // `list` is a read-only property: assigning it throws in strict mode.
      const el = render<HTMLElement>({
        tagName: "input",
        list: () => "x",
        id: "ok",
      });
      equal(errors.length, 1, "the failed assignment was reported");
      equal(el.id, "ok", "other bindings still applied");
    } finally {
      g.reportError = prev;
    }
  });

  await test("a dropped child binding does not re-run against state it no longer fits", async () => {
    const errors: unknown[] = [];
    const g = globalThis as { reportError?: (e: unknown) => void };
    const prev = g.reportError;
    g.reportError = (e) => errors.push(e);
    try {
      // A refresh re-runs the `children` binding, which must still run first.
      for (const refreshed of [false, true]) {
        const state = signal<{
          ids: number[];
          byId: Record<number, { name: string }>;
        }>({
          ids: [1, 2],
          byId: { 1: { name: "a" }, 2: { name: "b" } },
        });
        const ul = render<HTMLElement>({
          tagName: "ul",
          children: () =>
            state.ids.map((id) => ({
              tagName: "li",
              textContent: () => state.byId[id].name,
            })),
        });
        if (refreshed) refresh(ul);
        delete state.byId[2];
        state.ids = [1];
        await tick();

        deepEqual(
          errors,
          [],
          `the dropped child did not read the deleted entity (refreshed: ${refreshed})`,
        );
        equal(ul.innerHTML, "<li>a</li>");
      }
    } finally {
      g.reportError = prev;
    }
  });

  await test("a children rebuild that throws releases the nodes it built", async () => {
    const state = signal({ show: false, n: 0 });
    const runs = { sibling: 0, failed: 0 };
    const errors: unknown[] = [];
    const g = globalThis as { reportError?: (e: unknown) => void };
    const prev = g.reportError;
    g.reportError = (e) => errors.push(e);
    try {
      const el = render<HTMLElement>({
        children: () =>
          state.show
            ? [
                {
                  tagName: "b",
                  textContent: () => (runs.sibling++, `${state.n}`),
                },
                {
                  tagName: "i",
                  title: () => (runs.failed++, `${state.n}`),
                  textContent: () => {
                    throw new Error("boom");
                  },
                },
              ]
            : [],
      });
      state.show = true;
      await tick();
      equal(errors.length, 1, "the error is reported");
      equal(el.innerHTML, "", "the DOM is left as is");

      state.n++;
      await tick();
      deepEqual(
        runs,
        { sibling: 1, failed: 1 },
        "bindings built before the error do not re-run",
      );
    } finally {
      g.reportError = prev;
    }
  });

  await test("a render that throws releases the nodes it built", async () => {
    const state = signal({ n: 0 });
    let runs = 0;
    let mounted = 0;
    const child = {
      textContent: () => (runs++, `${state.n}`),
      on: { mounted: () => mounted++ },
    };
    const title = () => {
      throw new Error("boom");
    };
    const before = body.childNodes.length;

    throws(() => render({ children: [child], title }, body), /boom/);
    throws(() => render([child, { title }], body), /boom/);
    throws(() => render({ children: [child] }, "#"), { name: "SyntaxError" });
    // A document that already has a root element rejects another one.
    const full = domWindow.document as unknown as Element;
    throws(() => render({ children: [child] }, full), {
      name: "HierarchyRequestError",
    });
    state.n++;
    await tick();

    equal(runs, 3, "each child ran once and does not re-run");
    equal(mounted, 0, "no child is mounted");
    equal(body.childNodes.length, before, "nothing is inserted");
  });

  await test("a supplied node equal to an existing child is not released", async () => {
    const state = signal({ n: 0, useShared: false });
    // Distinguishable only through the reactive `n`, so at first it equals the child.
    const shared = render<HTMLElement>({
      tagName: "b",
      textContent: () => `v${state.n}`,
    });
    const lifecycleEvents = lifecycle();
    const host = render<HTMLElement>({
      children: () =>
        state.useShared
          ? [shared]
          : [{ tagName: "b", textContent: "v0", on: lifecycleEvents.on }],
    });
    const original = host.firstChild;

    state.useShared = true;
    await tick();
    equal(
      host.firstChild,
      original,
      "the equal child is kept, as for any equal sibling",
    );
    equal(lifecycleEvents.count.removed, 0, "and it is not removed");

    state.n = 1;
    await tick();
    equal(shared.textContent, "v1", "the supplied node keeps its bindings");
  });

  await test("a supplied node that differs from the existing child is inserted", async () => {
    const state = signal({ n: 0, useShared: false });
    const shared = render<HTMLElement>({
      tagName: "b",
      dataset: { id: "shared" },
      textContent: () => `v${state.n}`,
    });
    const host = render<HTMLElement>({
      children: () =>
        state.useShared ? [shared] : [{ tagName: "b", textContent: "v0" }],
    });

    state.useShared = true;
    await tick();
    equal(
      host.firstChild,
      shared,
      "a distinguishing attribute makes it a different node",
    );
    state.n = 1;
    await tick();
    equal(host.textContent, "v1", "and it stays live in the DOM");
  });

  await test("an equal child that Neux did not build is replaced", async () => {
    const state = signal({ title: "a" });
    let clicks = 0;
    const button = {
      tagName: "button",
      title: () => state.title,
      on: { click: () => clicks++ },
    };
    const markup = '<button title="a"></button>';
    const same = render<HTMLElement>({
      use: `<div>${markup}</div>`,
      children: [button],
    });
    const moved = render<HTMLElement>({
      use: `<div>${markup}<i></i></div>`,
      children: [{ use: "i" }, button],
    });

    same.querySelector("button")!.click();
    moved.querySelector("button")!.click();
    state.title = "b";
    await tick();

    equal(clicks, 2, "the handlers are attached");
    equal(same.innerHTML, '<button title="b"></button>');
    equal(moved.innerHTML, '<i></i><button title="b"></button>');
  });

  await test("an existing child reused by identity is not taken by an equal sibling", async () => {
    const text = domWindow.document.createTextNode("a");
    const b = render<HTMLElement>({ tagName: "b", textContent: "x" });
    const state = signal({ list: [text, b] as NodeConfigList });
    const host = render<HTMLElement>({ children: () => state.list });

    state.list = ["a", text, { tagName: "b", textContent: "x" }, b];
    await tick();
    equal(host.childNodes.length, 4, "no node is lost");
    equal(host.childNodes[1], text, "the reused text node keeps its slot");
    equal(host.childNodes[3], b, "the reused element keeps its slot");
    equal(host.innerHTML, "aa<b>x</b><b>x</b>");

    // An equal sibling at the start or end must not stand in for a reused node.
    state.list = [text, "a"];
    await tick();
    equal(host.firstChild, text, "kept at the start");
    state.list = ["a", text];
    await tick();
    equal(host.lastChild, text, "kept at the end");
    equal(host.childNodes.length, 2);
  });

  await test("matches reordered children without comparing every pair", async () => {
    const N = 100;
    const state = signal({ ids: Array.from({ length: N }, (_, i) => i) });
    const ul = render<HTMLElement>({
      tagName: "ul",
      children: () => [
        "head",
        // Identical `hr` nodes between the items are matched in order.
        ...state.ids.flatMap((id) => [
          { tagName: "li", dataset: { id } },
          { tagName: "hr" },
        ]),
        "tail",
      ],
    });
    const before = Array.from(ul.childNodes);
    const proto = domWindow.Node.prototype;
    const isEqualNode = proto.isEqualNode;
    let compares = 0;
    proto.isEqualNode = function (this: Node, other: Node | null) {
      compares++;
      return isEqualNode.call(this, other);
    };
    try {
      state.ids.reverse();
      await tick();
    } finally {
      proto.isEqualNode = isEqualNode;
    }

    const items = Array.from(ul.children).filter((el) => el.localName === "li");
    deepEqual(
      items.map((li) => (li as HTMLElement).dataset.id),
      state.ids.map(String),
      "reordered",
    );
    deepEqual(
      Array.from(ul.childNodes).filter((n) => !items.includes(n as Element)),
      before.filter((n) => !items.includes(n as Element)),
      "text and identical nodes are kept",
    );
    equal(
      items.every((li) => before.includes(li)),
      true,
      "every item was reused",
    );
    ok(compares < N * 8, `linear number of comparisons, got ${compares}`);
  });

  await test("keeps equal detached raw DOM nodes across an unchanged re-run", async () => {
    const state = signal({ tick: 0, text: "a" });
    const li = (text: string) => {
      const node = domWindow.document.createElement("li");
      node.textContent = text;
      return node;
    };
    const ul = render<HTMLElement>({
      tagName: "ul",
      children: () => {
        state.tick;
        return [li(state.text), li("b")];
      },
    });
    const first = Array.from(ul.children);

    state.tick++;
    await tick();
    deepEqual(
      Array.from(ul.children),
      first,
      "equal raw nodes keep the existing ones",
    );

    state.text = "c";
    await tick();
    equal(
      ul.children[0].textContent,
      "c",
      "a changed raw node replaces its match",
    );
    equal(ul.children[1], first[1], "the unchanged one is still kept");
  });

  await test("renders a null-prototype config, but not an unsupported one", () => {
    const obj = Object.create(null);
    obj.tagName = "p";
    equal(render<HTMLElement>(obj).tagName, "P");

    class Widget {}
    const bad = [new Widget(), new Date(), () => ({}), Symbol("x")];
    for (const config of bad) {
      equal(render(config as never), null, "returns null");
    }

    const ul = render<HTMLElement>({
      tagName: "ul",
      children: [{ tagName: "li" }, new Widget() as never, "text"],
    });
    equal(ul.children.length, 1, "an unsupported child is skipped");
    equal(ul.textContent, "text");
  });

  await test("mounts element into DOM or CSS selector target", () => {
    const el1 = render<HTMLElement>({ tagName: "p" }, body);
    equal(body.firstChild, el1, "element is mounted");
    el1.remove();

    const wrapper = domWindow.document.createElement("div");
    wrapper.id = "test-mount";
    body.appendChild(wrapper);
    try {
      equal(render({ tagName: "span" }, "#test-mount"), wrapper.firstChild);
    } finally {
      wrapper.remove();
    }
  });

  await test("mounts a list of nodes into a target, firing mounted on each root", () => {
    const log: string[] = [];
    const host = domWindow.document.createElement("div");

    const nodes = render(
      [
        { tagName: "a", on: logger(log, "a") },
        "text",
        { tagName: "b", on: logger(log, "b") },
      ],
      host,
    );

    equal(nodes.length, 3);
    deepEqual(Array.from(host.childNodes), nodes, "roots appended in order");
    deepEqual(log, ["a", "b"], "each root mounted once, in order");
  });

  await test("binds `this` to the node in reactive properties and handlers", () => {
    const seen: Record<string, unknown> = {};
    const el = render<HTMLElement>(
      {
        className() {
          seen.className = this;
          return [];
        },
        style() {
          seen.style = this;
          return {
            color() {
              seen.color = this;
              return "red";
            },
          };
        },
        dataset: {
          id() {
            seen.id = this;
            return "1";
          },
        },
        children() {
          seen.children = this;
          return [];
        },
        customProp() {
          seen.customProp = this;
          return "custom";
        },
        on: {
          mounted() {
            seen.mounted = this;
          },
          click() {
            seen.click = this;
          },
        },
      },
      body,
    );
    el.dispatchEvent(new domWindow.MouseEvent("click"));

    equal(Object.keys(seen).length, 8, "every callback ran");
    for (const [name, value] of Object.entries(seen)) {
      equal(value, el, `${name} \`this\` is the element`);
    }
  });

  await test("respects a bound signal context and accepts a signal as config", async () => {
    const ctx = {};
    const state = signal.bind(ctx)({ text: "text" });
    const [el] = render.bind(ctx)([{ textContent: () => state.text }]);
    equal(el.textContent, "text");

    state.text = "updated";
    await tick();
    equal(el.textContent, "updated", "text updates via reactivity");

    equal(render(signal({ textContent: "Text" })).textContent, "Text");
  });

  await test("resolves async values, applying only the latest", async () => {
    const state = signal({ counter: 1 });
    const el = render<HTMLElement>({
      textContent: async () => {
        await wait(0);
        return state.counter;
      },
    });

    state.counter = 2;
    await wait(5);
    equal(el.textContent, "2", "latest async value is applied");
  });

  await test("binds `this` to the node in configs and maps read from a signal", () => {
    const log: unknown[] = [];
    function read(this: unknown) {
      log.push(this);
      return "red";
    }
    const state = signal({
      items: [
        { title: read, style: { color: read }, on: { click: read }, data: {} },
      ],
      attrs: { lang: read },
      count: 0,
      inc() {
        this.count++;
      },
    });

    const el = render<HTMLElement>({
      attributes: () => state.attrs,
      children: () => state.items,
      on: { click: state.inc },
    });
    const child = el.firstChild as HTMLElement & { data: unknown };
    // Bubbles to `el`, so both handlers run.
    child.click();

    deepEqual(
      log.map((node) => [el, child].indexOf(node as typeof child)),
      [0, 1, 1, 1],
    );
    equal(state.count, 1, "a method of the state keeps its own `this`");
    equal(child.data, state.items[0].data, "an object value stays reactive");
  });

  await test("reconciles children: reorder, insert, remove, clear", async () => {
    const state = signal({
      list: ["A", "B", "C", "D", "E"].map((text) => ({ text })),
    });
    const el = render<HTMLElement>({
      tagName: "ul",
      children: () =>
        state.list.map((item) => ({
          tagName: "li",
          textContent: () => item.text,
        })),
    });
    const texts = () => Array.from(el.children, (c) => c.textContent).join();

    state.list.splice(1, 2, { text: "C" }, { text: "B" });
    state.list.splice(3, 0, { text: "X" });
    await tick();
    equal(texts(), "A,C,B,X,D,E", "children reordered with insertion");

    state.list = [{ text: "Only" }];
    await tick();
    equal(texts(), "Only");

    state.list = [];
    await tick();
    equal(el.children.length, 0, "no children remain");
  });

  await test("does not leak child bindings on structural re-render", async () => {
    const state = signal({ gate: 1, items: [{ text: "one" }] });
    let fieldReads = 0;
    const el = render<HTMLElement>({
      tagName: "ol",
      children: () => [
        state.gate && null, // tracked read: bumps force a list re-render
        ...state.items.map((item) => ({
          tagName: "li",
          // A nested element, so a dropped duplicate releases its descendants too.
          children: [
            {
              tagName: "b",
              textContent: () => {
                fieldReads++;
                return item.text;
              },
            },
          ],
        })),
      ],
    });

    for (let i = 0; i < 3; i++) {
      state.gate++; // structurally identical re-render
      await tick();
      equal(el.children.length, 1, "still exactly 1 child");
    }

    fieldReads = 0;
    state.items[0].text = "ONE";
    await tick();
    equal(fieldReads, 1, "only the live child effect reacts");
    equal(el.textContent, "ONE");
  });

  await test("keeps lifecycle paired: discards are silent, real removals fire removed", async () => {
    const state = signal({ items: [{ text: "one" }, { text: "two" }] });
    const { count, on } = lifecycle();
    const el = render<HTMLElement>({
      tagName: "ul",
      children: () =>
        state.items.map((item) => ({
          tagName: "li",
          textContent: () => item.text,
          on,
        })),
    });
    equal(count.mounted, 2, "both live children mounted");
    equal(count.removed, 0);

    // Same content, fresh nodes are dropped: they never mounted, so never remove.
    state.items = [{ text: "one" }, { text: "two" }];
    await tick();
    equal(el.children.length, 2);
    equal(count.removed, 0, "discarded duplicates do not fire removed");

    state.items = [];
    await tick();
    equal(el.children.length, 0);
    equal(count.removed, 2, "each live child fired removed exactly once");

    state.items = [{ text: "three" }];
    await tick();
    equal(count.mounted, 3, "reinserted child mounted");
    equal(count.removed, 2, "no spurious removed events");
  });

  await test("fires mounted once for nested render children", () => {
    const counts = [lifecycle(), lifecycle(), lifecycle()];
    render(
      {
        on: counts[0].on,
        children: [
          render({ on: counts[1].on, children: [{ on: counts[2].on }] }),
        ],
      },
      body,
    );
    equal(counts.map((c) => c.count.mounted).join(), "1,1,1");
  });

  await test("fires mounted and removed top-down, siblings in order", async () => {
    const order: string[] = [];
    const state = signal({ show: true });
    render(
      {
        tagName: "ul",
        children: () =>
          state.show && [
            {
              tagName: "li",
              on: logger(order, "li"),
              children: [{ tagName: "b", on: logger(order, "b") }],
            },
            { tagName: "li", on: logger(order, "next") },
          ],
      },
      body,
    );
    const take = () => order.splice(0).join();
    equal(take(), "li,b,next", "initial mount is top-down");

    state.show = false;
    await tick();
    equal(take(), "-li,-b,-next", "removal is top-down");

    state.show = true;
    await tick();
    equal(take(), "li,b,next", "re-mount is top-down");
  });

  await test("rebuilds bindings when an element is re-mounted", async () => {
    const item = signal({ text: "ONE" });
    const seen: string[] = [];
    let runs = 0;
    const { count, on } = lifecycle();
    // A single reused instance toggled in and out of a reactive child list.
    const li = render<HTMLElement>({
      tagName: "li",
      textContent: () => {
        runs++;
        return item.text;
      },
      on: {
        ...on,
        mounted() {
          on.mounted();
          seen.push(this.textContent ?? "");
        },
      },
    });
    const state = signal({ show: true });
    const parent = render<HTMLElement>({
      tagName: "ul",
      children: () => (state.show ? [li] : []),
    });
    equal(parent.children.length, 1);
    equal(count.mounted, 1, "mounted once on first insert");

    // Detached: writes must not reach the DOM.
    state.show = false;
    await tick();
    equal(parent.children.length, 0);
    equal(count.removed, 1);
    item.text = "TWO";
    await tick();
    equal(li.textContent, "ONE", "not reactive while detached");

    // Re-mount: bindings are rebuilt before user handlers see the node.
    state.show = true;
    await tick();
    equal(count.mounted, 2, "mounted fires again on re-insertion");
    equal(count.removed, 1, "no spurious removed on re-insertion");
    equal(seen.join(), "ONE,TWO", "handler sees fresh content");
    item.text = "THREE";
    await tick();
    equal(li.textContent, "THREE", "content follows the signal after re-mount");

    // Each detach tears the effect down; each re-mount restores exactly one.
    runs = 0;
    for (let i = 0; i < 5; i++) {
      state.show = false;
      await tick();
      state.show = true;
      await tick();
    }
    equal(runs, 5, "one run per re-mount, no accumulation");
    item.text = "FINAL";
    await tick();
    equal(runs, 6, "exactly one effect runs per write");
  });

  await test("re-mount cascades to nested children", async () => {
    const item = signal({ badge: "1" });
    const outerHooks = lifecycle();
    const badgeHooks = lifecycle();
    const badge = render<HTMLElement>({
      tagName: "b",
      textContent: () => item.badge,
      on: badgeHooks.on,
    });
    const outer = render<HTMLElement>({
      tagName: "li",
      children: [badge],
      on: outerHooks.on,
    });
    const state = signal({ show: true });
    const host = render<HTMLElement>({
      tagName: "ul",
      children: () => (state.show ? [outer] : []),
    });
    equal(outerHooks.count.mounted, 1);
    equal(badgeHooks.count.mounted, 1);

    state.show = false;
    await tick();
    equal(host.children.length, 0);
    equal(outerHooks.count.removed, 1);
    equal(badgeHooks.count.removed, 1, "badge removed once (cascade)");

    state.show = true;
    await tick();
    equal(host.children.length, 1);
    equal(outerHooks.count.mounted, 2);
    equal(badgeHooks.count.mounted, 2, "badge mounted again (cascade)");
    equal(badgeHooks.count.removed, 1, "no spurious badge removed");
    equal(outer.children[0], badge, "badge instance is preserved");

    item.badge = "9";
    await tick();
    equal(badge.textContent, "9", "nested badge follows after re-mount");
  });

  await test("re-mount with a structurally changed child keeps lifecycle paired", async () => {
    const state = signal({ text: "one", show: true });
    const { count, on } = lifecycle();

    // The nested child is rebuilt on every render, so a structural change
    // while detached yields a fresh child on re-mount.
    const wrapper = render<HTMLElement>({
      children: () => [{ tagName: "b", textContent: () => state.text, on }],
    });
    const host = render<HTMLElement>(
      { children: () => (state.show ? [wrapper] : []) },
      body,
    );
    equal(count.mounted, 1);

    state.show = false;
    await tick();
    equal(host.children.length, 0);
    equal(count.removed, 1, "nested child removed once with its parent");

    state.text = "two";
    state.show = true;
    await tick();
    equal(host.children.length, 1);
    equal(count.mounted, 2, "fresh child mounted exactly once on re-mount");
    equal(
      count.removed,
      1,
      "already-detached child does not fire removed twice",
    );
    equal(wrapper.textContent, "two", "fresh child reflects current state");
  });

  await test("a binding that throws on re-mount does not stop the other nodes", async () => {
    const state = signal({ show: true, fail: false, n: 0 });
    const log: string[] = [];
    const item = (id: string, title?: () => string) =>
      render<HTMLElement>({
        title,
        children: [{ tagName: "b", textContent: () => `${id}${state.n}` }],
        on: {
          mounted: () => log.push(`+${id}`),
          removed: () => log.push(`-${id}`),
        },
      });
    const failing = item("a", () => {
      if (state.fail) throw new Error("boom");
      return "ok";
    });
    const items = [failing, item("b")];
    const errors: unknown[] = [];
    const g = globalThis as { reportError?: (e: unknown) => void };
    const prev = g.reportError;
    g.reportError = (e) => errors.push(e);
    try {
      const host = render<HTMLElement>(
        { children: () => (state.show ? items : []) },
        body,
      );
      state.show = false;
      await tick();
      log.length = 0;

      state.fail = true;
      state.show = true;
      await tick();
      state.n = 1;
      await tick();
      equal(errors.length, 1, "the error is reported once");
      deepEqual(log, ["+a", "+b"], "both are mounted");
      equal(host.textContent, "a1b1", "and their children stay reactive");

      state.show = false;
      await tick();
      state.fail = false;
      state.show = true;
      await tick();
      equal(log.filter((e) => e === "-a").length, 1, "`removed` is paired");
      equal(failing.title, "ok", "the next re-mount builds the binding again");
      host.remove();
    } finally {
      g.reportError = prev;
    }
  });

  await test("re-mount reaches text nodes it rebuilds, leaving none armed", async () => {
    const state = signal({ text: "one", show: true });
    const mountedText: string[] = [];

    const wrapper = render<HTMLElement>({
      children: () => [state.text],
    });
    const host = render<HTMLElement>(
      { children: () => (state.show ? [wrapper] : []) },
      body,
    );
    // `mounted` does not bubble, but a capturing listener still sees it.
    host.addEventListener(
      "mounted",
      (e) => {
        if (e.target instanceof domWindow.Text) {
          mountedText.push(e.target.data);
        }
      },
      true,
    );

    state.show = false;
    await tick();
    state.text = "two";
    state.show = true;
    await tick();
    equal(wrapper.textContent, "two");
    deepEqual(
      mountedText,
      ["two"],
      "the rebuilt text node is mounted by the re-mount cascade, not by a later render",
    );
  });

  await test("ignores an async children result after the element is removed", async () => {
    const lifecycleEvents = lifecycle();
    const state = signal({ show: true });
    render(
      {
        children: () =>
          state.show && {
            children: async () => {
              await wait(20);
              return [{ on: lifecycleEvents.on }];
            },
          },
      },
      body,
    );
    await tick();
    state.show = false;
    await wait(50);
    equal(lifecycleEvents.count.mounted, 0, "late result is never mounted");
    equal(lifecycleEvents.count.removed, 0, "late result never leaks");
  });

  await test("emits updated events on reactive changes", async () => {
    const state = signal({ value: 0, color: "red", text: "hello", id: "1" });
    const { details, on } = updates();
    render({
      textContent: () => String(state.value),
      style: { color: () => state.color },
      attributes: { "data-x": () => state.text },
      dataset: { id: () => state.id },
      on,
    });

    state.value = 42;
    state.color = "blue";
    state.text = "world";
    state.id = "2";
    await tick();

    equal(
      details.map((d) => d.property).join(),
      "textContent,style.color,attributes.data-x,dataset.id",
    );
    equal(details[0].oldValue, "0");
    equal(details[0].newValue, "42");
  });

  await test("does not emit updated for the first value or after a cleared binding", async () => {
    const state = signal<{ value: string | null }>({ value: "a" });
    const { details, on } = updates();
    render({ title: () => state.value, on });
    equal(details.length, 0, "the first applied value does not fire");

    state.value = "b";
    await tick();
    state.value = null;
    await tick();
    state.value = "c";
    await tick();
    state.value = "d";
    await tick();
    deepEqual(
      details.map((d) => `${d.oldValue}>${d.newValue}`),
      ["a>b", "b>undefined", "c>d"],
      "a change from a cleared binding does not fire",
    );
  });

  await test("does not emit updated for a repeated NaN", async () => {
    const state = signal({ n: 0 });
    const { details, on } = updates();
    render({ ratio: () => state.n / 0, on });
    equal(details.length, 0);

    state.n = NaN;
    await tick();
    equal(details.length, 0);

    state.n = 1;
    await tick();
    equal(details.length, 1, "a change from NaN fires");
  });

  await test("does not emit updated for a className that resolves to the same classes", async () => {
    const state = signal({ n: 0 });
    const { details, on } = updates();
    render({
      className: () => (state.n > 0 ? ["a", state.n > 1 && "b"] : "a"),
      on,
    });

    state.n = 1;
    await tick();
    equal(details.length, 0, "same classes in a different form do not fire");
    state.n = 2;
    await tick();
    equal(details.length, 1, "a changed class set fires once");
    deepEqual(details[0].oldValue, ["a"]);
    deepEqual(details[0].newValue, ["a", "b"]);
  });

  await test("emits updated for children only when the child nodes change", async () => {
    const state = signal({ items: ["a"], tick: 0 });
    const { details, on } = updates();
    const el = render<HTMLElement>({
      children: () => {
        state.tick;
        return state.items.map((text) => ({
          tagName: "li",
          textContent: text,
        }));
      },
      on,
    });

    state.tick = 1;
    await tick();
    equal(details.length, 0, "an identical re-render does not fire");

    state.items = ["a", "b"];
    await tick();
    equal(details.length, 1, "an added child fires once");
    equal(details[0].property, "children");
    deepEqual(details[0].oldValue, [el.children[0]]);
    deepEqual(details[0].newValue, Array.from(el.childNodes));

    state.items = [];
    await tick();
    equal(details.length, 2, "removing every child fires");
    deepEqual(details[1].newValue, []);
  });

  await test("refresh re-runs all or only the given bindings", () => {
    let text = "a";
    let color = "red";
    const config = { color: () => color, margin: "1px" };
    const el = render<HTMLElement>({
      title: "static",
      textContent: () => text,
      style: config,
      attributes: () => ({ "data-x": text, "data-y": () => color }),
    });
    text = "b";
    color = "blue";
    el.title = "changed";

    refresh(el, "style.color");
    equal(el.style.color, "blue", "the given binding re-runs");
    equal(el.textContent, "a", "other bindings do not");
    equal(typeof config.color, "function", "the config is not altered");

    refresh(el, ["textContent"]);
    equal(el.textContent, "b");
    equal(el.getAttribute("data-x"), "a");

    refresh(el);
    equal(el.getAttribute("data-x"), "b", "no detail re-runs every binding");
    equal(
      el.getAttribute("data-y"),
      "blue",
      "a nested binding re-runs with its map",
    );
    equal(el.title, "changed", "static values are not re-applied");
  });

  await test("refresh does not revive a binding that threw on a re-run", async () => {
    let fail = false;
    let runs = 0;
    const boom = new Error("boom");
    const reported: unknown[] = [];
    const g = globalThis as { reportError?: (e: unknown) => void };
    const prev = g.reportError;
    g.reportError = (e) => reported.push(e);
    try {
      const el = render<HTMLElement>({
        textContent: () => {
          runs++;
          if (fail) throw boom;
          return "ok";
        },
      });
      fail = true;
      refresh(el);
      fail = false;
      refresh(el);
      equal(runs, 2, "the failed binding stays disposed");
      deepEqual(reported, [boom]);
    } finally {
      g.reportError = prev;
    }
  });

  await test("ignores refresh on a removed element", async () => {
    const state = signal({ show: true });
    let runs = 0;
    const parent = render<HTMLElement>({
      children: () => state.show && { textContent: () => (runs++, "x") },
    });
    const child = parent.children[0];
    state.show = false;
    await tick();

    refresh(child);
    equal(runs, 1, "a removed element holds no bindings to re-run");
  });

  await test("flattens nested arrays of children and configs in order, skipping nullish ones", () => {
    const el = render<HTMLElement>({
      children: [
        "a",
        null,
        [{ tagName: "b" }, false, ["c", [undefined, { tagName: "i" }]]],
        "d",
      ],
    });
    equal(el.innerHTML, "a<b></b>c<i></i>d");

    const nodes = render([["a", [null, "b"]], false, 0, ""]);
    deepEqual(
      nodes.map((node) => node.textContent),
      ["a", "b", "0", ""],
      "a top-level list is flattened too; numbers and empty strings are text",
    );
  });

  await test("classList is an alias of className", async () => {
    const s = signal({ on: false });
    const el = render<HTMLElement>({
      use: "div.base",
      classList: () => ["item", s.on && "active"],
    });
    equal(
      el.className,
      "item",
      "replaces the classes of the selector like className",
    );
    s.on = true;
    await tick();
    equal(
      el.className,
      "item active",
      "a reactive classList follows its signal",
    );
    equal(render<HTMLElement>({ classList: "a b" }).className, "a b");
  });

  await test("cleared reactive bindings remove values", async () => {
    const state = signal<{ attr?: string; val?: string; color?: string }>({
      attr: "present",
      val: "1",
      color: "red",
    });
    const el = render<HTMLElement>({
      attributes: { placeholder: () => state.attr, empty: "" },
      dataset: { key: () => state.val },
      style: {
        color: () => state.color,
        backgroundColor: () => state.color,
        "--myColor": () => state.color,
      },
    });
    equal(el.getAttribute("placeholder"), "present");
    equal(el.dataset.key, "1");
    equal(el.style.color, "red");
    equal(el.style.backgroundColor, "red", "camelCase key is set");
    equal(el.style.getPropertyValue("--myColor"), "red", "custom property set");

    state.attr = state.val = state.color = undefined;
    await tick();

    equal(el.getAttribute("placeholder"), null, "attribute removed");
    equal(el.getAttribute("empty"), "", "empty string is kept, not removed");
    equal(el.hasAttribute("data-key"), false, "data-key removed");
    equal(el.style.getPropertyValue("color"), "", "color cleared");
    equal(el.style.backgroundColor, "", "camelCase style cleared");
    equal(
      el.style.getPropertyValue("--myColor"),
      "",
      "custom property cleared",
    );
  });

  await test("clearing a camelCase or kebab-case style reports the same updated detail", async () => {
    const state = signal<{ on?: boolean }>({ on: true });
    const { details, on } = updates();
    render<HTMLElement>({
      style: {
        backgroundColor: () => (state.on ? "red" : null),
        "font-size": () => (state.on ? "10px" : null),
      },
      on,
    });

    state.on = false;
    await tick();
    deepEqual(details, [
      {
        property: "style.backgroundColor",
        oldValue: "red",
        newValue: undefined,
      },
      { property: "style.font-size", oldValue: "10px", newValue: undefined },
    ]);
  });

  await test("restores the original value when a property binding clears", async () => {
    const state = signal<{ text?: string; extra?: string }>({
      text: "hi",
      extra: "x",
    });
    const el = render<HTMLElement & { extra?: string }>({
      textContent: () => state.text,
      extra: () => state.extra,
    });
    equal(el.textContent, "hi");

    state.text = undefined;
    state.extra = undefined;
    await tick();
    equal(el.textContent, "", "accessor property reset");
    equal("extra" in el, false, "own property deleted");

    state.text = "back";
    await tick();
    equal(el.textContent, "back", "binding still reactive");

    class Accessor extends domWindow.HTMLElement {
      stored?: string;
      get value() {
        return this.stored;
      }
      set value(v) {
        this.stored = v;
      }
    }
    domWindow.customElements.define("x-accessor", Accessor);
    state.extra = "x";
    const custom = render<Accessor>({
      tagName: "x-accessor",
      value: () => state.extra,
    });
    state.extra = undefined;
    await tick();
    equal(custom.value, undefined, "an inherited accessor is reset");
  });

  await test("keeps a binding whose key is a prefix of a later key", async () => {
    const state = signal({ a: 1, b: 2 });
    const el = render<HTMLInputElement>({
      tagName: "input",
      maxLength: () => state.a,
      max: () => state.b,
      attributes: { "x.y": () => state.a, x: () => state.b },
    });
    state.a = 7;
    await tick();
    equal(el.maxLength, 7, "longer key stays reactive");
    equal(el.getAttribute("x.y"), "7", "also one with a dot");
  });

  await test("attaches a shadow root with adopted stylesheets and updates its children", async () => {
    const sheet = new domWindow.CSSStyleSheet();
    sheet.insertRule("div { color: red; }");
    const state = signal({ showChild: true });
    const el = render<HTMLElement>({
      shadowRootMode: "open",
      adoptedStyleSheets: [sheet],
      children: () =>
        state.showChild ? [{ tagName: "span", textContent: "Shaded" }] : [],
    });
    const root = el.shadowRoot!;
    equal(root.mode, "open");
    equal(root.children[0].tagName, "SPAN", "children go inside shadow");
    equal(root.adoptedStyleSheets.length, 1);

    state.showChild = false;
    await tick();
    equal(root.children.length, 0, "children removed reactively");

    state.showChild = true;
    await tick();
    equal(root.children.length, 1, "child restored");
  });

  await test("re-mounts children of a host with its own or a closed shadow root", async () => {
    class OwnShadow extends domWindow.HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" });
      }
    }
    domWindow.customElements.define("own-shadow", OwnShadow);
    const config = [
      { tagName: "own-shadow" },
      { shadowRootMode: "closed" as const },
    ];
    for (const hostConfig of config) {
      const state = signal({ show: true, text: "a" });
      const { count, on } = lifecycle();
      let span: Node | undefined;
      const host = render<HTMLElement>({
        ...hostConfig,
        children: [
          {
            tagName: "span",
            textContent: () => state.text,
            on: {
              ...on,
              mounted() {
                on.mounted();
                span = this;
              },
            },
          },
        ],
      });
      render({ children: () => (state.show ? host : null) }, body);
      equal(count.mounted, 1);

      state.show = false;
      await tick();
      equal(count.removed, 1, "child removed with its host");

      state.show = true;
      state.text = "b";
      await tick();
      equal(count.mounted, 2, "child mounted again");
      equal(span?.textContent, "b", "bindings are rebuilt");
    }
  });

  await test("clears keys dropped from a reactive attributes, style, or dataset map", async () => {
    const state = signal({ full: true, text: "x" });
    const el = render<HTMLElement>({
      attributes: () =>
        state.full ? { title: "t", lang: () => state.text } : { title: "t" },
      style: () =>
        state.full ? { color: "red", top: "1px" } : { color: "red" },
      dataset: () => (state.full ? { a: "1", b: "2" } : { a: "1" }),
    });
    equal(el.getAttribute("lang"), "x");
    equal(el.style.top, "1px");
    equal(el.dataset.b, "2");

    state.full = false;
    await tick();
    equal(el.getAttribute("title"), "t", "kept key stays");
    equal(el.hasAttribute("lang"), false, "dropped attribute removed");
    equal(el.style.top, "", "dropped style removed");
    equal(el.style.color, "red", "kept style stays");
    equal(el.hasAttribute("data-b"), false, "dropped data attribute removed");
    equal(el.dataset.a, "1", "kept data attribute stays");

    // The dropped key's own binding is released.
    state.text = "y";
    await tick();
    equal(el.hasAttribute("lang"), false, "released binding does not reapply");

    state.full = true;
    await tick();
    equal(el.getAttribute("lang"), "y", "key returns when the map grows again");
    equal(el.style.top, "1px");
    equal(el.dataset.b, "2");
  });

  await test("clearing a map removes only the keys it applied", async () => {
    const state = signal({ on: true });
    const el = render<HTMLElement>({
      use: "div#my-id.my-class",
      attributes: () => (state.on ? { title: "t" } : {}),
      style: () => (state.on ? { color: "red" } : {}),
      // A non-object is not allowed by the types but still clears the map.
      dataset: () => (state.on ? { a: "1" } : (undefined as never)),
    });
    el.setAttribute("lang", "en");
    el.dataset.other = "x";
    el.style.top = "1px";
    equal(el.getAttribute("title"), "t");

    state.on = false;
    await tick();
    equal(el.hasAttribute("title"), false, "applied attribute removed");
    equal(el.hasAttribute("data-a"), false, "applied data attribute removed");
    equal(el.style.color, "", "applied style removed");
    equal(el.id, "my-id", "id from `use` kept");
    equal(el.className, "my-class", "class from `use` kept");
    equal(el.getAttribute("lang"), "en", "foreign attribute kept");
    equal(el.dataset.other, "x", "foreign data attribute kept");
    equal(el.style.top, "1px", "foreign style kept");

    el.style.top = "";
    state.on = true;
    await tick();
    state.on = false;
    await tick();
    equal(el.hasAttribute("style"), false, "empty style attribute removed");

    const s = signal<{ c: string | null }>({ c: "red" });
    const keyed = render<HTMLElement>({ style: { color: () => s.c } });
    s.c = null;
    await tick();
    equal(keyed.hasAttribute("style"), false, "also when cleared by key");
  });

  await test("lifecycle cascades through a supplied wrapper element", async () => {
    const state = signal({ show: true, text: "a" });
    const { count, on } = lifecycle();
    const wrapper = domWindow.document.createElement("section");
    const inner = render<HTMLElement>(
      { textContent: () => state.text, on },
      wrapper,
    );
    const host = render<HTMLElement>(
      { children: () => (state.show ? [wrapper] : []) },
      body,
    );

    state.show = false;
    await tick();
    equal(count.removed, 1, "inner element receives removed");
    state.text = "b";
    await tick();
    equal(inner.textContent, "a", "inner bindings are released");

    state.show = true;
    await tick();
    equal(count.mounted, 2, "inner element receives mounted again");
    equal(inner.textContent, "b", "inner bindings are rebuilt");
    host.remove();
  });

  await test("a fragment contributes its children, which mount and diff", async () => {
    const state = signal({ n: 1 });
    const log: string[] = [];
    const fragment = (...nodes: Node[]) => {
      const f = domWindow.document.createDocumentFragment();
      f.append(...nodes);
      return f;
    };
    const item = (text: string) =>
      render({ tagName: "b", textContent: text, on: logger(log, text) });

    const el = render<HTMLElement>(
      { children: () => ["a", fragment(item(`x${state.n}`)), "z"] },
      body,
    );
    equal(el.innerHTML, "a<b>x1</b>z");
    deepEqual(log, ["x1"], "a fragment child receives mounted");

    state.n = 2;
    await tick();
    equal(el.innerHTML, "a<b>x2</b>z");
    deepEqual(log, ["x1", "-x1", "x2"], "a re-rendered fragment child mounts");
    el.remove();

    const f = fragment(item("r"));
    equal(render(f, body), f, "a fragment is returned as is");
    deepEqual(log.slice(3), ["r"], "a rendered fragment's children mount");
    body.lastChild!.remove();
  });

  await test("leaves a property alone while its value is nullish", async () => {
    const state = signal<{ tab?: number | null }>({});
    const el = render<HTMLElement>({
      id: undefined,
      title: null,
      textContent: undefined,
      tabIndex: () => state.tab,
    });
    equal(el.outerHTML, "<div></div>", "nothing is written");

    state.tab = 0;
    await tick();
    equal(el.getAttribute("tabindex"), "0");

    state.tab = null;
    await tick();
    equal(el.tabIndex, -1, "a cleared binding restores the original");

    el.tabIndex = 2;
    state.tab = undefined;
    await tick();
    equal(el.tabIndex, 2, "and restores it only once");

    state.tab = 0;
    await tick();
    state.tab = null;
    await tick();
    equal(el.tabIndex, 2, "a later write saves the value it replaces");
  });

  await test("releases an element rendered into a wrapper that was added to a mounted parent", async () => {
    const state = signal({ show: true, text: "a" });
    const { count, on } = lifecycle();
    const host = render<HTMLElement>({
      children: () => state.show && { tagName: "section" },
    });
    const wrapper = domWindow.document.createElement("div");
    host.firstChild!.appendChild(wrapper);
    const inner = render({ textContent: () => state.text, on }, wrapper);

    state.show = false;
    await tick();
    state.text = "b";
    await tick();

    deepEqual(count, { mounted: 1, removed: 1 });
    equal(inner.textContent, "a", "the binding is released");
  });

  await test("a cleared property removes only the attribute it added", async () => {
    const state = signal<{ ids: number[]; val: string | null; attr?: string }>({
      ids: [1],
      val: "5",
    });
    const ul = render<HTMLElement>({
      tagName: "ul",
      children: () =>
        state.ids.map((textContent) => ({
          tagName: "li",
          textContent,
          id: () => state.val,
          title: () => state.val,
          tabIndex: () => state.val,
        })),
    });
    const marked = render<HTMLElement>({
      use: '<p title="a"></p>',
      title: () => state.val,
    });
    const input = render<HTMLInputElement>({
      tagName: "input",
      value: () => state.val,
      attributes: { value: () => state.attr },
    });
    const first = ul.firstChild;
    state.attr = "b";
    await tick();

    state.val = null;
    await tick();
    equal(ul.innerHTML, "<li>1</li>");
    equal(marked.outerHTML, '<p title="a"></p>', "an attribute from before");
    equal(input.getAttribute("value"), "b", "set through `attributes`");

    state.ids = [1, 2];
    await tick();
    equal(ul.firstChild, first, "the diff keeps the element");
  });

  await test("keeps reordered children whose attributes were set late or cleared", async () => {
    // The first two differ only in word order, so they share a lookup key.
    const ids = ["x a b y", "x b a y", "c"];
    const state = signal<{ ids: string[]; late?: string; cls: string | null }>({
      ids,
      cls: "on",
    });
    const ul = render<HTMLElement>({
      tagName: "ul",
      children: () =>
        state.ids.map((textContent) => ({
          tagName: "li",
          textContent,
          className: () => state.cls,
          title: () => state.late,
          tabIndex: 0,
        })),
    });
    const [a, b, c] = ul.children;

    state.late = "t";
    state.cls = null;
    await tick();
    equal(a.hasAttribute("class"), false, "no empty `class` is left");

    state.ids = [ids[2], ids[1], ids[0]];
    await tick();
    deepEqual(
      [...ul.children].map((el) => [a, b, c].indexOf(el)),
      [2, 1, 0],
    );
  });

  await test("does not move the kept children around removed ones", async () => {
    const state = signal({ ids: ["a", "b", "c", "d"] });
    const ul = render<HTMLElement>(
      {
        tagName: "ul",
        children: () =>
          state.ids.map((id) => ({
            tagName: "li",
            tabIndex: 0,
            dataset: { id },
          })),
      },
      body,
    );
    const focused = ul.children[2] as HTMLElement;
    focused.focus();

    state.ids = ["b", "c", "d", "e"];
    await tick();

    equal(ul.children[1], focused, "kept");
    equal(domWindow.document.activeElement, focused, "and still focused");
    ul.remove();
  });

  await test("moves a kept child with moveBefore where available", async () => {
    const proto = domWindow.Element.prototype as unknown as {
      moveBefore?: (node: Node, ref: Node | null) => void;
    };
    const moved: Array<string | null> = [];
    proto.moveBefore = function (this: Node, node, ref) {
      moved.push(node.textContent);
      this.insertBefore(node, ref);
    };
    try {
      const state = signal({ ids: ["a", "b", "c"] });
      const items = () =>
        state.ids.map((id) => ({ tagName: "li", textContent: id }));
      const ul = render<HTMLElement>({ tagName: "ul", children: items }, body);

      state.ids = ["c", "a", "b", "d"];
      await tick();

      equal(ul.textContent, "cabd");
      deepEqual(moved, ["c"], "not for a new child");
      ul.remove();
    } finally {
      delete proto.moveBefore;
    }
  });

  await test("renders the children of a template into its content", async () => {
    const state = signal({ show: true, text: "a" });
    const log: string[] = [];
    let item!: Node;
    const template: ElementConfig = {
      tagName: "template",
      on: logger(log, "template"),
      children: () => [
        {
          tagName: "b",
          textContent() {
            item = this;
            return state.text;
          },
          on: logger(log, "item"),
        },
      ],
    };
    const host = render<HTMLElement>({
      children: () => state.show && template,
    });
    equal(host.innerHTML, "<template><b>a</b></template>");
    equal((host.firstChild as HTMLTemplateElement).content.firstChild, item);

    state.show = false;
    await tick();
    state.text = "b";
    await tick();

    deepEqual(log, ["template", "item", "-template", "-item"]);
    equal(item.textContent, "a", "the binding is released");
  });

  await test("reordering reused elements fires no lifecycle events", async () => {
    const log: string[] = [];
    const [a, b, c, d] = ["a", "b", "c", "d"].map((name) =>
      render({ tagName: "p", on: logger(log, name) }),
    );
    const state = signal({ list: [a, b, c, d] });
    const host = render({ children: () => state.list });
    log.length = 0;

    state.list = [c, a, d, b];
    await tick();

    deepEqual([...host.childNodes], [c, a, d, b]);
    deepEqual(log, []);
  });

  await test("renders into the content of a template target", async () => {
    const state = signal({ show: true });
    const { count, on } = lifecycle();
    const template = domWindow.document.createElement("template");
    const host = render({ children: () => state.show && template });

    const item = render({ tagName: "b", on }, template);
    equal(template.content.firstChild, item);
    equal(host.firstChild, template);
    state.show = false;
    await tick();

    deepEqual(count, { mounted: 1, removed: 1 });
  });

  await test("clears the nodes of a first children list that the DOM rejected midway", async (t) => {
    const report = t.mock.method(console, "error", () => {});
    const state = signal({ show: true });
    const el = domWindow.document.createElement("div");
    const ancestor = render({ children: [el] }) as Node;

    render({ use: el, children: () => (state.show ? ["a", ancestor] : null) });
    equal(report.mock.callCount(), 1, "the rejection is reported");
    state.show = false;
    await tick();

    equal(el.childNodes.length, 0);
  });

  await test("applies multiple before the options and selectedIndex after them", () => {
    const options = (...selected: boolean[]) =>
      selected.map((selected) => ({ tagName: "option", selected }));

    const multiple = render<HTMLSelectElement>({
      tagName: "select",
      children: options(true, true, false),
      multiple: true,
    });
    const single = render<HTMLSelectElement>({
      tagName: "select",
      selectedIndex: 2,
      children: options(false, false, false),
    });

    equal(multiple.selectedOptions.length, 2, "every selection is kept");
    equal(single.selectedIndex, 2);
  });

  await test("applies value after the keys it depends on", async () => {
    const state = signal({ values: ["a", "b"], value: "b" });
    const select = render<HTMLSelectElement>({
      tagName: "select",
      value: () => state.value,
      children: () =>
        state.values.map((value) => ({ tagName: "option", value })),
    });
    equal(select.value, "b", "listed before children");

    state.values = ["a", "b", "c"];
    state.value = "c";
    await tick();
    equal(select.value, "c", "both changed in one update");

    const range = render<HTMLInputElement>({
      tagName: "input",
      value: 150,
      type: "range",
      max: 200,
    });
    equal(range.value, "150", "listed before type and max");
  });

  await test("tracks the items of a signal list or map returned as is", async () => {
    const state = signal<{
      items: NodeConfigList;
      names: string[];
      style: Record<string, string>;
    }>({ items: ["a", ["b"]], names: ["x"], style: { color: "red" } });
    const el = render<HTMLElement>({
      className: () => state.names,
      style: () => state.style,
      children: () => state.items,
    });

    (state.items[1] as NodeConfigList).push("c");
    state.names.push("y");
    state.style.color = "blue";
    await tick();

    equal(el.textContent, "abc", "a nested list");
    equal(el.className, "x y");
    equal(el.style.color, "blue");
  });

  await test("a re-mount keeps static children instead of building them again", async () => {
    const { document } = domWindow;
    const fragment = document.createDocumentFragment();
    fragment.append("text");
    let clicks = 0;
    const state = signal({ show: true, count: 0 });
    const el = render<HTMLElement>({
      // Applied again on a re-mount, which empties the element.
      textContent: "",
      children: [
        fragment,
        {
          use: document.createElement("div"),
          shadowRootMode: "open",
          title: () => String(state.count),
          on: { click: () => clicks++ },
        },
      ],
    });
    render({ children: () => state.show && el }, body);
    const nodes = [...el.childNodes];

    state.show = false;
    await tick();
    state.show = true;
    await tick();
    state.count = 1;
    await tick();

    deepEqual([...el.childNodes], nodes);
    const child = nodes[1] as HTMLElement;
    child.click();
    equal(clicks, 1, "the listener is attached once");
    equal(child.title, "1", "the bindings are rebuilt");
    body.replaceChildren();
  });

  await test("a re-mount keeps content rendered into an element with static children", async () => {
    const state = signal({ show: true, count: 0 });
    const el = render<HTMLElement>({
      children: [{ tagName: "i", textContent: () => state.count }],
    });
    render({ children: () => state.show && el }, body);
    render({ tagName: "b", textContent: () => state.count }, el);

    state.show = false;
    await tick();
    render("text", el);
    state.show = true;
    await tick();
    state.count = 1;
    await tick();

    equal(el.innerHTML, "<i>1</i><b>1</b>text");
    body.replaceChildren();
  });

  await test("a supplied element dropped with its wrapper is live when shown later", async () => {
    const state = signal({ view: 0, count: 0 });
    const { count, on } = lifecycle();
    const build = (on?: ReturnType<typeof lifecycle>["on"]) =>
      render<HTMLElement>({
        children: [{ tagName: "b", textContent: () => state.count, on }],
      });
    const [first, second] = [build(), build(on)];
    const views = [
      () => ({ tagName: "i", children: [first] }),
      () => ({ tagName: "i", children: [second] }),
      () => second,
    ];
    render({ children: () => views[state.view]() }, body);
    deepEqual(count, { mounted: 1, removed: 0 }, "rendered without a target");

    state.view = 1;
    await tick();
    ok(body.contains(first), "the equal wrapper is kept");
    deepEqual(count, { mounted: 1, removed: 1 }, "dropped");

    state.view = 2;
    await tick();
    state.count = 1;
    await tick();
    equal(second.textContent, "1");
    deepEqual(count, { mounted: 2, removed: 1 }, "shown");
    body.replaceChildren();
  });

  await test("clears a property whose default is rejected or whose attribute has another name", async () => {
    const errors: unknown[] = [];
    const { reportError } = globalThis;
    globalThis.reportError = (e) => errors.push(e);
    try {
      const state = signal<{ max: number | null; id: string | null }>({
        max: 5,
        id: "a",
      });
      const input = render<HTMLElement>({
        tagName: "input",
        maxLength: () => state.max,
      });
      const label = render<HTMLElement>({
        tagName: "label",
        htmlFor: () => state.id,
      });
      const link = render<HTMLElement>({
        tagName: "a",
        relList: () => state.id,
      });

      state.max = null;
      state.id = null;
      await tick();

      equal(input.outerHTML, "<input>");
      equal(label.outerHTML, "<label></label>");
      equal(link.outerHTML, "<a></a>");
      deepEqual(errors, []);
    } finally {
      globalThis.reportError = reportError;
    }
  });

  await test("clears a custom element property that reflects its original value", async () => {
    class Reflecting extends domWindow.HTMLElement {
      #label = "none";
      get label() {
        return this.#label;
      }
      set label(value: string) {
        this.#label = value;
        this.setAttribute("label", value);
      }
    }
    domWindow.customElements.define("x-reflecting", Reflecting);
    const state = signal<{ label: string | null }>({ label: "a" });
    const el = render<Reflecting>({
      tagName: "x-reflecting",
      label: () => state.label,
    });

    state.label = null;
    await tick();

    equal(el.label, "none");
    equal(el.hasAttribute("label"), false);
  });

  await test("mounts and releases what a custom element renders into its closed shadow root", async () => {
    const state = signal({ show: true, n: 0 });
    const { count, on } = lifecycle();
    let runs = 0;
    class ClosedShadow extends domWindow.HTMLElement {
      constructor() {
        super();
        render(
          { textContent: () => (runs++, `${state.n}`), on },
          this.attachShadow({ mode: "closed" }),
        );
      }
    }
    domWindow.customElements.define("closed-shadow", ClosedShadow);
    render<HTMLElement>({
      children: () => state.show && { tagName: "closed-shadow" },
    });
    deepEqual(count, { mounted: 1, removed: 0 });

    state.show = false;
    await tick();
    state.n++;
    await tick();

    deepEqual(count, { mounted: 1, removed: 1 });
    equal(runs, 1, "the binding is released");
  });

  await test("nullish className and children keep what the element has", () => {
    for (const empty of [null, undefined]) {
      const el = render<HTMLElement>({
        use: "<p class='card'><b>x</b></p>",
        className: empty,
        classList: empty,
        children: empty,
      });
      equal(el.outerHTML, '<p class="card"><b>x</b></p>');
    }
  });

  await test("elements inherit the namespace of the render target", () => {
    const svg = render<Element>({ tagName: "svg" });
    const fo = render<Element>({ tagName: "foreignObject" }, svg);

    const circle = render<Element>({ tagName: "circle" }, svg);
    const div = render<Element>({ tagName: "div" }, fo);

    equal(circle.namespaceURI, svg.namespaceURI);
    equal(div.namespaceURI, body.namespaceURI, "HTML inside foreignObject");
  });

  await test("ignores a refresh event that bubbles from a descendant", () => {
    let runs = 0;
    const el = render<HTMLElement>({
      title: () => `${runs++}`,
      children: [{ tagName: "b" }],
    });

    el.firstChild!.dispatchEvent(
      new domWindow.CustomEvent("refresh", { bubbles: true }),
    );

    equal(runs, 1);
  });

  await test("does not mount a node that a `mounted` handler removes first", async () => {
    const log: string[] = [];
    const state = signal({ n: 0 });
    let runs = 0;
    let data = ["a", "b"];
    const item = (id: string): ElementConfig => ({
      tagName: "li",
      id,
      title: () => (id === "b" && runs++, `${state.n}`),
      on: {
        ...logger(log, id),
        mounted() {
          log.push(id);
          if (id !== "a") return;
          data = ["a"];
          refresh(this.parentElement!);
        },
      },
    });

    render({ tagName: "ul", children: () => data.map(item) }, body);
    runs = 0;
    state.n++;
    await tick();

    deepEqual(log, ["a"]);
    equal(runs, 0, "the binding is released");
  });

  await test("calls the function returned from `mounted` once per removal", async () => {
    const state = signal({ show: true });
    const log: string[] = [];
    // The same element each time, so it is re-mounted instead of built again.
    const el = render({
      on: {
        mounted() {
          log.push("mounted");
          return (...args: unknown[]) => log.push(`stop ${args.length}`);
        },
        removed: () => log.push("removed"),
      },
    });
    render({ children: () => state.show && el }, body);

    for (const show of [false, true, false]) {
      state.show = show;
      await tick();
    }

    const cycle = ["mounted", "removed", "stop 0"];
    deepEqual(log, [...cycle, ...cycle]);
  });

  await test("calls the function returned from `mounted` at once when the handler removed the element", () => {
    const state = signal({ show: true });
    let stops = 0;
    const host = render({
      children: () =>
        state.show && {
          on: {
            mounted() {
              state.show = false;
              refresh(this.parentElement!);
              return () => stops++;
            },
          },
        },
    });

    equal(host.childNodes.length, 0);
    equal(stops, 1);
  });

  await test("types `this` as an HTMLElement unless the function declares another type", () => {
    const seen: unknown[] = [];
    const wrapped: Partial<ElementLifecycle> = {
      mounted() {
        seen.push(this.localName);
      },
    };

    const [input, svg] = render<HTMLElement[]>(
      [
        {
          tagName: "input",
          className() {
            return this.dataset.kind ?? "none";
          },
          on: {
            click() {
              seen.push(this.dataset);
            },
            input(this: HTMLInputElement) {
              seen.push(this.value);
            },
          },
        },
        {
          tagName: "svg",
          className(this: SVGElement) {
            return this.localName;
          },
          on: {
            click(this: SVGElement) {
              seen.push(this.ownerSVGElement);
            },
            mounted(e) {
              wrapped.mounted?.call(this, e);
            },
            // The type that `this` had before is still accepted.
            removed(this: Node) {},
          },
        },
      ],
      body,
    );
    input.dispatchEvent(new domWindow.Event("click"));
    input.dispatchEvent(new domWindow.Event("input"));
    svg.dispatchEvent(new domWindow.Event("click"));

    deepEqual([input.className, svg.getAttribute("class")], ["none", "svg"]);
    deepEqual(seen, ["svg", input.dataset, "", null]);
  });

  await test("releases the children of an element removed by its own `mounted`", async () => {
    const state = signal({ n: 0 });
    let runs = 0;
    let show = true;
    const host = domWindow.document.createElement("div");
    const child = { title: () => (runs++, `${state.n}`) };

    render(
      {
        children: () =>
          show && {
            children: [child],
            on: {
              mounted() {
                show = false;
                refresh(host.firstElementChild!);
              },
            },
          },
      },
      body.appendChild(host),
    );
    runs = 0;
    state.n++;
    await tick();

    equal(runs, 0);
  });

  await test("releases a descendant that an ancestor's `mounted` replaces first", async () => {
    const log: string[] = [];
    const state = signal({ n: 0 });
    let id = "old";
    let runs = 0;
    const list = {
      children: () => {
        const own = id;
        return {
          id: own,
          title: () => (own === "old" && runs++, `${state.n}`),
          on: logger(log, own),
        };
      },
    };

    render(
      {
        children: [list],
        on: {
          mounted() {
            id = "new";
            refresh(this.firstElementChild!);
          },
        },
      },
      body,
    );
    runs = 0;
    state.n++;
    await tick();

    deepEqual(log, ["new"]);
    equal(runs, 0, "the binding is released");
  });

  await test("does not mount a rebuilt child that a re-mount handler replaces", async () => {
    const log: string[] = [];
    const state = signal({ show: true });
    let id = "a";
    const el = render<HTMLElement>({
      children: () => ({ id, on: logger(log, id) }),
      on: {
        mounted() {
          if (id !== "b") return;
          id = "c";
          refresh(this);
        },
      },
    });
    render({ children: () => state.show && el }, body);
    state.show = false;
    await tick();
    id = "b";
    log.length = 0;

    state.show = true;
    await tick();

    deepEqual(log, ["c"]);
  });

  await test("keeps content when a function is nullish on its first run", async () => {
    const state = signal<{ value?: string | null }>({});
    const el = render<HTMLElement>({
      use: "<p class='card'><b>x</b></p>",
      className: () => state.value,
      children: () => state.value,
    });
    equal(el.outerHTML, '<p class="card"><b>x</b></p>');

    state.value = "new";
    await tick();
    state.value = null;
    await tick();

    equal(el.outerHTML, "<p></p>", "a later nullish value clears");
  });

  await test("a failed render leaves nothing in the target", () => {
    const { count, on } = lifecycle();
    const target = body.appendChild(domWindow.document.createElement("div"));
    target.innerHTML = "<i></i>";

    throws(() => render(["text", { on }, domWindow.document], target));

    equal(target.innerHTML, "<i></i>");
    equal(count.mounted, 0);
  });

  await test("a `mounted` handler neither subscribes nor writes as the function that calls render()", async () => {
    const state = signal({ id: 0, ready: 0, other: 0 });
    let runs = 0;
    const el = render<HTMLElement>(
      {
        children: () => {
          runs++;
          const text = `ready ${state.ready}`;
          const child = render({
            id: `i${state.id}`,
            children: {
              on: {
                mounted() {
                  void state.other;
                  state.ready = state.id;
                },
              },
            },
          });
          return [text, child];
        },
      },
      body,
    );
    state.id = 1;
    await tick();
    await tick();
    equal(el.firstChild!.nodeValue, "ready 1", "the write re-runs it");
    const before = runs;

    state.other++;
    await tick();

    equal(runs, before, "the read does not");
  });

  await test("a rejected child still mounts and releases its siblings", async () => {
    const errors: unknown[] = [];
    const g = globalThis as { reportError?: (e: unknown) => void };
    const prev = g.reportError;
    g.reportError = (e) => errors.push(e);
    try {
      const log: string[] = [];
      const state = signal({ step: 0, value: 0 });
      let runs = 0;
      const item = (id: string) => ({
        id,
        on: logger(log, id),
        title: () => {
          runs++;
          return `${state.value}`;
        },
      });
      let el: Node;
      el = render(
        {
          children: () => {
            if (state.step === 0) return [item("a")];
            // An element cannot contain itself, so the DOM rejects it.
            return state.step === 1 ? [item("b"), el] : [];
          },
        },
        body,
      );

      state.step = 1;
      await tick();
      deepEqual(log, ["a", "-a", "b"]);
      state.step = 2;
      await tick();
      deepEqual(log, ["a", "-a", "b", "-b"]);
      runs = 0;
      state.value++;
      await tick();

      equal(runs, 0, "no removed element keeps its bindings");
      equal(errors.length, 1);
    } finally {
      g.reportError = prev;
    }
  });
});
