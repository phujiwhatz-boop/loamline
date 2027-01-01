// node tools/dist.mjs [entry.html] — copies exactly the files the game loads into dist/, nothing else. No bundling: dist is readable source.
import fs from 'node:fs'; import path from 'node:path';
const entry = process.argv[2] || 'index.html', root = process.cwd(), out = 'dist'; fs.rmSync(out, { recursive: true, force: true });
const seen = new Set(), todo = [];
const add = f => { f = path.normalize(f); if (!seen.has(f) && fs.existsSync(f)) { seen.add(f); todo.push(f); } };
const html = fs.readFileSync(entry, 'utf8'); for (const m of html.matchAll(/(?:src|href)="([^":]+)"|import\('(\.[^']+)'\)/g)) add(m[1] || m[2]);
while (todo.length) { const f = todo.pop(); if (!/\.(m?js|css)$/.test(f)) continue; const s = fs.readFileSync(f, 'utf8');
  for (const m of s.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"\n]+)['"]/g)) { const i = m[1]; if (i.startsWith('.')) add(path.join(path.dirname(f), i)); else if (i.startsWith('three/addons/')) add('vendor/three/addons/' + i.slice(13)); else if (i === 'three') add('vendor/three/build/three.module.js'); }
  for (const m of s.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)) if (!/^data:/.test(m[1])) add(path.join(path.dirname(f), m[1])); }
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]); walk('assets').forEach(add);
let n = 0; const list = []; const put = (from, to) => { fs.mkdirSync(path.dirname(out + '/' + to), { recursive: true }); fs.copyFileSync(from, out + '/' + to); n += fs.statSync(from).size; list.push({ as: to, path: path.join(root, out, to) }); };
put(entry, 'index.html'); { const f = out + '/index.html'; fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('<script type="importmap">', '<script>globalThis.LOAM_PACKED = true</script>\n<script type="importmap">')); }
for (const f of seen) { if (/\.(glb|bin|mp3|wav)$/.test(f)) { const to = f + '.json', t = JSON.stringify(fs.readFileSync(f).toString('base64')); fs.mkdirSync(path.dirname(out + '/' + to), { recursive: true }); fs.writeFileSync(out + '/' + to, t); n += t.length; list.push({ as: to, path: path.join(root, out, to) }); } else put(f, f); } fs.writeFileSync('dist.json', JSON.stringify(list)); const big = list.map(l => [fs.statSync(l.path).size, l.as]).sort((a, b) => b[0] - a[0]).slice(0, 6);
console.log(list.length, 'files', (n / 1e6).toFixed(1), 'MB', big.map(b => `${b[1]} ${(b[0] / 1e6).toFixed(1)}`).join(', ')); console.log([...new Set(list.map(l => path.extname(l.as)))].join(' '));
