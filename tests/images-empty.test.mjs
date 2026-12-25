import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.TCGSL_CACHE = await mkdtemp(path.join(os.tmpdir(), 'tcgsl-empty-'));
const { configure, getImage } = await import('../server/images.mjs');

// A power cut can leave a file with a name and nothing in it. Served, it would be an empty picture that
// browsers and Cloudflare keep for a year.
test('an empty file in the cache is not a picture', async () => {
  configure({ sets: {}, cards: {} });
  const dir = path.join(process.env.TCGSL_CACHE, 'img', 'logo');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'sv8-160.webp'), '');
  await writeFile(path.join(dir, 'sv9-160.webp'), 'webp');
  assert.equal(await getImage('logo', 'sv8', null, 160), null);
  assert.equal(String((await getImage('logo', 'sv9', null, 160)).buf), 'webp');
});
