#!/usr/bin/env node
// draws a film page picture by picture, in parallel, and joins the pictures with the sound.
// copy into the film project, whose node_modules must hold `playwright`; joining needs ffmpeg on PATH.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `usage: node render-frames.mjs <page.html[?key=value]> [options]

The page sets window.renderAt = async (seconds) => canvas: it draws that second and returns its canvas.
It reads its size from w and h in the address, for example w=640&h=360. The same second must always give the same picture.

  --to <s>         end second, itself not drawn (required unless --check)
  --from <s>       start second (default 0)
  --fps <n>        pictures a second (default 24)
  --width <px>     delivered width (default 640: a preview)
  --height <px>    delivered height (default 9/16 of the width)
  --ss <k>         draw k times larger and shrink, for smooth edges (default 1; 1.5 for a final render)
  --workers <n>    browsers side by side (default: processor cores minus one)
  --frames <dir>   picture folder (default out/frames); a stopped render goes on from it
  --fresh          empty the picture folder first; needed after any change to the film
  --out <file>     join the pictures into this video
  --audio <file>   sound for the video, taken from second --from on
  --crf <n>        video quality (default 18, near lossless)
  --sheet <file>   also tile the pictures into one contact sheet
  --every <n>      sheet: one picture in n (default 1)
  --cols <n>       sheet: pictures in a row (default 8)
  --crop <w:h:x:y> sheet: only this part of the delivered picture, in pixels
  --check <s,s,s>  only draw these seconds twice, out of order, and fail when a picture differs
  --browser <path> browser to use instead of Playwright's own
  --help           show this text`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function options() {
  const text = { type: 'string' };
  const flag = { type: 'boolean' };
  try {
    // strict: a mistyped option must stop here instead of starting an hour of rendering
    return parseArgs({
      allowPositionals: true,
      options: { to: text, from: text, fps: text, width: text, height: text, ss: text, workers: text, frames: text, fresh: flag, out: text, audio: text, crf: text, sheet: text, every: text, cols: text, crop: text, check: text, browser: text, help: flag },
    });
  } catch (error) {
    return fail(`${error.message}\n\n${HELP}`);
  }
}

function number(values, name, fallback) {
  const value = values[name] === undefined ? fallback : Number(values[name]);
  if (!Number.isFinite(value)) fail(`--${name} must be a number`);
  return value;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm' };

/** serves the project folder to this machine only, because a page opened as a file cannot import modules */
async function serve(root) {
  const server = createServer((request, response) => {
    const path = resolve(root, `.${decodeURIComponent(new URL(request.url, 'http://x').pathname)}`);
    if (!path.startsWith(root + sep) || !existsSync(path) || !statSync(path).isFile()) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    return createReadStream(path).pipe(response);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

async function open(browser, url) {
  const page = await browser.newPage();
  page.on('pageerror', (error) => fail(`[page] ${error.message}`));
  page.on('console', (message) => message.type() === 'error' && console.error(`[page] ${message.text()}`));
  await page.goto(url);
  await page.waitForFunction(() => typeof window.renderAt === 'function', null, { timeout: 120_000 });
  return page;
}

/** draws one second and reads the canvas in the same task, before the browser may clear it */
async function draw(page, seconds, type) {
  const data = await page.evaluate(async ([t, mime]) => (await window.renderAt(t)).toDataURL(mime, 0.97), [seconds, type]);
  return Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
}

function ffmpeg(args) {
  const run = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (run.status !== 0) fail('ffmpeg failed');
}

const { values, positionals } = options();
if (values.help) {
  console.log(HELP);
  process.exit(0);
}
if (positionals.length !== 1) fail(HELP);
const root = process.cwd();
const [path, query] = positionals[0].split('?');
if (!existsSync(join(root, path))) fail(`no such page under ${root}: ${path}`);
if (!values.check && values.to === undefined) fail('--to is required');

const { chromium } = await import('playwright');
const fps = number(values, 'fps', 24);
const width = number(values, 'width', 640);
const height = number(values, 'height', Math.round((width * 9) / 16 / 2) * 2);
const ss = number(values, 'ss', 1);
const from = number(values, 'from', 0);
const server = await serve(root);
const url = `http://127.0.0.1:${server.address().port}/${path}?${query ? `${query}&` : ''}w=${Math.round(width * ss)}&h=${Math.round(height * ss)}`;
// SwiftShader draws WebGL on the processor, so the same film renders on a machine without a graphics card
const launch = () => chromium.launch({ executablePath: values.browser, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

if (values.check) {
  const times = values.check.split(',').map(Number);
  const browser = await launch();
  // a second page draws them backwards, so state left over from the picture before cannot repeat itself
  const rounds = [];
  for (const order of [times, times.toReversed()]) {
    const page = await open(browser, url);
    const hashes = new Map();
    for (const t of order) hashes.set(t, createHash('sha256').update(await draw(page, t, 'image/png')).digest('hex'));
    rounds.push(hashes);
  }
  const differing = times.filter((t) => rounds[0].get(t) !== rounds[1].get(t));
  console.log(differing.length ? `differs at ${differing.join(', ')} s` : `same pictures at ${times.join(', ')} s`);
  await browser.close();
  server.close();
  process.exit(differing.length ? 1 : 0);
}

const first = Math.round(from * fps);
const count = Math.round(number(values, 'to') * fps) - first;
if (count < 1) fail('--to must come after --from');
const folder = resolve(values.frames ?? 'out/frames');
if (values.fresh) rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
// pictures of another size or range must never be joined into this film
const settings = JSON.stringify({ page: positionals[0], fps, width, height, ss, first, count });
const receipt = join(folder, 'settings.json');
if (existsSync(receipt) && readFileSync(receipt, 'utf8') !== settings) fail(`${folder} holds pictures made with other settings; add --fresh or name another --frames folder`);
writeFileSync(receipt, settings);

const file = (index) => join(folder, `${String(index).padStart(6, '0')}.jpg`);
const missing = Array.from({ length: count }, (_, index) => index).filter((index) => !existsSync(file(index)));
const workers = Math.min(Math.max(1, number(values, 'workers', availableParallelism() - 1)), missing.length || 1);
const started = Date.now();
let done = 0;
// neighbouring pictures go to one worker, because simulated hair and cloth are worked out once for each stretch
const share = Math.ceil(missing.length / workers);
await Promise.all(
  Array.from({ length: missing.length ? workers : 0 }, async (_, worker) => {
    const browser = await launch();
    const page = await open(browser, url);
    for (const index of missing.slice(worker * share, (worker + 1) * share)) {
      const picture = await draw(page, (first + index) / fps, 'image/jpeg');
      writeFileSync(`${file(index)}.part`, picture);
      renameSync(`${file(index)}.part`, file(index));
      done += 1;
      if (done % 24 === 0 || done === missing.length) {
        const each = (Date.now() - started) / done / 1000;
        console.log(`${done}/${missing.length} pictures, ${each.toFixed(2)} s each, ${Math.ceil(((missing.length - done) * each) / 60)} min left`);
      }
    }
    await browser.close();
  }),
);
server.close();

const input = ['-framerate', String(fps), '-i', join(folder, '%06d.jpg')];
if (values.out) {
  const sound = values.audio ? ['-ss', String(first / fps), '-i', values.audio, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '256k'] : [];
  ffmpeg([...input, ...sound, '-t', String(count / fps), '-vf', `scale=${width}:${height}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`, '-c:v', 'libx264', '-crf', String(number(values, 'crf', 18)), '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', values.out]);
  console.log(values.out);
}
if (values.sheet) {
  const every = number(values, 'every', 1);
  const cols = number(values, 'cols', 8);
  const rows = Math.ceil(Math.ceil(count / every) / cols);
  // the first picture of each tile row starts at its own index, so a fault found on the sheet has an exact time
  const crop = values.crop ? `scale=${width}:${height},crop=${values.crop},` : '';
  ffmpeg([...input, '-vf', `select=not(mod(n\\,${every})),${crop}scale=${Math.floor(2560 / cols)}:-2,tile=${cols}x${rows}`, '-fps_mode', 'passthrough', '-frames:v', '1', '-q:v', '3', values.sheet]);
  console.log(`${values.sheet}: tile i is second ${from} + i × ${every}/${fps}`);
}
