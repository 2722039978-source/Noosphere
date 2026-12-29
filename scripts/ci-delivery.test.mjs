import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkBuild, missingAssets, selectResult, trusted } from './ci-delivery.mjs';
import { matches } from './local-check.mjs';
import { closeAppImage } from './desktop-exit.mjs';
import { manifest, version } from './desktop-platform.mjs';

const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const sha = 'a'.repeat(40);
const owner = { full_name: 'owner/project' };
const targets = ['browser', 'windows-x64', 'linux-x64'];

test('AppImage sends termination only to the live owner, then waits for its launcher to finish cleanup', async () => {
  const desktop = { pid: 12, parent: 11, executable: 'noosphere-deskt' };
  const backend = { pid: 13, parent: 12, executable: 'noosphere-backe' };
  for (const mode of ['closed', 'cleaning', 'busy', 'replaced', 'timeout']) {
    const requests = [], waits = [];
    const stopped = await closeAppImage({
      launcher: 11, desktop, backend,
      snapshot(pid) {
        assert.equal(pid, 11);
        if (waits.length && mode === 'cleaning') return [];
        if (waits.length && mode === 'replaced') return [{ ...desktop, parent: 90 }, backend];
        return [desktop, backend];
      },
      signal: (pid, signal) => requests.push([pid, signal]),
      wait(ms) {
        waits.push(ms);
        return mode === 'closed' || (mode !== 'timeout' && waits.length === 2);
      },
    });
    assert.equal(stopped, mode !== 'timeout');
    assert.deepEqual(waits, mode === 'closed' ? [4000] : [4000, 10000]);
    assert.deepEqual(requests, Array(mode === 'busy' || mode === 'timeout' ? 2 : 1).fill([12, 'SIGTERM']));
  }
});
function fixture(branch = 'main') {
  const run = { head_sha: sha, head_branch: branch, path: '.github/workflows/ci.yml', event: 'push',
    id: 77, repository: owner, head_repository: owner };
  const jobs = targets.map(t => ({ name: t === 'windows-x64' ? 'windows' : t, status: 'completed', conclusion: 'success',
    steps: [{ name: t === 'browser' ? 'Verify Chromium browser regressions' : 'Upload verified package', conclusion: 'success' }] }));
  const artifacts = targets.slice(1).map((t, i) => ({ name: 'noosphere-' + t, id: i + 1, expired: false,
    digest: 'sha256:' + 'c'.repeat(64), workflow_run: { head_sha: sha, id: run.id } }));
  return { run, jobs, artifacts };
}

test('only the exact repository, workflow, commit and trusted pushes are eligible', () => {
  const { run } = fixture();
  const valid = r => trusted(r, owner.full_name, sha, 'v' + version);
  assert.ok(valid(run));
  assert.ok(valid(fixture('v' + version).run));
  for (const change of [{ event: 'pull_request' }, { event: 'workflow_dispatch' }, { head_branch: 'feature' },
    { head_sha: 'b'.repeat(40) }, { path: 'other.yml' }, { head_repository: {} }, { repository: {} }]) {
    assert.equal(valid({ ...run, ...change }), false);
  }
});

test('main first, tag first, simultaneous pushes and a standalone tag each produce one build per target', () => {
  for (const first of ['main', 'v' + version]) {
    for (const target of targets) {
      const entrant = fixture(first);
      for (const job of entrant.jobs) Object.assign(job, { status: 'queued', conclusion: null, steps: [] });
      assert.ok(selectResult(target, [], sha).reason);
      assert.ok(selectResult(target, [entrant], sha).reason);
      // The second job acquires the same lock only after the first finishes.
      const finished = fixture(first);
      assert.equal(selectResult(target, [finished], sha).source, 77);
      for (const job of finished.jobs) job.status = 'in_progress';
      assert.equal(selectResult(target, [finished], sha).wait, 77);
    }
  }
  assert.equal(workflow.match(/group: verified-.*needs.plan.outputs.revision/g).length, 3);
  assert.doesNotMatch(workflow, /needs: \[plan, browser\]|--clobber/);
  assert.match(workflow, /publish_release:[\s\S]*needs: \[browser, windows, unix\][\s\S]*needs.browser.result == 'success'/);
  assert.equal(workflow.match(/contents: write/g).length, 1);
});

