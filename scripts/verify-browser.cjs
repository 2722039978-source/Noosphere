const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const frontend = path.resolve(__dirname, '../frontend');
const requireFrontend = createRequire(path.join(frontend, 'package.json'));

async function main() {
  const viteEntry = requireFrontend.resolve('vite/package.json');
  const { createServer } = await import(pathToFileURL(path.join(path.dirname(viteEntry), 'dist/node/index.js')).href);
  const vite = await createServer({ root: frontend, server: { host: '127.0.0.1', strictPort: false, hmr: false, watch: null } });
  try {
    await vite.listen();
    const { port } = vite.httpServer.address();
    const failed = [];
    for (const script of ['tests/notebook-tasks-ui.cjs', '../scripts/task-history-ui.cjs', 'tests/notebook-runtime-status.cjs', 'tests/notebook-model-space.cjs', 'tests/notebook-archive.cjs', 'tests/model-selection-ui.cjs', 'tests/local-model-switch-ui.cjs', 'tests/model-library-ui.cjs', 'tests/model-check-ui.cjs', 'tests/project-knowledge.cjs', '../scripts/agent-delivery-ui.cjs',
      'tests/chat-glass-ui.cjs', 'tests/refinement-ui.cjs', 'tests/modelops-navigation.cjs', 'tests/glass-contrast.cjs',
      'tests/window-drawers.cjs', 'tests/workbench-preferences.cjs', 'tests/archive-theme-ui.cjs',
      'tests/feature-intro.cjs', 'tests/archive-return.cjs', 'tests/workspace-handoff.cjs',
      'tests/current-model-archive.cjs', 'tests/rendered-contrast.cjs', 'tests/collaboration-ui.cjs', 'tests/interaction-replay.cjs', 'tests/language-ui.cjs']) {
      const code = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script], {
          cwd: frontend,
          env: { ...process.env, QA_URL: `http://127.0.0.1:${port}/`, QA_BROWSER: process.env.QA_BROWSER || 'chromium' },
          stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('exit', (status, signal) => signal ? reject(Error(signal)) : resolve(status));
      });
      if (code !== 0) failed.push(`${script} exited with ${code}`);
    }
    if (failed.length) throw Error(failed.join('\n'));
  } finally {
    await vite.close();
  }
}

const suite = process.env.NOOSPHERE_PARENT_SUITE ? main() :
  import('./local-check.mjs').then(({ localCheck }) => localCheck(['node', 'scripts/verify-browser.cjs'], main));
suite.catch(error => { console.error(error); process.exitCode = 1; });
