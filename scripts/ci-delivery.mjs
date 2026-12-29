import { appendFileSync, closeSync, openSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { aggregate, deliveryPlan, verifyReleaseRef } from './desktop-release-manifest.mjs';
import { json, manifest, root, run, sha256, sourceIdentity, version } from './desktop-platform.mjs';

const env = process.env;
const repo = env.GITHUB_REPOSITORY;
const runId = Number(env.GITHUB_RUN_ID);
const tag = 'v' + version;
const capture = { capture: true };
const sha = () => run('git', ['rev-parse', 'HEAD'], capture);
const gh = (...args) => run('gh', args, { ...capture, timeout: 90_000 });
const api = path => JSON.parse(gh('api', 'repos/' + repo + '/' + path));
const summary = text => {
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n\n');
};

export function trusted(record, repository, revision, releaseTag) {
  return record.path === '.github/workflows/ci.yml' && record.event === 'push'
    && record.repository?.full_name === repository && record.head_repository?.full_name === repository
    && record.head_sha === revision && ['main', releaseTag].includes(record.head_branch);
}

async function timing() {
  const current = api('actions/runs/' + runId);
  const jobs = api('actions/runs/' + runId + '/jobs?filter=latest&per_page=100').jobs;
  const diff = (from, to) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  const table = ['| Job | Queue + dependencies (s) | Execution (s) | Result |', '|---|---:|---:|---|'];
  for (const job of jobs) {
    if (!job.started_at || job.conclusion === 'skipped') continue;
    const execution = diff(job.started_at, job.completed_at ?? new Date().toISOString());
    const result = job.steps?.some(s => s.name === 'Resolve verified result' && s.conclusion === 'success')
      && job.steps.some(s => ['Upload verified package', 'Verify Chromium browser regressions'].includes(s.name)
        && s.conclusion === 'skipped') && job.conclusion === 'success' ? 'reused' : job.conclusion ?? 'running';
    table.push('| ' + job.name + ' | ' + diff(current.run_started_at, job.started_at) + ' | ' + execution + ' | ' + result + ' |');
    for (const step of job.steps ?? []) {
      if (step.started_at && step.completed_at && step.conclusion !== 'skipped' &&
          /Cache |setup-(go|node|python)|Upload verified|Verify draft|Download and verify|Build and package|Package and validate/.test(step.name)) {
        table.push('| ↳ ' + step.name.split('@')[0] + ' | | ' + diff(step.started_at, step.completed_at) + ' | ' + step.conclusion + ' |');
      }
    }
  }
  summary(table.join('\n'));
  const attempt = current.run_attempt;
  if (attempt > 1) {
    const prior = api('actions/runs/' + runId + '/attempts/' + (attempt - 1));
    summary('Attempt ' + attempt + ' · delay after previous attempt: ' + diff(prior.updated_at, current.run_started_at) + 's');
  } else summary('Attempt 1 · no rerun delay');
}

export function selectResult(target, candidates, revision, retry = false) {
  const browser = target === 'browser';
  const name = target === 'windows-x64' ? 'windows' : target;
  const marker = browser ? 'Verify Chromium browser regressions' : 'Upload verified package';
  for (const { run, jobs, artifacts } of candidates) {
    const job = jobs.find(j => j.name === name);
    if (!job) continue;
    // A successful proxy (all heavy steps skipped) is never evidence.
    const step = job.steps?.find(s => s.name === marker);
    if (job.status !== 'completed') {
      if (step?.conclusion === 'success') return { wait: run.id };
      continue; // Other entrants queued on our job-level lock cannot be producers yet.
    }
    if (job.conclusion === 'failure' || job.conclusion === 'timed_out') {
      if (job.steps?.some(s => s.name === 'Resolve verified result' && s.conclusion === 'failure')) continue;
      if (!retry) throw Error(name + ' failed in run ' + run.id + ', rerun the failed job');
      return { reason: 'explicit retry after a failed job' };
    }
    if (job.conclusion !== 'success' || step?.conclusion !== 'success') continue;
    if (browser) return { source: run.id };
    const matches = artifacts.filter(a => a.name === 'noosphere-' + target);
    if (matches.length !== 1 || matches[0].expired) return { reason: 'missing or expired platform package' };
    const artifact = matches[0];
    if (artifact.workflow_run?.head_sha !== (run.event === 'pull_request' ? run.head_sha : revision) || artifact.workflow_run.id !== run.id ||
        !/^sha256:[0-9a-f]{64}$/.test(artifact.digest) || !Number.isSafeInteger(artifact.id)) {
      throw Error('Invalid artifact provenance for ' + target);
    }
    return { source: run.id, artifact };
  }
  return { reason: 'no verified job for this commit' };
}

function snapshot(includeCurrent) {
  const revision = sha();
  const rows = [];
  if (includeCurrent) rows.push(api('actions/runs/' + runId));
  if (env.GITHUB_EVENT_NAME === 'push') {
    const list = api('actions/workflows/ci.yml/runs?event=push&head_sha=' + revision + '&per_page=100');
    rows.push(...list.workflow_runs.filter(r => r.id !== runId && trusted(r, repo, revision, tag)));
    if (rows.some(r => !trusted(r, repo, revision, tag))) throw Error('Untrusted workflow or checkout');
  }
  return rows.map(record => ({
    run: record,
    jobs: api('actions/runs/' + record.id + '/jobs?filter=latest&per_page=100').jobs,
    artifacts: api('actions/runs/' + record.id + '/artifacts?per_page=100').artifacts,
  }));
}

// The GitHub job lock is acquired before this query. Never poll a peer waiting
// for this lock. Allow only bounded REST propagation after a completed upload.
async function resolveResults(targets, final) {
  const revision = sha();
  for (let n = 0; ; n++) {
    const candidates = snapshot(final);
    const results = targets.map(target => selectResult(target, candidates, revision, !final && Number(env.GITHUB_RUN_ATTEMPT) > 1));
    if (!results.some(r => r.wait || (final && !r.source))) return results;
    if (n === 5) throw Error('Could not confirm completed jobs: ' + JSON.stringify(candidates.map(c =>
      [c.run.id, c.jobs.map(j => [j.name, j.status, j.conclusion])])));
    await delay(3000);
  }
}

async function gate(target) {
  const shared = env.GITHUB_EVENT_NAME === 'push' && ['browser', 'windows-x64', 'linux-x64'].includes(target);
  const [match] = shared ? await resolveResults([target], false) : [{ reason: 'isolated native or review job' }];
  const info = api('actions/runs/' + runId);
  const elapsed = Math.max(0, Math.round((Date.now() - Date.parse(info.run_started_at)) / 1000));
  summary(target + ' · ' + (match.source ? 'reuse [run ' + match.source + '](' + env.GITHUB_SERVER_URL + '/' + repo +
    '/actions/runs/' + match.source + ')' : 'execute · ' + match.reason) + ' · ' + elapsed + 's from attempt start (queue, dependencies and setup)');
  appendFileSync(env.GITHUB_OUTPUT, 'build=' + !match.source + '\n');
}

const text = file => readFileSync(join(root, file), 'utf8').trim();
export function checkBuild(info, id, revision) {
  const target = manifest.targets[id];
  const pins = target.components;
  const go = text('backend/go.mod').match(/^go (\S+)/m)[1];
  const rust = text('desktop/rust-toolchain.toml').match(/channel = "([^"]+)"/)[1];
  const tools = info.toolchains;
  if (info.version !== version || info.source_revision !== revision || info.source_dirty !== false
      || info.build_profile !== 'release' || info.target !== id || info.arch !== target.arch || info.os !== target.os
      || tools?.build_target !== target.rust_triple || tools.node !== 'v' + text('scripts/build-config/.node-version')
      || !tools.cargo.startsWith('cargo ' + rust + ' ') || !tools.go.endsWith('go' + go + ' ' + target.go_os + '/' + target.go_arch)
      || info.codelens_runtime?.python !== pins.python.version || info.rea_runtime?.node !== 'v' + pins.node.version
      || info.rea_runtime.rea !== pins.rea.version ||
      info.codelens_runtime.archive_sha256.toLowerCase() !== pins.python.source_sha256.toLowerCase() ||
      info.rea_runtime.archive_sha256.toLowerCase() !== pins.node.source_sha256.toLowerCase()) {
    throw Error('Unmatched version, platform, profile or toolchain for ' + id);
  }
}

