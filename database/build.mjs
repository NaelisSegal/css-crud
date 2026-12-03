#!/usr/bin/env node
// Builds a database page from its schema.
// Usage: node database/build.mjs database/library     (from the repo root)
//
// Writes the folder's rules.css, view.css and page.xhtml from the schema in its game.mjs
// (database/db.mjs), then runs the engine's build, which writes data.css, state.css, the page
// and its channel sheet. Nothing here works out any data: the stylesheet does that in use.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from '../engine/build.mjs';

const dirs = process.argv.slice(2);
if (!dirs.length) { console.error('usage: node database/build.mjs <folder with game.mjs>'); process.exit(1); }
for (const d of dirs) {
  const dir = path.resolve(d);
  const game = (await import(pathToFileURL(path.join(dir, 'game.mjs')).href)).default;
  for (const [name, text] of Object.entries(game.sources())) fs.writeFileSync(path.join(dir, name), text);
  await build(dir);
}
