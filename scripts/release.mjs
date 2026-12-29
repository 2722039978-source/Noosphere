import { run, version } from './desktop-platform.mjs';
import { verifyReleaseRef } from './desktop-release-manifest.mjs';

const git = (...args) => run('git', args, { capture: true });

export function release() {
  const tag = 'v' + version;
  verifyReleaseRef(version, tag, false);
  const ref = 'refs/tags/' + tag;
  const revision = git('rev-parse', 'HEAD');
  if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain', '-uall')) {
    throw Error('Release requires a clean main checkout');
  }
  const remote = git('remote', 'get-url', '--push', '--all', 'origin');
  if (!/^(https:\/\/github\.com\/|git@github\.com:)2722039978-source\/Noosphere(?:\.git)?$/i.test(remote)) {
    throw Error('Unexpected release destination');
  }
  run('git', ['fetch', '--no-tags', 'origin', 'main']);
  git('merge-base', '--is-ancestor', 'FETCH_HEAD', revision);
  const refs = git('ls-remote', 'origin', ref, ref + '^{}');
  const local = git('tag', '--list', tag);
  if (local && git('rev-parse', ref + '^{commit}') !== revision) throw Error('Existing local tag points elsewhere');
  if (refs) {
    const found = new Map(refs.split(/\r?\n/).map(line => line.split('\t').reverse()));
    if ((found.get(ref + '^{}') ?? found.get(ref)) !== revision) throw Error('Existing remote tag points elsewhere');
    console.log('Tag already present. Keeping the published reference.');
  } else if (!local) {
    run('git', ['tag', '-a', tag, revision, '-m', 'Noosphere ' + tag]);
  }
  run('git', ['push', '--atomic', 'origin', revision + ':refs/heads/main', ...(refs ? [] : [ref + ':' + ref])]);
  console.log('Noosphere ' + tag + ' · ' + revision);
  console.log('https://github.com/2722039978-source/Noosphere/actions?query=sha%3A' + revision);
}