// Called on the producing OS, after its native and upgrade tests. Windows
// and Unix may have different working tree line endings for the same Git tree.
async function seal(id) {
  const target = manifest.targets[id];
  const dir = join(root, 'artifacts', version, target.os === 'windows' ? '' : id);
  const info = await json(join(dir, 'build-info.json'));
  const source = await sourceIdentity();
  checkBuild(info, id, source.revision);
  if (source.dirty || source.fingerprint !== info.source_fingerprint) throw Error('Build inputs changed during verification');
  for (const [runtime, component] of [[info.codelens_runtime, 'python'], [info.rea_runtime, 'rea']]) {
    if (runtime.lock_sha256.toLowerCase() !== await sha256(join(root, target.components[component].lock))) {
      throw Error('Runtime lock mismatch: ' + component);
    }
  }
  summary(id + ' · verified ' + source.revision + ' · input fingerprint ' + source.fingerprint);
  appendFileSync(env.GITHUB_OUTPUT, 'directory=' + dir + '\n');
}

async function download(target, result, work) {
  const { artifact, source } = result;
  const zip = join(work, target + '.zip');
  const dir = join(work, 'verified', target);
  await mkdir(dir, { recursive: true });
  const fd = openSync(zip, 'wx');
  try {
    const response = spawnSync('gh', ['api', 'repos/' + repo + '/actions/artifacts/' + artifact.id + '/zip'],
      { stdio: ['ignore', fd, 'inherit'], timeout: 600000 });
    if (response.error || response.status !== 0) throw response.error ?? Error('Artifact download failed: ' + artifact.id);
  } finally { closeSync(fd); }
  if ((await stat(zip)).size !== artifact.size_in_bytes || 'sha256:' + await sha256(zip) !== artifact.digest) {
    throw Error('Actions artifact digest mismatch: ' + artifact.id);
  }
  run('unzip', ['-q', zip, '-d', dir]);
  checkBuild(await json(join(dir, 'build-info.json')), target, sha());
  summary(target + ' · run ' + source + ' · artifact ' + artifact.id + ' · ' + artifact.digest);
}

