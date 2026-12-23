// Runs the real viewer and arm model; only React's scheduler, the DOM and the GPU are faked.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { stubImport } from './testHooks.mjs';

class FakeElement extends EventTarget {
  style = {};
  clientWidth = 640;
  clientHeight = 480;
  get ownerDocument() { return document; }
  setAttribute() {}
  removeAttribute() {}
  appendChild() {}
  remove() {}
  getRootNode() { return this; }
}

class FakeRenderer {
  domElement = new FakeElement();
  shadowMap = {};
  contextLost = false;
  constructor() { renderers.push(this); }
  setPixelRatio() {}
  setClearColor() {}
  setSize() {}
  render() {}
  dispose() {}
  getContext() { return { isContextLost: () => this.contextLost }; }
  forceContextLoss() {
    this.contextLost = true;
    this.domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  }
}

let renderers;
let viewer;
let CADViewer;
let model;

// The hooks the viewer uses, with state, refs and effects kept between renders.
function mount(Component, props) {
  const slots = [];
  let index;
  let dirty;
  let rendering = false;
  let tree;
  const slot = create => slots[index++] ??= create();

  function visit(node, callback) {
    if (Array.isArray(node)) node.forEach(child => visit(child, callback));
    else if (node?.props) {
      callback(node);
      visit(node.props.children, callback);
    }
  }

  function render() {
    if (rendering) return;
    rendering = true;
    do {
      dirty = false;
      index = 0;
      globalThis.viewerTest.hooks = hooks;
      tree = Component(props);
      visit(tree, ({ props: { ref } }) => { if (ref) ref.current ??= new FakeElement(); });
      for (const effect of slots.filter(item => item.pending)) {
        effect.pending = false;
        effect.cleanup?.();
        effect.cleanup = effect.run();
      }
    } while (dirty);
    rendering = false;
  }

  const hooks = {
    useId: () => 'viewer',
    useRef: initial => slot(() => ({ current: initial })),
    useState(initial) {
      const state = slot(() => ({ value: initial }));
      state.set ??= next => {
        state.value = typeof next === 'function' ? next(state.value) : next;
        dirty = true;
        render();
      };
      return [state.value, state.set];
    },
    useEffect(run, deps) {
      const effect = slot(() => ({}));
      if (effect.deps?.every((value, position) => Object.is(value, deps[position]))) return;
      Object.assign(effect, { run, deps, pending: true });
    },
  };

  render();
  return {
    get state() { return tree.props['data-state']; },
    get element() { return tree.props.ref.current; },
    button(name) {
      let found;
      visit(tree, node => {
        if (node.type !== 'button') return;
        const children = [node.props.children].flat();
        if (node.props['aria-label'] === name || children.includes(name)) found = node.props;
      });
      return found;
    },
    unmount() {
      for (const item of slots) item.cleanup?.();
      slots.length = 0;
    },
  };
}

async function waitForState(state, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (viewer.state !== state && Date.now() < deadline) await sleep(5);
  return viewer.state;
}

before(async () => {
  globalThis.viewerTest = { WebGLRenderer: FakeRenderer };
  stubImport('CADViewer.tsx', 'react', `
    const call = name => (...args) => globalThis.viewerTest.hooks[name](...args);
    export const useId = call('useId'), useRef = call('useRef'), useState = call('useState'), useEffect = call('useEffect');
    export default {};
  `);
  stubImport('CADViewer.tsx', 'three', `
    import { Texture } from '${import.meta.resolve('three')}';
    export * from '${import.meta.resolve('three')}';
    export const { WebGLRenderer } = globalThis.viewerTest;
    export class PMREMGenerator {
      fromScene() { return { texture: new Texture(), dispose() {} }; }
      dispose() {}
    }
  `);
  const file = await readFile(new URL('../../../public/models/mechanical_arm-09-21-26.glb', import.meta.url));
  model = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; }
    observe() { this.callback([{ isIntersecting: true }]); }
    disconnect() {}
  };
  ({ default: CADViewer } = await import('./CADViewer.tsx'));
});

beforeEach(() => {
  renderers = [];
  globalThis.document = Object.assign(new EventTarget(), { hidden: false, fullscreenEnabled: true, fullscreenElement: null });
  globalThis.fetch = async () => new Response(model);
});

afterEach(() => viewer.unmount());

test('leaving the page releases the WebGL context', async () => {
  viewer = mount(CADViewer, { modelPath: '/arm.glb' });
  assert.equal(await waitForState('ready'), 'ready');
  viewer.unmount();
  assert.equal(renderers.length, 1);
  assert.equal(renderers[0].contextLost, true);
});

test('a context lost during the download ends in an error that Reload recovers from', async () => {
  const download = Promise.withResolvers();
  globalThis.fetch = (url, { signal }) => {
    signal.addEventListener('abort', () => download.reject(signal.reason));
    return download.promise;
  };
  viewer = mount(CADViewer, { modelPath: '/arm.glb' });
  assert.equal(viewer.state, 'loading');
  renderers[0].forceContextLoss();
  download.resolve(new Response(model));
  // The viewer must never report ready on a lost context, so give the load time to finish.
  assert.equal(await waitForState('ready', 1000), 'error');

  globalThis.fetch = async () => new Response(model);
  viewer.button('Reload arm').onClick();
  assert.equal(await waitForState('ready'), 'ready');
  assert.equal(renderers.length, 2);
  assert.equal(renderers[1].contextLost, false);
});

test('fullscreen can still be left after the context is lost', async () => {
  viewer = mount(CADViewer, { modelPath: '/arm.glb' });
  assert.equal(await waitForState('ready'), 'ready');
  document.fullscreenElement = viewer.element;
  document.dispatchEvent(new Event('fullscreenchange'));
  renderers[0].forceContextLoss();
  assert.equal(viewer.state, 'error');
  assert.equal(viewer.button('Exit fullscreen').disabled, false);
});
