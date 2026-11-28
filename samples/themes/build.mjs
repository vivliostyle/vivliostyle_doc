#!/usr/bin/env node
// Build the example documents of the official Vivliostyle Themes
// (https://github.com/vivliostyle/themes) as webpub, so that they can be
// read in Vivliostyle Viewer from https://vivliostyle.org/samples/.
//
// Usage:
//   node samples/themes/build.mjs [path/to/themes] [theme-name ...]
//
// The themes repository must be checked out and its dependencies installed
// (`pnpm install`) beforehand. By default it is looked up at `../themes`
// next to this repository. theme-base is skipped. If theme names (e.g. `theme-academic`) are given,
// only those themes are built.
//
// Each theme's own `vivliostyle.config.js` (the one used by
// `pnpm example:build` in the themes repository) is loaded and only its
// `output` is replaced, so the content and settings stay identical to the
// PDF examples. A theme whose config has several build tasks (e.g.
// theme-gutenberg) gets one subdirectory per task, named after the task's
// first output.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const outRoot = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const themesRoot = path.resolve(
  args[0] && !args[0].startsWith('theme-')
    ? args.shift()
    : path.join(outRoot, '../../../themes'),
);
const only = new Set(args);
const packagesDir = path.join(themesRoot, 'packages/@vivliostyle');

if (!fs.existsSync(packagesDir)) {
  console.error(`Themes repository not found: ${themesRoot}`);
  process.exit(1);
}

const cliEntry = path.join(themesRoot, 'node_modules/@vivliostyle/cli/dist/index.js');
if (!fs.existsSync(cliEntry)) {
  console.error(`Vivliostyle CLI not found. Run \`pnpm install\` in ${themesRoot}`);
  process.exit(1);
}
const { build } = await import(pathToFileURL(cliEntry).href);

// GitHub Pages (Jekyll) does not publish `node_modules` directories, so the
// theme-base files that the webpub copies there are moved to this name.
const MODULES_DIR = 'theme_modules';

const outputName = (task, index) => {
  const output = [task.output].flat()[0];
  const p = typeof output === 'string' ? output : output?.path;
  return p ? path.basename(p, path.extname(p)) : String(index + 1);
};

const renameNodeModules = (dir) => {
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') {
          fs.renameSync(p, path.join(d, MODULES_DIR));
          walk(path.join(d, MODULES_DIR));
        } else {
          walk(p);
        }
      } else if (/\.(css|html|xhtml|json)$/.test(entry.name)) {
        const text = fs.readFileSync(p, 'utf8');
        const replaced = text.replace(/(^|[/'"(\s])node_modules\//g, `$1${MODULES_DIR}/`);
        if (replaced !== text) fs.writeFileSync(p, replaced);
      }
    }
  };
  walk(dir);
};

// The theme packages are copied from the local checkout, which also has the
// (gitignored) `book/` output of their own `pnpm example:build`. Nothing
// references it, so drop it and its entries in publication.json.
const pruneThemeBooks = (dir) => {
  const scopeDirs = path.join(dir, 'themes', MODULES_DIR);
  if (!fs.existsSync(scopeDirs)) return;
  const removed = [];
  for (const scope of fs.readdirSync(scopeDirs)) {
    for (const pkg of fs.readdirSync(path.join(scopeDirs, scope))) {
      const book = path.join(scopeDirs, scope, pkg, 'book');
      if (fs.existsSync(book)) {
        fs.rmSync(book, { recursive: true });
        removed.push(`${path.relative(dir, book).split(path.sep).join('/')}/`);
      }
    }
  }
  const manifestPath = path.join(dir, 'publication.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.resources = manifest.resources?.filter((r) => {
    const url = typeof r === 'string' ? r : r.url;
    return !removed.some((prefix) => url.startsWith(prefix));
  });
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
};

// `size` in vivliostyle.config.js applies only to PDF output, so a webpub of
// a theme that sets its page size there is shown in Vivliostyle Viewer at the
// viewer's default size. If the theme's own CSS does not set
// `--vs-page--size` (used by @vivliostyle/theme-base/page), add it to the
// theme's stylesheet(s) in the webpub, converting `148mm,210mm` to
// `148mm 210mm`.
const applyPageSize = (task, dir) => {
  if (!task.size) return;
  const size = String(task.size).split(',').map((s) => s.trim()).join(' ');
  const styles = [task.theme ?? []]
    .flat()
    .map((t) => (typeof t === 'string' ? t : t?.specifier))
    .filter((t) => typeof t === 'string' && t.endsWith('.css'))
    .map((t) => path.join(dir, t))
    .filter((p) => fs.existsSync(p));
  if (styles.length === 0) {
    console.warn(`  size '${task.size}' is not applied: no theme stylesheet found`);
    return;
  }
  // The theme's local stylesheets (top-level .css files in the webpub, e.g.
  // gutenberg's alice.css and the theme.css it imports)
  const localCss = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.css'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
  if (localCss.some((css) => /--vs-page--size\s*:/.test(css))) return;
  for (const style of styles) {
    fs.appendFileSync(
      style,
      `\n/* Page size from \`size: '${task.size}'\` in vivliostyle.config.js,` +
        ` added by vivliostyle_doc/samples/themes/build.mjs for the webpub */\n` +
        `:root {\n  --vs-page--size: ${size};\n}\n`,
    );
    console.log(`  added --vs-page--size: ${size} to ${path.relative(dir, style)}`);
  }
};

const themes = fs
  .readdirSync(packagesDir)
  // theme-base is a foundation for theme authors, not listed in the gallery
  .filter((name) => name.startsWith('theme-') && name !== 'theme-base')
  .filter((name) => fs.existsSync(path.join(packagesDir, name, 'vivliostyle.config.js')))
  .filter((name) => only.size === 0 || only.has(name))
  .sort();

for (const name of themes) {
  const themeDir = path.join(packagesDir, name);
  const configUrl = pathToFileURL(path.join(themeDir, 'vivliostyle.config.js')).href;
  const tasks = [(await import(configUrl)).default].flat();
  const destDir = path.join(outRoot, name);
  fs.rmSync(destDir, { recursive: true, force: true });

  for (const [index, task] of tasks.entries()) {
    const dest = tasks.length > 1 ? path.join(destDir, outputName(task, index)) : destDir;
    console.log(`Building ${name} -> ${path.relative(outRoot, dest)}`);
    // The outputs of `pnpm example:build` (e.g. `book/`, `book.pdf`) are
    // normally excluded from the copied assets because they are the outputs;
    // since the output is replaced here, exclude them explicitly.
    const originalOutputs = [task.output ?? []]
      .flat()
      .map((o) => (typeof o === 'string' ? o : o.path))
      .map((p) => path.relative(themeDir, path.resolve(themeDir, p)));
    const copyAsset = {
      ...task.copyAsset,
      excludes: [
        ...(task.copyAsset?.excludes ?? []),
        ...originalOutputs.flatMap((p) => [p, `${p}/**`]),
      ],
    };
    await build({
      cwd: themeDir,
      configData: { ...task, copyAsset, output: [{ path: dest, format: 'webpub' }] },
      logLevel: 'info',
    });
    renameNodeModules(dest);
    pruneThemeBooks(dest);
    applyPageSize(task, dest);
  }
}