async function collect() {
  const formal = env.FORMAL === 'true';
  const limited = env.DELIVERY_PLATFORMS === 'windows-linux';
  const { targets } = deliveryPlan(env.DELIVERY_PLATFORMS, formal);
  const [browser, ...packages] = await resolveResults(['browser', ...targets], true);
  summary('Chromium verified in run ' + browser.source);
  const work = await mkdtemp(join(env.RUNNER_TEMP, 'verified-'));
  for (const [i, target] of targets.entries()) await download(target, packages[i], work);
  await aggregate([join(work, 'verified'), 'candidate', ...(formal ? ['--formal-tag', env.GITHUB_REF_NAME]
    : limited ? ['--windows-linux-preview'] : [])]);
}

export function missingAssets(actual, expected, draft) {
  for (const asset of actual) {
    if (asset.state !== 'uploaded' || !expected.has(asset.name) || asset.digest !== expected.get(asset.name)) {
      throw Error('Conflicting existing release asset: ' + asset.name);
    }
  }
  const remaining = [...expected.keys()].filter(name => !actual.some(asset => asset.name === name));
  if (remaining.length && !draft) throw Error('Refusing to change an incomplete public release');
  return remaining;
}

async function publish() {
  verifyReleaseRef(version, env.GITHUB_REF_NAME, false);
  if (env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== 'refs/tags/' + tag ||
      api('commits/' + tag).sha !== sha()) throw Error('Tag no longer points to the verified commit');
  const expected = new Map();
  for (const file of await readdir('candidate')) expected.set(file, 'sha256:' + await sha256(join('candidate', file)));
  const rc = tag.includes('-rc.');
  const view = () => api('releases?per_page=100').find(item => item.tag_name === tag);
  let release = view();
  if (!release) {
    gh('release', 'create', tag, '--draft', '--verify-tag', '--target', sha(), '--title', 'Noosphere ' + tag,
      '--notes-file', 'release-notes.md', ...(rc ? ['--prerelease'] : []));
    release = view();
  }
  if (!release || release.prerelease !== rc) throw Error('Release state does not match tag');
  const missing = missingAssets(release.assets, expected, release.draft);
  if (!release.draft) return summary('Already published with identical files');
  if (missing.length) run('gh', ['release', 'upload', tag, ...missing.map(n => join('candidate', n))]);
  const checked = api('releases/' + release.id);
  if (!checked.draft || checked.tag_name !== tag || missingAssets(checked.assets, expected, true).length ||
      api('commits/' + tag).sha !== sha()) throw Error('Draft verification failed');
  gh('release', 'edit', tag, '--notes-file', 'release-notes.md', '--draft=false', '--prerelease=' + rc);
  summary('Published ' + tag + ' with ' + expected.size + ' verified assets');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const task = process.argv[2];
  if (task === 'gate') await gate(process.argv[3]);
  else if (task === 'seal') await seal(process.argv[3]);
  else if (task === 'collect') await collect();
  else if (task === 'publish') await publish();
  else if (task === 'timing') await timing();
  else throw Error('Expected gate, seal, collect or publish');
}