test('missing and expired packages invalidate one platform only, a skipped upload cannot attest a result', () => {
  const result = fixture();
  result.artifacts[1].expired = true;
  assert.deepEqual(targets.map(t => !!selectResult(t, [result], sha).source), [true, true, false]);
  result.artifacts.pop();
  assert.match(selectResult('linux-x64', [result], sha).reason, /missing/);
  result.jobs[1].steps[0].conclusion = 'skipped';
  assert.ok(selectResult('windows-x64', [result], sha).reason);
});

test('failures and mismatched digests block promotion with no fallback to older data', () => {
  const failed = fixture();
  failed.jobs[0].conclusion = 'failure';
  assert.throws(() => selectResult('browser', [failed, fixture()], sha), /failed/);
  assert.ok(selectResult('browser', [failed, fixture()], sha, true).reason);
  failed.artifacts[0].workflow_run.head_sha = 'b'.repeat(40);
  assert.throws(() => selectResult('windows-x64', [failed, fixture()], sha), /provenance/);
  failed.artifacts[1].digest = '';
  assert.throws(() => selectResult('linux-x64', [failed], sha), /provenance/);
});

test('native packages require exact version, source, mode, native toolchains and private runtimes', () => {
  const id = 'linux-x64', platform = manifest.targets[id], pins = platform.components;
  const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').trim();
  const rust = read('desktop/rust-toolchain.toml').match(/channel = "([^"]+)"/)[1];
  const go = read('backend/go.mod').match(/^go (\S+)/m)[1];
  const info = { version, target: id, source_dirty: false, source_revision: sha, build_profile: 'release',
    arch: platform.arch, os: platform.os, toolchains: { build_target: platform.rust_triple,
      node: 'v' + read('scripts/build-config/.node-version'), cargo: 'cargo ' + rust + ' (build)', go: 'go version go' + go + ' linux/amd64' },
    codelens_runtime: { python: pins.python.version, archive_sha256: pins.python.source_sha256 },
    rea_runtime: { node: 'v' + pins.node.version, rea: pins.rea.version, archive_sha256: pins.node.source_sha256 } };
  checkBuild(info, id, sha);
  for (const patch of [{ version: 'wrong' }, { source_dirty: true }, { source_revision: 'abc' }, { arch: 'arm64' },
    { build_profile: 'debug' }, { toolchains: {} }, { codelens_runtime: {} }, { rea_runtime: {} }]) {
    assert.throws(() => checkBuild({ ...info, ...patch }, id, sha));
  }
});

test('retry only fills missing draft assets and never overwrites a public or divergent asset', () => {
  const expected = new Map([['one', 'a'], ['two', 'b']]);
  const assets = [{ name: 'one', digest: 'a', state: 'uploaded' }];
  assert.deepEqual(missingAssets(assets, expected, true), ['two']);
  assert.throws(() => missingAssets(assets, expected, false), /incomplete/);
  assets.push({ name: 'two', digest: 'b', state: 'uploaded' });
  assert.deepEqual(missingAssets(assets, expected, false), []);
  assets[0].digest = 'wrong';
  assert.throws(() => missingAssets(assets, expected, true), /Conflicting/);
});

test('local-only matching allows a commit of identical inputs, never a changed output or a failed or interrupted run', () => {
  const record = { revision: 'before', key: 'x', finishedKey: 'x', frontend: 'abc', exitCode: 0, reusable: true };
  const current = { revision: 'after', key: 'x' };
  assert.ok(matches(record, current, 'abc'));
  assert.equal(matches(record, { key: 'changed' }, 'abc'), false);
  assert.equal(matches(record, current, 'changed'), false);
  for (const edit of [{ exitCode: 1 }, { exitCode: null }, { finishedKey: 'changed' }, { reusable: false }]) {
    assert.equal(matches({ ...record, ...edit }, current, 'abc'), false);
  }
});
