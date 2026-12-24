// Builds web/vendor/babylon/ from @babylonjs/core: only the parts in entry.js, minified, split so the
// shaders load when a material first needs them. Run once after changing entry.js or the version:
//   npm i @babylonjs/core@9.40.0 esbuild && node tools/babylon/build.mjs
import { rmSync, copyFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
// esbuild and @babylonjs/core come from the folder this is run in
const req = createRequire(join(process.cwd(), 'x.js'));
const { build } = req('esbuild');
const out = join(here, '..', '..', 'web', 'vendor', 'babylon');
rmSync(out, { recursive: true, force: true });
const res = await build({
  metafile: true,
  entryPoints: { babylon: join(here, 'entry.js') },
  bundle: true, splitting: true, format: 'esm', minify: true, target: 'es2020',
  outdir: out, chunkNames: 'c/[hash]', legalComments: 'none', logLevel: 'info',
  nodePaths: [join(process.cwd(), 'node_modules')],
  // the room runs on WebGL; the WebGPU shader sources would only take up space
  plugins: [{ name: 'no-wgsl', setup(b) {
    b.onResolve({ filter: /ShadersWGSL\// }, (a) => ({ path: a.path, namespace: 'no-wgsl' }));
    b.onLoad({ filter: /.*/, namespace: 'no-wgsl' }, () => ({ contents: 'export {};', loader: 'js' }));
  } }],
});
const core = dirname(req.resolve('@babylonjs/core/package.json'));
copyFileSync(join(core, 'license.md'), join(out, 'LICENSE.md'));
// chunks babylon.js imports right away: the app preloads them before the room opens
const main = Object.entries(res.metafile.outputs).find(([k]) => k.endsWith('/babylon.js'))[1];
const pre = main.imports.filter((i) => i.kind === 'import-statement').map((i) => 'c/' + i.path.split('/').pop());
writeFileSync(join(out, 'preload.json'), JSON.stringify(pre));
