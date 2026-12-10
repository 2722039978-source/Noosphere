import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './load-source.mjs';

const { projectLaunchView, readLaunchView, writeLaunchView } = await loadSource('../src/app/launch-state.ts');

test('project launch resumes a durable view and keeps task IDs intact', () => {
  const storage = new Map();
  const adapter = {
    getItem: key => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  const view = projectLaunchView('project-1', 'C:/Projects/Notebook', {
    pathname: '/chat/tasks', search: '?task=run%2D42&transient=1', hash: '#result',
  });
  assert.deepEqual(view, { workspaceId: 'project-1', pathname: '/chat/tasks', search: '?task=run-42', hash: '#result' });
  writeLaunchView(adapter, view);
  assert.deepEqual(readLaunchView(adapter), view);
  writeLaunchView(adapter, null);
  assert.equal(readLaunchView(adapter), null);
});

test('launch state ignores non-projects, external paths and one-time commands', () => {
  const loc = (pathname, search = '') => ({ pathname, search, hash: '' });
  assert.equal(projectLaunchView('local', '', loc('/chat')), null);
  for (const path of ['/home', '/models/local', '/settings', '//example.test/chat']) {
    assert.equal(projectLaunchView('real', 'C:/Projects/Notebook', loc(path)), null);
  }
  assert.equal(projectLaunchView('real', 'C:/Projects/Notebook', loc('/chat/tasks', '?task=new')).search, '');
  assert.equal(projectLaunchView('real', 'C:/Projects/Notebook', loc('/chat', '?model=instant')).search, '');
  assert.equal(readLaunchView({ getItem: () => 'malformed' }), null);
});
