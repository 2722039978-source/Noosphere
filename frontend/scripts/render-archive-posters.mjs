/**
 * Run from frontend after build-archive.mjs. All plates come directly from
 * ArchiveScene. The aspect ratios match the two camera framing constraints,
 * so object-fit: contain tracks the geometry even on a very wide screen.
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { writeFile } from 'node:fs/promises';

const server = await createServer({
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.env.QA_BROWSER || undefined });
  // Preserve the original half floats from Three's prefiltered cube atlas.
  const lightPage = await browser.newPage({ viewport: { width: 16, height: 16 } });
  await lightPage.route('**/studio.html', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
  await lightPage.goto(server.resolvedUrls.local[0] + 'studio.html');
  const studio = await lightPage.evaluate(async () => {
    const { ArchiveScene } = await import('/src/features/home/scene/scene.ts');
    const { bakeArchiveStudio } = await import('/src/features/home/scene/archive-studio.ts');
    const scene = new ArchiveScene(document.querySelector('main'));
    const target = bakeArchiveStudio(scene.renderer);
    try {
      const { width, height } = target;
      if (width !== 768 || height !== 1024) throw Error('Check the new PMREM layout before replacing the atlas');
      const data = new Uint16Array(width * height * 4);
      scene.renderer.readRenderTargetPixels(target, 0, 0, width, height, data);
      if (!data.some(value => value > 0x3c00)) throw Error('Studio capture has no HDR samples');
      const compressed = new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'));
      const blob = await new Response(compressed).blob();
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } finally {
      target.dispose();
      scene.dispose();
    }
  });
  const atlas = Buffer.from(studio, 'base64');
  await writeFile('public/assets/archive/studio-pmrem.bin', atlas);
  console.log('public/assets/archive/studio-pmrem.bin', atlas.length);
  await lightPage.close();
  for (const [file, width, height, single, layout] of [
    ['archive-fallback-dark', 2800, 2024, false, 'mobius'],
    ['archive-wave', 2800, 2024, false, 'wave'],
    ['archive-return', 1545, 1490, true, 'wave'],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route('**/poster.html', route => route.fulfill({
      contentType: 'text/html', body: '<style>body { margin: 0 } main { width: 100vw; height: 100vh }</style><main></main>',
    }));
    await page.goto(server.resolvedUrls.local[0] + 'poster.html');
    const data = await page.evaluate(async ({ inspecting, layout }) => {
      const { ArchiveScene } = await import('/src/features/home/scene/scene.ts');
      const scene = new ArchiveScene(document.querySelector('main'));
      try {
        scene.setLayout(layout);
        scene.setReduced(true);
        await scene.load();
        await scene.prepare();
        scene.setInspecting(inspecting);
        if (inspecting) scene.renderer.setPixelRatio(1);
        scene.update(0, true);
        const image = scene.renderer.domElement.toDataURL('image/webp', inspecting ? .92 : .96);
        if (!image.startsWith('data:image/webp;base64,')) throw Error('Missing WebP encoder');
        return image.split(',')[1];
      } finally { scene.dispose(); }
    }, { inspecting: single, layout });
    await page.close();
    const path = 'public/assets/archive/' + file + '.webp';
    const bytes = Buffer.from(data, 'base64');
    await writeFile(path, bytes);
    console.log(path, bytes.length);
  }
} finally {
  await browser?.close();
  await server.close();
}
