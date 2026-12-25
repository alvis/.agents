#!/usr/bin/env node
// draws a film page picture by picture, in parallel, and joins the pictures with the sound.
// copy into the film project, whose node_modules must hold `playwright`; joining needs ffmpeg on PATH.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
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
  --fresh          empty the picture folder first; needed after a change that touches the whole film
  --redraw <a-b>   draw again only the pictures from second a up to, but not at, second b; also 3-4.5,60-61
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

function readOptions() {
  const text = { type: 'string' };
  const flag = { type: 'boolean' };
  try {
    // strict: a mistyped option must stop here instead of starting an hour of rendering
    return parseArgs({
      allowPositionals: true,
      options: { to: text, from: text, fps: text, width: text, height: text, ss: text, workers: text, frames: text, fresh: flag, redraw: text, out: text, audio: text, crf: text, sheet: text, every: text, cols: text, crop: text, check: text, browser: text, help: flag },
    });
  } catch (error) {
    return fail(`${error.message}\n\n${HELP}`);
  }
}

const isNumber = (text) => text.trim() !== '' && Number.isFinite(Number(text));

/** reads one option as a number and stops when it is outside what the option can mean */
function readNumber(values, name, { fallback, test = () => true, need = 'a number' }) {
  const text = values[name] ?? String(fallback);
  if (!isNumber(text) || !test(Number(text))) fail(`--${name} must be ${need}: ${text}`);
  return Number(text);
}

