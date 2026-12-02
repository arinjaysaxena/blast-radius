// `npm run docs:build`: render README.md, docs/ and the case studies into site-dist/ (GitHub Pages).
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildSite } from './site/build.js';
import { STUDIES } from './site/studies.js';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
// `--registry` also builds the case studies that download real packages from npm (needs the network or a warm cache).
const registry = args.includes('--registry');
const outDir = resolve(root, args.find((a) => !a.startsWith('--')) ?? 'site-dist');
rmSync(outDir, { recursive: true, force: true });
const { pages, cases } = await buildSite({ root, outDir, studies: STUDIES, registry });
console.log(`wrote ${pages.length} pages (${cases.length} case studies) to ${outDir}`);
