// `npm run docs:build`: render README.md, docs/ and the case studies into site-dist/ (GitHub Pages).
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildSite } from './site/build.js';
import { STUDIES } from './site/studies.js';

const root = resolve(import.meta.dirname, '..');
const outDir = resolve(root, process.argv[2] ?? 'site-dist');
rmSync(outDir, { recursive: true, force: true });
const { pages, cases } = await buildSite({ root, outDir, studies: STUDIES });
console.log(`wrote ${pages.length} pages (${cases.length} case studies) to ${outDir}`);
