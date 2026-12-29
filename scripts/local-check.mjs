import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frontendHash, root, run, sourceIdentity, version } from './desktop-platform.mjs';

const dir = join(root, 'test/cache/checks');
const hash = value => createHash('sha256').update(value).digest('hex');
const recordPath = args => join(dir, hash(JSON.stringify(args)) + '.json');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const enabled = !process.env.CI && !process.env.GITHUB_ACTIONS;
function tool(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 3000, windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : null;
}

// Private tests and staged native inputs can be intentionally gitignored.
// Hash actual code and test bytes and track installed dependency changes.
function extraInputs() {
  const digest = createHash('sha256');
  const names = new Set(run('git', ['ls-files', '-oz', '--ignored', '--exclude-standard', '--',
    'frontend/tests', 'backend', 'scripts'], { capture: true }).split('\0').filter(name =>
    /\.(?:go|ps1|py|mjs|cjs|ts|tsx|rs)$/.test(name) || /\/(fixtures|testdata)\//.test(name)));
  for (const folder of ['desktop/src-tauri/bin', 'desktop/src-tauri/codelens-python', 'desktop/src-tauri/codelens-runtime',
    'desktop/src-tauri/rea-runtime', 'frontend/node_modules', 'desktop/node_modules', '.local/venv']) {
    const base = join(root, folder);
    if (!existsSync(base)) continue;
    function visit(path) {
      for (const entry of readdirSync(join(base, path), { withFileTypes: true })) {
        if (['.vite', '.vite-temp', '.cache', '__pycache__'].includes(entry.name)) continue;
        const child = join(path, entry.name);
        if (entry.isDirectory()) visit(child);
        else if (entry.isFile()) names.add(join(folder, child));
      }
    }
    visit('');
  }
  for (const file of [...names].sort()) {
    const path = join(root, file);
    digest.update(file + '\0');
    if (/node_modules|[\\/]venv[\\/]/.test(file) && !file.endsWith('lock.json')) {
      const stats = statSync(path);
      digest.update(stats.size + ':' + stats.mtimeMs + ':' + stats.ctimeMs);
    } else digest.update(hash(readFileSync(path)));
  }
  return digest.digest('hex');
}

async function snapshot(command) {
  const git = await sourceIdentity();
  const tools = { node: process.version, go: tool(process.env.NOOSPHERE_CHECK_GO || 'go', ['version']),
    python: tool(process.env.NOOSPHERE_CHECK_PYTHON || 'python3', ['--version']),
    cargo: tool(process.env.NOOSPHERE_CHECK_CARGO || 'cargo', ['-V'], join(root, 'desktop')) };
  const host = [process.platform, process.arch, process.versions.modules];
  const switches = Object.keys(process.env).filter(k => /^(QA_|NOOSPHERE_|PLAYWRIGHT_|VITE_|TAURI_|NODE_OPTIONS|GOFLAGS|RUSTFLAGS|CARGO_|GOTOOLCHAIN|PATH$)/i.test(k))
    .sort().map(k => [k, process.env[k]]);
  const state = run('git', ['status', '--porcelain', '-uall'], { capture: true });
  const inputs = { version, command, tools, host, source: git.fingerprint, extra: extraInputs(), env: hash(JSON.stringify(switches)) };
  return { ...inputs, revision: git.revision, dirty: git.dirty, statusDigest: hash(state), key: hash(JSON.stringify(inputs)) };
}

async function output() {
  return existsSync(join(root, 'frontend/dist/index.html')) ? frontendHash() : null;
}

export function matches(record, current, generated) {
  return record?.exitCode === 0 && record.key === current.key && record.finishedKey === current.key
    && record.frontend === generated && record.reusable === true;
}

async function begin(command, force) {
  const start = await snapshot(command);
  const path = recordPath(command);
  const reusable = !command.some(x => /LiveRuntimeInstall|PackagedRoot|live-runtime-install/.test(x)) &&
    !process.env.NOOSPHERE_TEST_RUNTIME_INSTALL && !process.env.NOOSPHERE_TEST_GGUF;
  if (!force && reusable && existsSync(path)) {
    let previous;
    try { previous = read(path); } catch { /* incomplete record */ }
    if (matches(previous, start, await output())) return 'hit';
  }
  mkdirSync(dir, { recursive: true });
  const file = path + '.' + process.pid + '.running';
  const result = { ...start, startedAt: new Date().toISOString(), reusable, exitCode: null };
  writeFileSync(path, JSON.stringify(result));
  writeFileSync(file, JSON.stringify(result));
  return file;
}

// Install only into an unused, per-checkout hook location. Do not change
// core.hooksPath or replace any existing user or framework hook.
function install() {
  if (!enabled || !existsSync(join(root, '.git'))) return;
  if (spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: root }).status !== 1) return;
  const file = resolve(root, run('git', ['rev-parse', '--git-path', 'hooks/pre-push'], { capture: true }));
  if (existsSync(file)) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '#!/bin/sh\nif test -f scripts/local-check.mjs && command -v node >/dev/null; then\n  node scripts/local-check.mjs push || echo "Local record unavailable" >&2\nfi\nexit 0\n',
    { mode: 0o755, flag: 'wx' });
}

async function finish(file, code) {
  const record = read(file);
  const current = await snapshot(record.command);
  Object.assign(record, { exitCode: code, finishedKey: current.key, frontend: await output(), finishedAt: new Date().toISOString() });
  writeFileSync(file, JSON.stringify(record, null, 2));
  renameSync(file, recordPath(record.command));
}

export async function localCheck(command, execute) {
  if (!enabled || !existsSync(join(root, '.git'))) return execute();
  const file = await begin(command, process.env.NOOSPHERE_FRESH === '1');
  if (file === 'hit') return console.log('Reusing equivalent local result:', ...command);
  let code = 1;
  try { await execute(); code = 0; } finally { await finish(file, code); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, ...args] = process.argv.slice(2);
  if (action === 'install') install();
  else if (action === 'begin') console.log(await begin(args.slice(1), args[0] === 'True'));
  else if (action === 'finish') await finish(args[0], Number(args[1]));
  else if (action === 'push' && existsSync(dir)) {
    // Advisory only. A push never launches a test or promotes a local record.
    const source = await sourceIdentity();
    const count = readdirSync(dir).filter(p => p.endsWith('.json')).filter(p => {
      const r = read(join(dir, p));
      return r.source === source.fingerprint && r.exitCode === 0 && r.key === r.finishedKey;
    }).length;
    console.log('Local test records matching source: ' + count + '. Remote verification is independent.');
  }
}
