/**
 * Declarative DOM rendering with reactive bindings.
 *
 * Parses tag selectors, creates elements (including SVG/MathML), and diffs
 * reactive children directly against the real DOM, with no virtual DOM.
 * Property accesses inside callbacks are tracked by signal effects, so updates
 * flow automatically on change.
 *
 * @module render
 */

import { getOrCreate, hasOwn, report, RUN, unwrap } from "./helpers.js";
import { effect } from "./signal.js";

/** XML namespace URIs for auto-detection and explicit assignment. */
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const MATH_NS = "http://www.w3.org/1998/Math/MathML";

/** Namespaces auto-detected from the tag name. */
const NS_BY_TAG: Record<string, string> = { svg: SVG_NS, math: MATH_NS };

/** Attributes whose name is not the lowercased name of the property that reflects them. */
const ATTR_BY_PROP: Record<string, string> = {
  acceptCharset: "accept-charset",
  defaultValue: "value",
  htmlFor: "for",
  httpEquiv: "http-equiv",
  relList: "rel",
};

/** Patterns for detecting markup, parsing tag selectors, and splitting class names. */
const HTML_RE = /[<\s]/u;
const PARSE_TAG_RE = /([.#]?[^\s#.]+)/gu;
const WHITESPACE_RE = /\s+/u;

/** Matches the config keys whose value is a list or a map. */
const COLLECTION_RE =
  /^(children|className|classList|attributes|style|dataset)$/u;

/** Returns the sort order of a config key; keys of the same order stay as listed. */
function orderOf(key: string): number {
  return key === "multiple"
    ? -1
    : +(key === "value" || key === "selectedIndex");
}

/**
 * A function called with an element as `this`: an `HTMLElement`, unless the
 * function declares another type, such as `this: HTMLInputElement`,
 * `this: SVGElement`, or `this: MathMLElement`.
 *
 * @category Render
 *
 * @typeParam A The parameters.
 * @typeParam R The returned value.
 */
export type ElementFunction<A extends unknown[] = [], R = void> =
  // The first type is the default for a function that declares none. The second
  // accepts any declared one, and lets a component call the handler of another.
  ((this: HTMLElement, ...args: A) => R) | ((this: any, ...args: A) => R);

/**
 * A value that is either the desired type directly, or a function that returns it.
 *
 * When a function is provided, it will be called inside a reactive
 * {@link effect} so that its return value updates automatically when
 * tracked properties change. The function may be async: only the latest
 * resolved value is applied.
 *
 * @category Render
 *
 * @typeParam T The type of the value.
 */
export type ReactiveProperty<T> = T | ElementFunction<[], T | Promise<T>>;

/**
 * A single class name entry. `null`, `undefined`, and booleans are skipped;
 * strings and numbers are used as is (`0` is a value, and an empty string adds
 * no class). Entries are split on whitespace.
 *
 * @category Render
 */
export type ClassName = string | number | boolean | null | undefined;

/**
 * A child node config value that can be passed to render or used as children.
 * `null`, `undefined`, and booleans are skipped; strings and numbers are used
 * as is (`0` is a value, and an empty string renders an empty text node).
 *
 * @category Render
 */
export type NodeConfig =
  Node | string | number | boolean | null | undefined | ElementConfig;

/**
 * A list of child node configs. Nested lists are flattened in order, so a
 * component may return a list inside a list.
 *
 * @category Render
 */
export type NodeConfigList = (NodeConfig | NodeConfigList)[];

/**
 * Configuration object passed to {@link render} or used as a child config.
 *
 * Known keys (`tagName`, `className`, `classList`, `attributes`, `dataset`, `style`, `children`,
 * `shadowRootMode`, `adoptedStyleSheets`, `namespaceURI`, `on`, `use`) are handled
 * by the renderer. All other keys are treated as element properties and bound reactively; a function nested inside an object value is assigned as is, not bound.
 * A property that is `null` or `undefined` from the start, or on the first run of its function, is not written (`className` and `children` then keep what the element already has), `value` and `selectedIndex` are applied after the other keys, and `multiple` before them.
 *
 * @category Render
 */
export type ElementConfig = {
  /** Tag name. */
  tagName?: string;
  /** CSS class name(s) applied to the element. `null`, `undefined`, and booleans are skipped; strings and numbers are used as is; entries are split on whitespace. */
  className?: ReactiveProperty<ClassName | ClassName[]>;
  /** Alias of `className`; the two share one class list, so set only one of them. */
  classList?: ReactiveProperty<ClassName | ClassName[]>;
  /** Map of HTML attributes to set on the element. Values are converted to strings (`false` becomes `"false"`); `null` or `undefined` removes the attribute. Set boolean attributes such as `disabled` as element properties instead. */
  attributes?: ReactiveProperty<
    Record<string, ReactiveProperty<unknown>> & ThisType<HTMLElement>
  >;
  /** Map of `data-*` attributes to set on the element. Keys are camelCase, as in `element.dataset` (`userId` sets `data-user-id`); a kebab-case key such as `user-id` throws a `SyntaxError`. `null` or `undefined` removes the entry. */
  dataset?: ReactiveProperty<
    Record<string, ReactiveProperty<unknown>> & ThisType<HTMLElement>
  >;
  /** Map of inline CSS styles to apply. Keys are style property names in camelCase (`backgroundColor`) or kebab-case (`background-color`); `null` or `undefined` clears the property. A value with `!important` is ignored, as in `element.style`; use a class or `attributes.style` instead. */
  style?: ReactiveProperty<
    Record<string, ReactiveProperty<unknown>> & ThisType<HTMLElement>
  >;
  /** Child nodes or config objects rendered inside the element. `null`, `undefined`, and booleans are skipped; strings and numbers render as text nodes (`0` is a value). An existing `Node` is inserted as is, unless an equal child is already there: that child is kept instead, and the supplied node is left untouched. A `DocumentFragment` contributes its child nodes, which empties it, so a function must not return the same one again. The children of a `template` go into its `content`, which a `children` diff does not compare, like shadow content. A function may return a signal list as is (`() => state.items`): adding or removing items re-runs it, but a field of a config in the list needs a function of its own. */
  children?: ReactiveProperty<NodeConfig | NodeConfigList>;
  /** Shadow DOM mode for attaching a shadow root to the element. A `children` diff compares only the light DOM, so elements that differ only in shadow content are interchangeable; give them a distinguishing attribute. */
  shadowRootMode?: "open" | "closed";
  /** Style sheets adopted by the shadow root. */
  adoptedStyleSheets?: CSSStyleSheet[];
  /** Explicit namespace URI; when omitted, auto-detected for SVG and MathML, or inherited from the parent element or the {@link render} target. */
  namespaceURI?: string;
  /** Map of event names to handler functions. Includes native DOM events and
   * lifecycle events: `mounted`, `removed`, `updated`. */
  on?: Partial<ElementLifecycle> &
    Record<string, ElementFunction<[event: any]>>;
  /** A tag string, optionally with id and class selectors
   * (e.g., `"div#id1.cls1.cls2"`), HTML markup, or an existing element;
   * takes precedence over `tagName`. A string with a `<` or inner whitespace is
   * markup. In a selector, `.` and `#` always start a new class or id, so set a
   * class that contains one (`p-1.5`) with `className`. Markup yields its first element; markup
   * with no element (such as plain text or a comment) yields an empty `div`,
   * ignoring `tagName`. Markup is parsed as HTML, so an SVG child such as
   * `"<circle/>"` needs `tagName` instead, or an `<svg>` around it in the markup.
   * Render a given element only once:
   * rendering it again attaches its event listeners and bindings a second time. */
  use?: string | Element;
} & Record<string, ReactiveProperty<unknown>> &
  ThisType<HTMLElement>;

/**
 * Lifecycle event handlers for elements, triggered by {@link render}.
 *
 * @category Events
 */
export interface ElementLifecycle {
  /** Fired top-down (this element before its children), the same order as `removed`, when the element is appended to a parent — on both the initial mount and a re-mount. A re-mount also applies the static properties again, so `value: ""` clears what the user typed; bind such a property to a signal instead. Static `children` are kept, not built again. A function that the handler returns is called without arguments when the element is removed, after its `removed` handler; an async handler cannot return one. */
  mounted: ElementFunction<[event: CustomEvent]>;
  /** Fired top-down before cleanup when a `children` update removes the element from a parent; DOM removals such as `el.remove()` do not fire it, nor does removing an element that was inserted with DOM APIs into an already mounted parent (such as into a wrapper built with `document.createElement()` after the wrapper was inserted), which never received `mounted`. Always paired with `mounted`: nodes discarded by a reactive re-render are never inserted, so they are disposed internally without firing it, except on children that already received `mounted` in a `render()` call without a target. */
  removed: ElementFunction<[event: CustomEvent]>;
  /** Fired on the bound element after its property value changes; not fired when a re-run resolves to the same value, for the first applied value, or for a change from a cleared (`null` or `undefined`) binding. For `className`, the values are the applied class names; for `children`, the child nodes in the DOM. */
  updated: ElementFunction<
    [
      event: CustomEvent<{
        /** The name of the changed property. */
        property: string;
        /** The property value before the change. */
        oldValue: unknown;
        /** The property value after the change. */
        newValue: unknown;
      }>,
    ]
  >;
}

/**
 * Checks whether a value is a plain object (including one with a null
 * prototype) or an array.
 */
function isPlainObjectOrArray(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (Array.isArray(value) ||
      [Object.prototype, null].includes(Object.getPrototypeOf(value)))
  );
}

/**
 * Dispatches a custom event on the target element.
 */
function dispatchEvent(
  target: EventTarget,
  event: keyof ElementLifecycle,
  detail?: unknown,
): void {
  target.dispatchEvent(new window.CustomEvent(event, { detail }));
}

/** Neux state kept on a node, under the private {@link STATE} key. */
interface NodeState {
  /**
   * Releases the reactive bindings of an element built by `createNode`, on
   * removal or when the node is discarded without being inserted; a later
   * mount rebuilds them.
   */
  dispose?: () => void;
  /** Rebuilds the bindings of a re-mounted element; runs before its `mounted` event. */
  remount?: () => void;
  /** The shadow root attached by `createNode`, including a closed one that `shadowRoot` hides, or the content of a `template`. */
  shadow?: DocumentFragment;
  /** The `template` whose content this fragment is; the DOM has no link back. */
  host?: Node;
  /**
   * Set while the node is inserted into a parent and not yet removed. Keeps
   * `mounted`/`removed` strictly paired: without it, rebuilding a re-mounted
   * element re-fires `mounted` for a child the re-patch already inserted, and
   * the re-patch diff re-fires `removed` for a child already detached with its
   * parent.
   */
  mounted?: boolean;
}

/** Key of the {@link NodeState} on a node; it is collected with the node. */
const STATE: unique symbol = Symbol();

/** A node that may carry Neux state. */
type StatefulNode = Node & { [STATE]?: NodeState };

/** Returns the state of a node, creating it on first use. */
function stateOf(node: Node): NodeState {
  const stateful = node as StatefulNode;
  return stateful[STATE] ?? (stateful[STATE] = {});
}

/** Returns the content of a `template`, linking the two for the lifecycle cascade. */
function contentOf(template: HTMLTemplateElement): DocumentFragment {
  const { content } = template;
  stateOf(template).shadow = content;
  stateOf(content).host = template;
  return content;
}

/**
 * Nesting depth of the synchronous builds in progress: {@link render} calls,
 * `children` updates, and re-mount rebuilds. A `mounted` request is only *armed*; the
 * whole build flushes top-down once the outermost build finishes, so the event
 * order matches the documented contract (parent before children) instead of
 * the build order (children before parent).
 */
let depth = 0;
/** Nodes armed for `mounted`, flushed by {@link flushMounts}. */
const armed = new Set<Node>();
/**
 * Nodes a `mounted` cascade has yet to reach, at any depth. A handler that
 * removes one first takes it out, so it is neither mounted nor left with live
 * bindings.
 */
const pending = new Set<Node>();

/**
 * Lists the child nodes of a node in tree order: those of its shadow root
 * (attached by Neux or by the element itself), then its light DOM children.
 */
function childNodesOf(node: Node): Node[] {
  const root =
    (node as StatefulNode)[STATE]?.shadow ?? (node as Element).shadowRoot;
  return [...(root?.childNodes ?? []), ...node.childNodes];
}

/**
 * Releases a node's own reactive bindings, and recursively those of its child
 * nodes. Used for a freshly created node that the diff did not keep: it was
 * never inserted into the DOM, so it never received `mounted` — and must not
 * fire `removed` either. Its descendants are disarmed, so none of them receives
 * `mounted` either. Only the children of a supplied element rendered without a
 * target have already received it: they fire `removed`, so a later mount
 * rebuilds their bindings.
 */
function destroyNode(root: Node): void {
  armed.delete(root);
  pending.delete(root);
  const state = (root as StatefulNode)[STATE];
  if (state?.mounted) {
    state.mounted = false;
    dispatchEvent(root, "removed");
  }
  state?.dispose?.();
  for (const child of childNodesOf(root)) destroyNode(child);
}

/** Runs `fn` as a build: `mounted` requests armed inside it fire once the outermost build ends. */
function build<T>(context: object | void, fn: () => T): T {
  depth++;
  try {
    return fn();
  } finally {
    // An effect getter may call `render()`. A throwaway effect keeps it from
    // subscribing to what the handlers read, or missing what they write.
    if (!--depth) effect.call(context, flushMounts)();
  }
}

/**
 * Fires `mounted` on `node` and then, in tree order, on each of its child
 * nodes (shadow-root children included) — a top-down cascade. Text nodes are
 * reached too, so none stays armed after a re-mount rebuilds its children.
 * Reused or already-mounted descendants are skipped, and a `mounted` handler
 * that mutates the child list is respected because the children are
 * snapshotted after the node's own event is dispatched (so children a handler
 * rebuilds are still reached, in order).
 */
function fireMount(node: Node): void {
  const state = stateOf(node);
  if (!pending.delete(node) || state.mounted) return;
  armed.delete(node);
  state.mounted = true;
  try {
    state.remount?.();
  } catch (e) {
    // The node is already inserted, and the nodes after it still need mounting.
    report(e);
  }
  dispatchEvent(node, "mounted");
  const children = childNodesOf(node);
  // The node's own handler removed it, so its children are never mounted.
  if (!state.mounted) return children.forEach(destroyNode);
  for (const child of children) pending.add(child);
  for (const child of children) fireMount(child);
}

/**
 * Fires the armed `mounted` requests once the outermost build ends, top-down,
 * in document order: an armed node is reached by its ancestor's cascade, so by
 * the time its own turn comes it is already mounted and skipped. Nodes the diff
 * dropped were already disarmed by {@link destroyNode}, preserving the
 * `mounted`/`removed` pairing.
 */
function flushMounts(): void {
  // Armed order is children first, as a node is built before its parent. A
  // node below another armed, unmounted node is reached by that ancestor's
  // cascade, so only the roots fire, in build order (document order).
  const nodes = [...armed];
  const roots = nodes.filter((node) => {
    let p: Node | null = node;
    // Only a shadow root leads to its host; `<a>` and `<area>` have a string `host`.
    while (
      (p =
        p.parentNode ??
        (p instanceof window.ShadowRoot
          ? p.host
          : ((p as StatefulNode)[STATE]?.host ?? null)))
    ) {
      if ((p as StatefulNode)[STATE]?.mounted) break;
      if (armed.has(p)) return false;
    }
    return true;
  });
  armed.clear();
  for (const node of nodes) pending.add(node);
  for (const node of roots) fireMount(node);
  // A node that a handler took out with DOM APIs was not reached.
  for (const node of nodes) pending.delete(node);
}

/**
 * Dispatches `removed` on `node`, at most once per insertion, and then, in tree
 * order, on each of its child nodes (shadow-root children included) — the
 * top-down mirror of {@link fireMount}. The cascade passes through nodes that
 * Neux did not build, such as a supplied wrapper element, so the Neux elements
 * inside them still release their bindings.
 */
function unmountNode(node: Node): void {
  const state = (node as StatefulNode)[STATE];
  if (!state?.mounted) {
    // A re-mount arms the children it rebuilds without flushing them.
    if (pending.has(node) || armed.has(node)) destroyNode(node);
    // A wrapper added with DOM APIs was never mounted, but `render()` may have
    // mounted elements inside it.
    else if (!state?.dispose) childNodesOf(node).forEach(unmountNode);
    return;
  }
  state.mounted = false;
  dispatchEvent(node, "removed");
  state.dispose?.();
  for (const child of childNodesOf(node)) unmountNode(child);
}

/**
 * Updates the element's class list by removing all current classes and adding new ones.
 * `null`, `undefined`, and booleans are skipped; entries are split on whitespace.
 * Returns the applied class names without duplicates.
 */
function updateClassList(el: Element, classList: ClassName[]): string[] {
  const names = new Set(
    classList.flatMap((c) =>
      c == null || typeof c === "boolean" ? [] : String(c).split(WHITESPACE_RE),
    ),
  );
  names.delete("");
  el.classList.remove(...el.classList);
  el.classList.add(...names);
  // An empty `class` would make the diff replace the element, as a fresh one has none.
  if (!names.size) el.removeAttribute("class");
  return [...names];
}

/**
 * Returns `prev` when it holds the same items as `next`, so an unchanged list
 * (the child nodes, or the class names) fires no `updated`.
 */
function keepSame(prev: unknown, next: unknown[]): unknown {
  return Array.isArray(prev) &&
    prev.length === next.length &&
    prev.every((item, i) => item === next[i])
    ? prev
    : next;
}

/**
 * Returns a config or map with the functions of its object when it is a signal
 * proxy: the proxy binds them to itself, but their `this` is the element. Other
 * values are still read through the proxy, so nested objects stay reactive.
 */
function unbind(map: Record<string, any>): Record<string, any> {
  const raw = unwrap(map);
  if (raw === map) return map;
  const copy = { ...map };
  for (const key in copy) {
    if (typeof copy[key] === "function") copy[key] = raw[key];
  }
  return copy;
}

/**
 * Copies the list or map that a binding of `root` returned. Called in the
 * tracked getter, so a signal returned as is (`children: () => state.items`)
 * subscribes the binding to its items; the setter's reads are not tracked. A
 * child config is not copied: its fields are bound with functions of their own.
 */
function readCollection(root: string, value: unknown): unknown {
  if (Array.isArray(value))
    return value.flat(root === "children" ? Infinity : 0);
  return root !== "children" && isPlainObjectOrArray(value)
    ? { ...unbind(value as object) }
    : value;
}

/**
 * Creates an element from a tag string with optional id and class selectors,
 * parses one from HTML markup, or returns a given element as is. Registered
 * custom elements are constructed directly.
 */
function createElement(use: unknown, ns?: string | null): Element {
  const { document, Element, customElements } = window;
  const classList: string[] = [];
  let tagName = "div";
  let id: string | undefined;
  let el: Element | undefined;

  if (typeof use === "string") {
    // Surrounding whitespace is not part of a tag or markup.
    const source = use.trim();
    if (HTML_RE.test(source)) {
      // A template accepts any element, such as `<tr>`.
      const template = document.createElement("template");
      template.innerHTML = source;
      const content = document.importNode(template.content, true);
      el = content.firstElementChild ?? undefined;
      el?.remove();
    } else {
      for (const item of source.match(PARSE_TAG_RE) ?? []) {
        if (item[0] === ".") classList.push(item.slice(1));
        else if (item[0] === "#") id = item.slice(1);
        else tagName = item;
      }
    }
  } else if (use instanceof Element) {
    el = use;
  }

  if (!el) {
    const CustomElement = customElements?.get(tagName);
    if (CustomElement) el = new CustomElement();
    else {
      // Resolve namespace: explicit > auto-detect from tag. XHTML is default.
      const resolvedNs =
        (ns !== XHTML_NS && ns) || NS_BY_TAG[tagName.toLowerCase()];
      el = resolvedNs
        ? document.createElementNS(resolvedNs, tagName)
        : document.createElement(tagName);
    }
  }

  if (id) el.id = id;
  if (classList.length) updateClassList(el, classList);

  return el;
}

/** Returns the namespace that children of an element inherit. */
function childNamespace(el: Element): string | null {
  // Children of `foreignObject` are HTML again.
  return el.localName === "foreignObject" ? XHTML_NS : el.namespaceURI;
}

/**
 * Creates a DOM node from a configuration value; an array yields a flat list
 * of nodes, and a value that renders nothing yields `null`. Each element built
 * with bindings is pushed to `created`, so the caller can release the ones it
 * discards; a supplied `Node` is not, as it may be live elsewhere.
 */
function createNode(
  context: object | void,
  config: unknown,
  ns: string | null = null,
  created?: Node[],
): Node | Node[] | null {
  if (config == null || typeof config === "boolean") {
    return null;
  }
  const { document, Node } = window;

  if (config instanceof Node) return config;
  if (typeof config === "string" || typeof config === "number") {
    return document.createTextNode(String(config));
  }
  if (Array.isArray(config)) {
    // A fragment empties into its parent, so its children are diffed and mounted.
    return config.flatMap((item) =>
      item instanceof window.DocumentFragment
        ? [...item.childNodes]
        : (createNode(context, item, ns, created) ?? []),
    );
  }

  if (!isPlainObjectOrArray(config)) return null;

  const {
    use,
    tagName = "div",
    namespaceURI = ns,
    shadowRootMode,
    adoptedStyleSheets,
    on,
    ...rest
  } = unbind(config as object);

  const el = createElement(use || tagName, namespaceURI);
  ns = childNamespace(el);

  const bindings = new Map<string, Array<() => void>>();
  const prevValues = new Map<string, unknown>();
  // Keys applied by each reactive map (`attributes`, `style`, `dataset`), so keys it drops are cleared.
  const mapKeys = new Map<string, Set<string>>();
  // Values of the written properties from before the write, restored once when a binding is cleared.
  const originals = new Map<string, unknown>();
  // Written properties whose write added an attribute, which is removed again on clear.
  const reflected = new Set<string>();

  // Releases all bindings; with `key`, only that one.
  const dispose = (key?: string) => {
    for (const [k, fns] of bindings) {
      if (!key || k === key) {
        for (const fn of fns) fn();
        bindings.delete(k);
      }
    }
  };

  const state = stateOf(el);
  created?.push(el);

  // The node that holds the `children`.
  let target: Node = el;
  if (shadowRootMode) {
    const root = el.attachShadow({ mode: shadowRootMode });
    target = state.shadow = root;
    if (adoptedStyleSheets?.length)
      root.adoptedStyleSheets = adoptedStyleSheets;
  } else if (el instanceof window.HTMLTemplateElement) {
    target = contentOf(el);
  }

  let alive = true;

  // A node removed from the tree may be inserted again later (e.g. a reused
  // instance toggled in and out of a child list). Removal releases its
  // bindings, so a genuine re-mount must rebuild them; otherwise the node
  // would be inert. Skipped on the first mount, where bindings are already live.
  // Runs before the user's listeners so their `mounted` handlers see the
  // rebuilt state. The child cascade is handled by `fireMount`, which walks
  // down after this hook has rebuilt the fresh children.
  state.remount = () => {
    if (alive) return;
    alive = true;
    // Static children are kept as they are now: building them again would repeat
    // the listeners of a `use` element, find a fragment already emptied, and
    // drop what was rendered into the element since.
    if (rest.children != null && typeof rest.children !== "function")
      rest.children = [...target.childNodes];
    // The rebuild may create fresh children. Their `mounted` is only armed:
    // no flush happens here, because this runs inside `fireMount`, whose
    // cascade reaches them after this element's own handlers have run.
    depth++;
    try {
      patchNode(rest);
    } finally {
      depth--;
    }
  };

  if (on) {
    const handlers = unbind(on);
    for (const ev in handlers) {
      if (typeof handlers[ev] !== "function") continue;
      const handler = handlers[ev].bind(el);
      el.addEventListener(
        ev,
        ev === "mounted"
          ? (e) => {
              const stop = handler(e);
              if (typeof stop !== "function") return;
              // The handler may have removed the element itself, so `removed` already fired.
              if (!state.mounted) stop();
              else el.addEventListener("removed", () => stop(), { once: true });
            }
          : handler,
      );
    }
  }

  // Runs after the user's `removed` listeners, or silently for a node that is
  // discarded without being inserted. The child cascade is handled by
  // `unmountNode` and `destroyNode`, after this hook.
  state.dispose = () => {
    alive = false;
    dispose();
  };

  // Re-runs the live bindings, optionally only those with the given property
  // paths (e.g. `"style.color"`). Re-running keeps their creation order, which
  // replacing them would break once signals trigger updates. A removed element
  // holds no bindings, so it ignores the event.
  el.addEventListener("refresh", (e) => {
    // A bubbling event of a descendant is not a request to this element.
    if (e.target !== el) return;
    const keys = (e as CustomEvent).detail;
    for (const [key, fns] of [...bindings]) {
      if (!keys || [keys].flat().includes(key))
        for (const fn of fns) (fn as typeof fn & { [RUN]: () => void })[RUN]();
    }
  });

  // Applies a map value key by key; keys dropped since its last run are
  // cleared, so a non-object value clears only what the map itself applied.
  const patchMap = (value: unknown, subpath: string[], pathKey: string) => {
    const map = isPlainObjectOrArray(value) ? unbind(value as object) : {};
    const keys = new Set(Object.keys(map));
    for (const k of mapKeys.get(pathKey) ?? []) {
      if (!keys.has(k)) patchNode({ [k]: undefined }, subpath);
    }
    mapKeys.set(pathKey, keys);
    patchNode(map, subpath);
  };

  const patchNode = (
    params: Record<PropertyKey, unknown>,
    path: string[] = [],
  ): void => {
    const keys = Object.keys(params);
    // An element's `value` and `selectedIndex` go last: a `select` needs its
    // options first, and an input its `type` and limits, or the value is lost or
    // clamped. `multiple` goes first, or the options keep only one selection.
    if (!path.length) keys.sort((a, b) => orderOf(a) - orderOf(b));

    for (const key of keys) {
      const subpath = [...path, key];
      const pathKey = subpath.join(".");
      const [root, prop] = subpath;
      const getter = params[key];

      const setter = (value: unknown) => {
        let newValue: unknown;
        // Nothing is applied yet, so there is nothing to clear: the element
        // keeps the classes and child nodes it already has.
        if (
          value == null &&
          !prevValues.has(pathKey) &&
          (root === "children" || root === "className" || root === "classList")
        )
          return;
        if (root === "children") {
          // Fresh descendants arm their `mounted`; the build fires them top-down
          // at the outermost boundary instead of during creation (before their parent).
          build(context, () => {
            const created: Node[] = [];
            const added: Node[] = [];
            const removed: Node[] = [];
            try {
              const newNodes = createNode(
                context,
                [value],
                ns,
                created,
              ) as Node[];
              // The DOM may reject a node after others were placed, so from here
              // on there is something to clear.
              prevValues.set(pathKey, prevValues.get(pathKey));
              syncDOM(
                target,
                Array.from(target.childNodes),
                newNodes,
                added,
                removed,
              );
            } finally {
              // The DOM may reject a node midway (one that contains the target),
              // after others were removed or inserted.
              for (const node of removed) unmountNode(node);
              for (const node of added) {
                if (node.parentNode === target) armed.add(node);
              }
              // syncDOM may keep an old node and drop a fresh one (structural
              // match), and a binding that throws aborts the build. A node that
              // never entered the DOM must not fire `removed`; release its
              // bindings silently. Supplied nodes may be live elsewhere and are
              // left alone.
              for (const node of created) {
                if (node.parentNode !== target) destroyNode(node);
              }
            }
          });
          newValue = keepSame(
            prevValues.get(pathKey),
            Array.from(target.childNodes),
          );
        } else if (root === "className" || root === "classList") {
          newValue = keepSame(
            prevValues.get(pathKey),
            updateClassList(el, Array.isArray(value) ? value : [value]),
          );
        } else if (
          root === "attributes" ||
          root === "style" ||
          root === "dataset"
        ) {
          const { style, dataset } = el as HTMLElement;
          if (prop && (root === "attributes" || (style && dataset))) {
            const str = value == null ? undefined : String(value);
            newValue = str;
            if (root === "attributes") {
              if (str === undefined) el.removeAttribute(prop);
              else el.setAttribute(prop, str);
            } else if (root === "dataset") {
              if (str === undefined) delete dataset[prop];
              else dataset[prop] = str;
            } else if (prop.includes("-")) {
              // Kebab-case and custom properties (`--myColor`, case-sensitive)
              // go through the CSS API; an empty value removes the property.
              style.setProperty(prop, str ?? "");
            } else {
              (style as unknown as Record<string, string>)[prop] = str ?? "";
            }
          } else {
            patchMap(value, subpath, pathKey);
          }
          // Clearing the last style property, by key or by map, drops `style=""`.
          if (root === "style" && !style?.length) el.removeAttribute("style");
        } else {
          const props = el as unknown as Record<PropertyKey, unknown>;
          const attr = ATTR_BY_PROP[key] ?? key.toLowerCase();
          if (value != null) {
            const isNew = !originals.has(key) && !el.hasAttribute(attr);
            if (!originals.has(key)) originals.set(key, props[key]);
            props[key] = value;
            // Checked after the write: an attribute that appears later is not ours.
            if (isNew && el.hasAttribute(attr)) reflected.add(key);
            newValue = value;
          } else if (originals.has(key)) {
            // Own properties are deleted; accessors (e.g. `textContent`, or a
            // custom element's whose getter returned `undefined`) are reset.
            const original = originals.get(key);
            originals.delete(key);
            // Removing the added attribute resets a native property. Writing the
            // original instead can throw (`maxLength` rejects its own default, -1)
            // or leave `title=""`, and the diff would then replace the element, as
            // a fresh one has no such attribute.
            const isReflected = reflected.delete(key);
            if (isReflected) el.removeAttribute(attr);
            if (!isReflected || !Object.is(props[key], original)) {
              if (original === undefined && hasOwn(props, key))
                delete props[key];
              else props[key] = original;
              // A custom element may reflect the original too.
              if (isReflected) el.removeAttribute(attr);
            }
          }
        }

        const oldValue = prevValues.get(pathKey);
        if (oldValue !== undefined && !Object.is(newValue, oldValue)) {
          dispatchEvent(el, "updated", {
            property: pathKey,
            oldValue,
            newValue,
          });
        }
        prevValues.set(pathKey, newValue);
      };

      dispose(pathKey);
      if (typeof getter === "function") {
        getOrCreate(bindings, pathKey, () => []).push(
          effect.call(
            context,
            () => {
              const value = getter.call(el);
              return !path.length && COLLECTION_RE.test(key)
                ? readCollection(key, value)
                : value;
            },
            setter,
          ),
        );
      } else if (path.length || getter != null) {
        // A nullish config key is not written, while a nullish map entry clears its key.
        setter(getter);
      }
    }
  };

  patchNode(rest);

  return el;
}

/**
 * Checks whether two nodes are structurally equal, unless only the new one was
 * built by `createNode`: the old one lacks its listeners and bindings.
 */
function isEqual(oldNode: StatefulNode, newNode: StatefulNode): boolean {
  return (
    (!newNode[STATE]?.dispose || !!oldNode[STATE]?.dispose) &&
    oldNode.isEqualNode(newNode)
  );
}

/**
 * Checks whether an old child can stand in for a desired node: the same node,
 * or a structurally equal one, provided the new list does not itself contain
 * the old child (so it is not taken from the entry that reuses it) and the
 * desired node is not already a child (so it keeps its own place). Equal-looking
 * siblings are interchangeable, so a node that must stay distinct needs a
 * distinguishing attribute; `isEqualNode` ignores shadow roots, so shadow
 * content does not tell nodes apart.
 */
function isSame(
  parent: Node,
  oldNode: Node,
  newNode: Node,
  reused: Set<Node>,
): boolean {
  return (
    oldNode === newNode ||
    (!reused.has(oldNode) &&
      newNode.parentNode !== parent &&
      isEqual(oldNode, newNode))
  );
}

/**
 * Returns a key that equal nodes share (the sorted parts of their markup, or
 * their type and text), so old candidates are found by lookup instead of by
 * comparing every pair. Sorting ignores the attribute order, which differs when
 * a binding adds an attribute late. Unequal nodes may share a key, so
 * candidates are still compared.
 */
function keyOf(node: Node): string {
  // Only elements have `outerHTML`; markup never starts like a text key.
  return (
    (node as Element).outerHTML?.split(/[\s>]/u).sort().join(" ") ??
    `${node.nodeType}:${node.nodeValue}`
  );
}

/**
 * Inserts or moves a child. A move within the parent uses `moveBefore` where
 * the browser has it, which keeps the node's focus, animations, and the like;
 * it can reject a node that comes from elsewhere.
 */
function insert(parent: Node, node: Node, ref: Node | null): void {
  const target = parent as Node & {
    moveBefore?: (node: Node, ref: Node | null) => void;
  };
  if (target.moveBefore && node.parentNode === parent)
    target.moveBefore(node, ref);
  else parent.insertBefore(node, ref);
}

/**
 * Synchronizes a parent node's children by diffing old and new node lists.
 * Collects the nodes to insert in `added` and the removed ones in `removed`,
 * which stay valid when the DOM rejects a node.
 */
function syncDOM(
  parent: Node,
  oldList: (Node | null)[],
  newList: Node[],
  added: Node[],
  removed: Node[],
): void {
  let oldStart = 0;
  let newStart = 0;
  let oldEnd = oldList.length - 1;
  let newEnd = newList.length - 1;
  const reused = new Set(newList);

  while (
    oldStart <= oldEnd &&
    newStart <= newEnd &&
    isSame(parent, oldList[oldStart]!, newList[newStart], reused)
  ) {
    oldStart++;
    newStart++;
  }

  while (
    oldStart <= oldEnd &&
    newStart <= newEnd &&
    isSame(parent, oldList[oldEnd]!, newList[newEnd], reused)
  ) {
    oldEnd--;
    newEnd--;
  }

  // Diff remaining nodes. Old nodes that the new list reuses are indexed by
  // identity, the others by key, in list order; a matched one is cleared from
  // `oldList`, so what is left is removed. Keys are serialized markup, so none
  // are computed when one side is empty, as on a first render, an append, or
  // a clear.
  const index = new Map<string, number[]>();
  const positions = new Map<Node, number>();
  for (let j = oldStart; newStart <= newEnd && j <= oldEnd; j++) {
    const node = oldList[j]!;
    if (reused.has(node)) positions.set(node, j);
    else getOrCreate(index, keyOf(node), () => []).push(j);
  }
  const next: Node[] = [];

  for (let i = newStart; i <= newEnd; i++) {
    const newNode = newList[i];
    let existing: Node | null = null;

    const j = positions.get(newNode);
    if (j !== undefined) {
      existing = newNode;
      oldList[j] = null;
    }
    // Otherwise take the first unused old node with the same key that is equal.
    const candidates =
      existing || !index.size ? undefined : index.get(keyOf(newNode));
    const at =
      candidates?.findIndex((k) => isEqual(oldList[k]!, newNode)) ?? -1;
    if (at >= 0) {
      const [k] = candidates!.splice(at, 1);
      existing = oldList[k];
      oldList[k] = null;
    }
    if (!existing) added.push((existing = newNode));
    next.push(existing);
  }

  for (let i = oldStart; i <= oldEnd; i++) {
    const node = oldList[i];
    if (node) removed.push(parent.removeChild(node));
  }

  // Placed after the removals, so a kept node is not moved around one that goes.
  let prev = oldStart > 0 ? oldList[oldStart - 1] : null;
  for (const node of next) {
    const target = prev ? prev.nextSibling : parent.firstChild;
    if (node !== target) insert(parent, node, target);
    prev = node;
  }
}

/**
 * Creates DOM nodes from an array of configurations.
 *
 * @category Render
 *
 * @this {object} Reactive context for signal tracking; defaults to the global context when omitted.
 * @param config An array of node configurations; nested arrays are flattened in order.
 * @param target A parent element, `DocumentFragment`, or CSS selector string to append the results into. A `template` receives them in its `content`. Without a target, or when the selector matches nothing, nothing is appended and the roots do not receive `mounted`; their children do.
 * @returns The created DOM nodes, in order.
 */
export function render<T extends Node[] = Node[]>(
  this: object | void,
  config: NodeConfigList,
  target?: Element | DocumentFragment | string,
): T;

/**
 * Renders nothing for a `boolean`, `null`, or `undefined` configuration.
 *
 * @category Render
 *
 * @this {object} Reactive context for signal tracking; defaults to the global context when omitted.
 * @param config A `boolean`, `null`, or `undefined` value.
 * @param target Ignored.
 * @returns Always `null`.
 */
export function render(
  this: object | void,
  config: boolean | null | undefined,
  target?: Element | DocumentFragment | string,
): null;

/**
 * Creates a DOM node from a configuration value.
 *
 * Handles the following config types:
 * - `Node` — returned as is.
 * - `string` or `number` — becomes a text node.
 * - `Array` — becomes an array of rendered nodes (see the array overload).
 * - `boolean`, `null`, `undefined` — render nothing and return `null`.
 * - `object` — a plain object (or one with a null prototype) is parsed as an {@link ElementConfig} with reactive bindings via effects.
 * - anything else, such as a class instance, `Date`, function, or symbol — render nothing and return `null`; a `children` list skips it.
 *
 * Lifecycle events are dispatched by the render layer (see {@link ElementLifecycle}):
 * - `mounted` — fires top-down (this element before its children), the same order as `removed`, when the element is appended to a parent, on both the initial mount and a re-mount.
 * - `removed` — fires top-down when a `children` update removes the element from a parent. Always paired with `mounted`; nodes never inserted (e.g., replaced by an equal node during re-render) are destroyed silently, except for children that already received `mounted` in a `render()` call without a target.
 * - `updated` — fires when a specific property is updated to a different value; not for its first applied value, nor for a change from a cleared (`null` or `undefined`) binding. For `className`, the old and new values are arrays of the applied class names; for `children`, arrays of the child nodes in the DOM.
 *
 * @category Render
 *
 * @this {object} Reactive context for signal tracking; defaults to the global context when omitted.
 * @param config A node configuration — string, number, Node, or object.
 * @param target A parent element, `DocumentFragment`, or CSS selector string to append the result into. A `template` receives it in its `content`. Without a target, or when the selector matches nothing, nothing is appended and the root does not receive `mounted`; its children do.
 * @returns The created DOM `Node`, appended to the target when one is given. At runtime a `boolean`, `null`, `undefined`, or unsupported config yields `null`; the type is `null` only when that is known statically (see the previous overload).
 *
 * @example
 * ```ts
 * const state = signal({ count: 0 });
 * const el = render({
 *   tagName: "button",
 *   className: () => state.count > 0 ? "active" : "",
 *   textContent: () => `Counter: ${state.count}`,
 *   on: { click: () => state.count++ },
 * }, document.body);
 * // el is `<button>Counter: 0</button>`
 * ```
 */
export function render<T extends Node = Node>(
  this: object | void,
  config: NodeConfig,
  target?: Element | DocumentFragment | string,
): T;

/**
 * Accepts any configuration. TypeScript sees only this overload through
 * `render.call(ctx, …)` and `render.bind(ctx)`, so the result is not typed there.
 *
 * @category Render
 *
 * @this {object} Reactive context for signal tracking; defaults to the global context when omitted.
 * @param config A node configuration, or an array of them.
 * @param target A parent element, `DocumentFragment`, or CSS selector string to append the result into.
 * @returns The created node, an array of nodes for an array, or `null` when nothing is rendered.
 */
export function render(
  this: object | void,
  config: NodeConfig | NodeConfigList,
  target?: Element | DocumentFragment | string,
): any;

export function render(
  this: object | void,
  config: NodeConfig | NodeConfigList,
  target?: Element | DocumentFragment | string,
): Node | Node[] | null {
  return build(this, () => {
    const { document, DocumentFragment, Element, ShadowRoot } = window;
    const found =
      typeof target === "string" ? document.querySelector(target) : target;
    const parent =
      found instanceof window.HTMLTemplateElement ? contentOf(found) : found;
    const ns = parent instanceof Element ? childNamespace(parent) : null;
    const created: Node[] = [];
    const appended: Node[] = [];
    try {
      const el = createNode(this, config, ns, created);
      if (el && parent) {
        // A closed root is hidden from its host, so the lifecycle cascade needs it recorded.
        if (parent instanceof ShadowRoot) stateOf(parent.host).shadow = parent;
        // Arm the root(s); the build fires the whole tree top-down. A fragment
        // empties into the parent, so its children are the roots.
        const nodes = Array.isArray(el)
          ? el
          : el instanceof DocumentFragment
            ? [...el.childNodes]
            : [el];
        for (const node of nodes) {
          const isNew = node.parentNode !== parent;
          parent.appendChild(node);
          if (isNew) appended.push(node);
          armed.add(node);
        }
      }
      return el;
    } catch (e) {
      // The caller gets no nodes to remove, so the bindings built before a
      // throwing binding or a target that rejects a node must not stay live.
      created.forEach(destroyNode);
      for (const node of appended) {
        armed.delete(node);
        parent!.removeChild(node);
      }
      throw e;
    }
  });
}