/** reads `a-b,c-d` as pairs of seconds inside the film */
function readRanges(text, from, to) {
  return text.split(',').map((range) => {
    const ends = range.split('-');
    const [start, end] = ends.map(Number);
    if (ends.length !== 2 || !ends.every(isNumber) || start < from || end > to || start >= end) fail(`--redraw must be ranges such as 35-37.5 between ${from} and ${to} s: ${range}`);
    return [start, end];
  });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm' };

/** serves the project folder to this machine only, because a page opened as a file cannot import modules */
async function serve(root) {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://x');
    // every browser asks for this icon; a 404 here would look like a missing texture
    if (pathname === '/favicon.ico') return response.writeHead(204).end();
    const path = resolve(root, `.${decodeURIComponent(pathname)}`);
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
  // the browser's own line about a failed file leaves out which one, so the two handlers below name it instead
  page.on('console', (message) => message.type() === 'error' && !message.text().startsWith('Failed to load resource') && console.error(`[page] ${message.text()}`));
  page.on('response', (response) => response.status() >= 400 && console.error(`[page] ${response.status()} ${response.url()}`));
  page.on('requestfailed', (request) => console.error(`[page] ${request.failure()?.errorText ?? 'failed'} ${request.url()}`));
  await page.goto(url);
  await page.waitForFunction(() => typeof window.renderAt === 'function', null, { timeout: 120_000 });
  return page;
}

/** draws one second and reads the canvas in the same task, before the browser may clear it */
async function draw(page, seconds, type) {
  const data = await page.evaluate(async ([t, mime]) => (await window.renderAt(t)).toDataURL(mime, 0.97), [seconds, type]);
  return Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
}

function runFfmpeg(args) {
  const run = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (run.status !== 0) fail('ffmpeg failed');
}

const { values, positionals } = readOptions();
if (values.help) {
  console.log(HELP);
  process.exit(0);
}
if (positionals.length !== 1) fail(HELP);
const root = process.cwd();
const [path, query] = positionals[0].split('?');
if (!existsSync(join(root, path))) fail(`no such page under ${root}: ${path}`);
if (!values.check && values.to === undefined) fail('--to is required');

// every option is read before the first picture, so that a mistake costs a second and not a finished render
const positive = { test: (value) => value > 0, need: 'a number above 0' };
const whole = { test: (value) => Number.isInteger(value) && value > 0, need: 'a whole number above 0' };
// H.264 video in yuv420p stores one color for every 2 × 2 pixels, so it has no odd sizes
const even = { test: (value) => value > 0 && value % 2 === 0, need: 'an even number above 0' };
const fps = readNumber(values, 'fps', { fallback: 24, ...positive });
const width = readNumber(values, 'width', { fallback: 640, ...even });
const height = readNumber(values, 'height', { fallback: Math.round((width * 9) / 16 / 2) * 2, ...even });
const ss = readNumber(values, 'ss', { fallback: 1, ...positive });
const from = readNumber(values, 'from', { fallback: 0, test: (value) => value >= 0, need: '0 or more' });
const wanted = readNumber(values, 'workers', { fallback: Math.max(1, availableParallelism() - 1), ...whole });
const crf = readNumber(values, 'crf', { fallback: 18, test: (value) => value >= 0 && value <= 51, need: 'from 0 to 51' });
const every = readNumber(values, 'every', { fallback: 1, ...whole });
const cols = readNumber(values, 'cols', { fallback: 8, ...whole });
const times = values.check?.split(',') ?? [];
if (!times.every(isNumber)) fail(`--check must be seconds such as 3.2,69,50: ${values.check}`);
if (values.crop && !/^\d+:\d+:\d+:\d+$/.test(values.crop)) fail(`--crop must be w:h:x:y in pixels: ${values.crop}`);
if (values.audio && !existsSync(values.audio)) fail(`no such sound: ${values.audio}`);
if (values.fresh && values.redraw) fail('--fresh draws every picture again, so leave out --redraw');
if ((values.out || values.sheet) && spawnSync('ffmpeg', ['-version']).status !== 0) fail('ffmpeg is not on PATH; --out and --sheet need it');

// the first picture at or after a second; the allowance keeps a product such as 1.1 × 30 from landing a whole picture later
const pictureFrom = (seconds) => Math.ceil(seconds * fps - 1e-6);
const first = Math.round(from * fps);
const to = values.check ? from : readNumber(values, 'to', { test: (value) => Math.round(value * fps) > first, need: 'at least one picture after --from' });
const count = Math.round(to * fps) - first;
const ranges = values.redraw && !values.check ? readRanges(values.redraw, from, to) : [];
for (const [start, end] of ranges) if (pictureFrom(start) >= pictureFrom(end)) fail(`--redraw ${start}-${end} holds no picture at ${fps} a second`);

const { chromium } = await import('playwright');
const server = await serve(root);
const url = `http://127.0.0.1:${server.address().port}/${path}?${query ? `${query}&` : ''}w=${Math.round(width * ss)}&h=${Math.round(height * ss)}`;
// SwiftShader draws WebGL on the processor, so the same film renders on a machine without a graphics card
const launch = () => chromium.launch({ executablePath: values.browser, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

if (values.check) {
  const seconds = times.map(Number);
  const browser = await launch();
  // a second page draws them backwards, so state left over from the picture before cannot repeat itself
  const rounds = [];
  for (const order of [seconds, seconds.toReversed()]) {
    const page = await open(browser, url);
    const hashes = new Map();
    for (const t of order) hashes.set(t, createHash('sha256').update(await draw(page, t, 'image/png')).digest('hex'));
    rounds.push(hashes);
  }
  const differing = seconds.filter((t) => rounds[0].get(t) !== rounds[1].get(t));
  console.log(differing.length ? `differs at ${differing.join(', ')} s` : `same pictures at ${seconds.join(', ')} s`);
  await browser.close();
  server.close();
  process.exit(differing.length ? 1 : 0);
}

const folder = resolve(values.frames ?? 'out/frames');
if (values.fresh) rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
// pictures of another size or range must never be joined into this film
const settings = JSON.stringify({ page: positionals[0], fps, width, height, ss, first, count });
const receipt = join(folder, 'settings.json');
if (existsSync(receipt) && readFileSync(receipt, 'utf8') !== settings) fail(`${folder} holds pictures made with other settings; add --fresh or name another --frames folder. to draw some seconds again, keep the settings and add --redraw`);
writeFileSync(receipt, settings);
for (const target of [values.out, values.sheet]) if (target) mkdirSync(dirname(resolve(target)), { recursive: true });

const file = (index) => join(folder, `${String(index).padStart(6, '0')}.jpg`);
// deleting first means that a stopped redraw goes on like any other render, without --redraw
for (const [start, end] of ranges) for (let index = Math.max(0, pictureFrom(start) - first); index < pictureFrom(end) - first; index += 1) rmSync(file(index), { force: true });
const missing = Array.from({ length: count }, (_, index) => index).filter((index) => !existsSync(file(index)));
const workers = Math.min(wanted, missing.length || 1);
const started = Date.now();
let done = 0;
// neighboring pictures go to one worker, because simulated hair and cloth are worked out once for each stretch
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
  runFfmpeg([...input, ...sound, '-t', String(count / fps), '-vf', `scale=${width}:${height}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`, '-c:v', 'libx264', '-crf', String(crf), '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', values.out]);
  console.log(values.out);
}
if (values.sheet) {
  const rows = Math.ceil(Math.ceil(count / every) / cols);
  // the first picture of each tile row starts at its own index, so a fault found on the sheet has an exact time
  const crop = values.crop ? `scale=${width}:${height},crop=${values.crop},` : '';
  runFfmpeg([...input, '-vf', `select=not(mod(n\\,${every})),${crop}scale=${Math.floor(2560 / cols)}:-2,tile=${cols}x${rows}`, '-fps_mode', 'passthrough', '-frames:v', '1', '-q:v', '3', values.sheet]);
  console.log(`${values.sheet}: tile i is second ${from} + i × ${every}/${fps}`);
}
