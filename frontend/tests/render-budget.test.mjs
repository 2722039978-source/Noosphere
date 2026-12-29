import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSource } from './load-source.mjs';
test('slow active frames use elapsed time, but a sleeping archive wakes without a jump', async () => {
  const { motionStep, spring, damp } = await loadSource('../src/features/home/scene/motion.ts');
  assert.equal(motionStep(undefined, 100, false), 0);
  assert.equal(motionStep(2, 1, false), 0);
  assert.equal(motionStep(1, 91, true), .064);
  assert.equal(motionStep(1, 91, false), 1);
  const settleTime = gap => {
    const state = spring(0);
    for (let frame = 1; frame <= 100; frame++) {
      const dt = motionStep((frame - 1) * gap, frame * gap, frame === 1);
      damp(state, 1, 12, dt);
      assert.ok(state.value > 0 && state.value <= 1);
      if (Math.abs(state.value - 1) < .0005 && Math.abs(state.velocity) < .003) return frame * gap;
    }
    throw Error('spring never settled');
  };
  assert.ok(settleTime(.016) < 1);
  assert.ok(settleTime(.25) <= 1.25);
  assert.ok(settleTime(.6) <= 1.8);
  assert.ok(settleTime(2) <= 4);
});
test('software rasterizers skip the transmission pass while hardware can restore full detail',async()=>{
  const {softwareRenderer,archiveBuffers}=await loadSource('../src/features/home/render-budget.ts');
  for(const name of ['ANGLE (Google, Vulkan 1.3 (SwiftShader Device))','llvmpipe (LLVM 18)','Microsoft Basic Render Driver'])
    assert.equal(softwareRenderer(name),true);
  for(const name of ['','ANGLE (Intel, Intel(R) Arc(TM) Graphics)','Apple M2']) assert.equal(softwareRenderer(name),false);
  assert.deepEqual(archiveBuffers(true,true,true),{shadow:512,transmission:0});
  assert.deepEqual(archiveBuffers(false,true,true),{shadow:2048,transmission:1});
  assert.ok(archiveBuffers(false,true,false).transmission < 1);
  assert.ok(archiveBuffers(false,false,false).transmission < archiveBuffers(false,true,false).transmission);
});
test('frame budget detects sustained GPU/RAF stalls even when CPU submission is fast', async()=>{
 const {FrameBudget}=await loadSource('../src/features/home/render-budget.ts');
 const budget=new FrameBudget(); let slow=false;
 for(let n=0;n<55;n++)slow=budget.sample(n*40)||slow;
 assert.equal(slow,true);
 const fast=new FrameBudget();
 for(let n=0;n<120;n++)assert.equal(fast.sample(n*16.67),false);
 fast.reset(); assert.equal(fast.sample(90000),false);
});
test('render size preserves native clarity while bounding high-DPI pixel cost',async()=>{
 const {renderPixelRatio}=await loadSource('../src/features/home/render-budget.ts');
 assert.equal(renderPixelRatio(1280,800,1.25,true),1.25);
 assert.equal(renderPixelRatio(1280,800,1.25,false),1.25);
 assert.ok(renderPixelRatio(3840,2160,2,true)<=1.01);
 assert.equal(renderPixelRatio(900,600,1,true),1);
});
test('inspection resolves subpixel glass detail without taxing the ribbon or upscaling large screens', async () => {
  const { renderPixelRatio } = await loadSource('../src/features/home/render-budget.ts');
  const ratio = renderPixelRatio(1568, 963, 1, true, true);
  assert.ok(ratio >= 1.5 && ratio * ratio * 1568 * 963 <= 3_800_001);
  assert.equal(renderPixelRatio(1568, 963, 1, true, false), 1);
  assert.equal(renderPixelRatio(1568, 963, 1, false, true), 1);
  assert.equal(renderPixelRatio(1568, 963, .5, true, true), .5);
  assert.equal(renderPixelRatio(1280, 800, 2, true, true), 2);
  assert.equal(renderPixelRatio(3840, 2160, 1, true, true), 1);
});
test('decorative budget accepts intentional 30 fps but still detects sustained slower delivery', async()=>{
 const {FrameBudget}=await loadSource('../src/features/home/render-budget.ts');
 const decorative=new FrameBudget(48);
 for(let n=0;n<120;n++)assert.equal(decorative.sample(n*33.34),false);
 decorative.reset(); let slow=false;
 for(let n=0;n<55;n++)slow=decorative.sample(n*60)||slow;
 assert.equal(slow,true);
});

