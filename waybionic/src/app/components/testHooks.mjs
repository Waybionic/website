// Lets node --test import the site's .tsx files directly. Import this before any component.
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const stubs = new Map();

// Replaces what one file imports as `specifier` with the given module source.
export function stubImport(importer, specifier, source) {
  stubs.set(`${importer} ${specifier}`, `data:text/javascript,${encodeURIComponent(source)}`);
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? '';
    if (!parent.endsWith('.tsx')) return nextResolve(specifier, context);

    const stub = stubs.get(`${parent.split('/').at(-1)} ${specifier}`);
    if (stub) return { url: stub, shortCircuit: true };
    if (specifier.startsWith('next/')) {
      // Next's entry points are CommonJS, so the component sits on module.exports.default.
      const { url } = nextResolve(`${specifier}.js`, context);
      return { url: `data:text/javascript,${encodeURIComponent(`import entry from '${url}'; export default entry.default;`)}`, shortCircuit: true };
    }
    if (specifier.startsWith('.')) {
      const base = new URL(specifier, parent);
      const extension = ['', '.tsx', '.ts'].find(end => /\.\w+$/.test(base.pathname + end) && existsSync(new URL(base.href + end)));
      if (extension !== undefined) return { url: base.href + extension, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', source: 'export default {};', shortCircuit: true };
    }
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});
