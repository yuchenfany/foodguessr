// Builds data/dishes.json and img/* from tools/dishes.source.json.
// For each dish it looks up the lead photo of its English Wikipedia article,
// downloads a 960px copy and records the author and licence for the credit line.
// A dish may set "file" to pick a specific Commons photo instead of the lead image.
// Run: node tools/fetch-images.mjs   (add --force to re-download existing photos)
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');
const UA = 'FoodGuessrBuild/1.0 (static site build script)';
const API = 'https://en.wikipedia.org/w/api.php';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Fetch with patience: Wikimedia answers 429 when asked too quickly.
async function get(url) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.ok) return res;
    if (res.status !== 429 || attempt >= 6) throw new Error(`HTTP ${res.status}`);
    const wait = Number(res.headers.get('retry-after')) || 5 * (attempt + 1);
    await sleep(Math.min(wait, 60) * 1000);
  }
}

async function api(params) {
  const res = await get(API + '?' + new URLSearchParams({ format: 'json', formatversion: '2', ...params }));
  return res.json();
}

const chunks = (arr, n) => arr.length ? [arr.slice(0, n), ...chunks(arr.slice(n), n)] : [];
const stripHtml = s => (s || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();
const exists = p => access(p).then(() => true, () => false);
const norm = s => s.replace(/_/g, ' ');

const source = JSON.parse(await readFile(path.join(root, 'tools/dishes.source.json'), 'utf8'));
await mkdir(path.join(root, 'img'), { recursive: true });
await mkdir(path.join(root, 'data'), { recursive: true });

// 1. Lead image file name for each article, 50 titles per request.
const fileOf = new Map(source.filter(d => d.file).map(d => [d.id, d.file]));
for (const group of chunks(source.filter(d => !d.file), 50)) {
  const q = await api({
    action: 'query', titles: group.map(d => d.wiki).join('|'), redirects: '1',
    prop: 'pageimages', piprop: 'name', pilimit: 'max',
  });
  const alias = new Map();
  for (const m of [...(q.query.normalized || []), ...(q.query.redirects || [])]) alias.set(m.from, m.to);
  const resolve = t => { while (alias.has(t)) t = alias.get(t); return t; };
  const byTitle = new Map(q.query.pages.map(p => [p.title, p.pageimage]));
  for (const d of group) fileOf.set(d.id, byTitle.get(resolve(d.wiki)));
  await sleep(1000);
}

// 2. Thumbnail URL, author and licence for each file.
const infoOf = new Map();
for (const group of chunks([...new Set([...fileOf.values()].filter(Boolean))], 50)) {
  const q = await api({
    action: 'query', titles: group.map(f => 'File:' + f).join('|'),
    prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: '960',
  });
  const alias = new Map((q.query.normalized || []).map(m => [m.to, m.from]));
  for (const p of q.query.pages) {
    const ii = p.imageinfo?.[0];
    if (ii) for (const t of [p.title, alias.get(p.title)].filter(Boolean)) infoOf.set(norm(t), ii);
  }
  await sleep(1000);
}

// 3. Download the photos and write the game data.
const out = [];
const failed = [];
for (const dish of source) {
  try {
    const file = fileOf.get(dish.id);
    if (!file) throw new Error('article has no free lead image');
    const ii = infoOf.get(norm('File:' + file));
    if (!ii) throw new Error('no image info for ' + file);
    const ext = /\.png$/i.test(file) ? 'png' : /\.webp$/i.test(file) ? 'webp' : 'jpg';
    const rel = `img/${dish.id}.${ext}`;
    if (force || !(await exists(path.join(root, rel)))) {
      const res = await get(ii.thumburl || ii.url);
      await writeFile(path.join(root, rel), Buffer.from(await res.arrayBuffer()));
      await sleep(1200);
    }
    const meta = ii.extmetadata || {};
    const { wiki, file: _f, ...rest } = dish;
    out.push({
      ...rest,
      image: rel,
      article: `https://en.wikipedia.org/wiki/${encodeURIComponent(wiki.replace(/ /g, '_'))}`,
      credit: {
        author: stripHtml(meta.Artist?.value).slice(0, 80) || 'Unknown author',
        license: stripHtml(meta.LicenseShortName?.value) || 'See source',
        source: ii.descriptionurl,
      },
    });
    console.log('ok  ', dish.id, '<-', file);
  } catch (err) {
    failed.push(dish.id);
    console.log('FAIL', dish.id, err.message);
  }
}

await writeFile(path.join(root, 'data/dishes.json'), '[\n' + out.map(d => JSON.stringify(d)).join(',\n') + '\n]\n');
console.log(`\n${out.length} dishes written, ${failed.length} failed${failed.length ? ': ' + failed.join(', ') : ''}`);