test('recent movement contributes across idle pauses without counting the idle gaps', async () => {
  const { FrameBudget } = await loadSource('../src/features/home/render-budget.ts');
  const budget = new FrameBudget();
  for (const start of [0, 600, 1200]) {
    assert.equal(budget.sample(start), false);
    assert.equal(budget.sample(start + 40), false);
    assert.equal(budget.sample(start + 80), false);
    assert.equal(budget.sample(start + 120), start === 1200);
    budget.pause();
  }
});

test('long idle periods discard old movement samples', async () => {
  const { FrameBudget } = await loadSource('../src/features/home/render-budget.ts');
  const budget = new FrameBudget();
  for (const time of [0, 70, 140, 210]) assert.equal(budget.sample(time), false);
  budget.pause();
  for (const time of [6000, 6070, 6140, 6210]) assert.equal(budget.sample(time), false);
});

test('the repeated archive geometry stays within its triangle budget while retaining the inspection meshes', () => {
  const model = readFileSync(new URL('../public/assets/archive-cassette.glb', import.meta.url));
  const document = JSON.parse(model.toString('utf8', 20, 20 + model.readUInt32LE(12)));
  const triangles = node => document.meshes[node.mesh].primitives
    .reduce((total, primitive) => total + document.accessors[primitive.indices].count / 3, 0);
  const repeated = ['Frosted_Polymer', 'Ivory_Edges', 'Optical_Diffuser', 'Champagne_Index',
    'Titanium_Fasteners', 'Amber_Lightguide'];
  const replacements = new Map(document.nodes.filter(node => node.extras?.archiveArraySurface)
    .map(node => [node.extras.archiveArraySurface, node]));
  for (const surface of ['Ivory_Edges', 'Champagne_Index', 'Titanium_Fasteners']) {
    assert.ok(replacements.has(surface), surface + ' requires separate array geometry');
    const original = document.nodes.find(node => node.name.startsWith(surface + '.'));
    assert.ok(triangles(original) > triangles(replacements.get(surface)), surface + ' keeps its inspection mesh');
  }
  const perCassette = repeated.reduce((total, surface) => {
    const original = document.nodes.find(node => node.name.startsWith(surface + '.'));
    return total + triangles(replacements.get(surface) ?? original);
  }, 0);
  assert.ok(perCassette <= 1600, 'array triangles per cassette: ' + perCassette);
});

test('explicit high quality resolves small rack hardware while auto and low keep their native budgets', async () => {
  const { renderPixelRatio } = await loadSource('../src/features/home/render-budget.ts');
  const high = renderPixelRatio(1568, 963, 1, true, false, true);
  assert.ok(high > 1.4 && high * high * 1568 * 963 <= 3_100_001);
  assert.equal(renderPixelRatio(1568, 963, 1, true, false, false), 1);
  assert.equal(renderPixelRatio(1568, 963, 1, false, false, true), 1);
  assert.equal(renderPixelRatio(1568, 963, .4, true, false, true), .4);
  assert.equal(renderPixelRatio(3840, 2160, 1, true, false, true), 1);
});

test('slow software frames exceeding 250ms trigger auto quality, without counting a tab sleep', async () => {
  const { FrameBudget } = await loadSource('../src/features/home/render-budget.ts');
  const budget = new FrameBudget();
  for (const t of [0, 360, 720]) assert.equal(budget.sample(t), false);
  assert.equal(budget.sample(1080), true);
  budget.pause();
  for (const t of [10000, 10016, 10032]) assert.equal(budget.sample(t), false);
});

test('low quality caps oversized drawing buffers even at native desktop scale', async () => {
  const { renderPixelRatio } = await loadSource('../src/features/home/render-budget.ts');
  const ratio = renderPixelRatio(3840, 2160, 1.5, false);
  assert.ok(3840 * 2160 * ratio * ratio <= 3_000_001);
});

test('only the low software buffer gets the smaller pixel budget', async () => {
  const { renderPixelRatio } = await loadSource('../src/features/home/render-budget.ts');
  const low = renderPixelRatio(1440, 930, 1, false, false, false, true);
  assert.ok(Math.round(1440 * 930 * low ** 2) <= 720000);
  assert.equal(renderPixelRatio(1440, 930, 1, true, false, false, true), 1);
  assert.equal(renderPixelRatio(1440, 930, 1, false), 1);
  assert.equal(renderPixelRatio(900, 600, 1, false, false, false, true), 1);
});
