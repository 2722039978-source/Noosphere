import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Matrix3, Matrix4, Object3D, Vector3 } from 'three';
import { OBB } from 'three/addons/math/OBB.js';
import { loadSource } from './load-source.mjs';

const {
  createArchiveLoop, LOOP_ADDRESSES, LAMINA_SCALE, LIFT_DISTANCE, LIFT_SCALE, PROJECT_SCALE, PROJECT_SLOTS, ARCHIVE_CASSETTES,
} = await loadSource('../src/features/home/scene/archive-loop.ts');
const glb = readFileSync(new URL('../public/assets/archive-cassette.glb', import.meta.url));
const specification = JSON.parse(readFileSync(new URL('../src/features/home/scene/instrument.json', import.meta.url), 'utf8'));
const jsonSize = glb.readUInt32LE(12);
const document = JSON.parse(glb.toString('utf8', 20, 20 + jsonSize));

function accessor(id) {
  const a = document.accessors[id];
  const view = document.bufferViews[a.bufferView];
  const Type = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
  const size = { SCALAR: 1, VEC3: 3 }[a.type];
  assert.ok(Type && size && (!view.byteStride || view.byteStride === Type.BYTES_PER_ELEMENT * size), 'expected packed GLB geometry');
  return new Type(glb.buffer, glb.byteOffset + 28 + jsonSize + (view.byteOffset ?? 0) + (a.byteOffset ?? 0), a.count * size);
}

test('the inspection instrument has finite geometry, valid indices and physically separate optical parts', () => {
  const primary = document.scenes[document.scene].nodes;
  const proxy = document.scenes.find((_, i) => i !== document.scene).nodes;
  assert.ok(primary.every(i => !document.nodes[i].extras?.archiveArraySurface));
  assert.ok(proxy.length > 0 && proxy.every(i => document.nodes[i].extras.archiveArraySurface));
  const names = new Set();
  for (const node of document.nodes) {
    if (!node.extras?.archiveArraySurface) names.add(node.name.split('.')[0]);
    for (const part of document.meshes[node.mesh].primitives) {
      const p = accessor(part.attributes.POSITION);
      const normals = accessor(part.attributes.NORMAL);
      const indices = accessor(part.indices);
      assert.equal(indices.length % 3, 0);
      assert.equal(p.length, normals.length);
      assert.ok(indices.every(index => 3 * index < p.length), node.name + ' vertex index');
      assert.ok(p.every(Number.isFinite) && normals.every(Number.isFinite), node.name + ' vertex data');
      const a = new Vector3(), ab = new Vector3(), ac = new Vector3();
      const mean = new Vector3(), tmp = new Vector3();
      for (let i = 0; i < indices.length; i += 3) {
        const ia = 3 * indices[i], ib = 3 * indices[i + 1], ic = 3 * indices[i + 2];
        a.fromArray(p, ia);
        ab.fromArray(p, ib).sub(a);
        ac.fromArray(p, ic).sub(a);
        const face = ab.cross(ac);
        mean.fromArray(normals, ia).add(tmp.fromArray(normals, ib)).add(tmp.fromArray(normals, ic));
        assert.ok(face.lengthSq() > 4e-28, node.name + ' collapsed triangle ' + i / 3);
        assert.ok(face.dot(mean) >= -.3 * face.length(), node.name + ' reversed shading ' + i / 3);
      }
      for (let i = 0; i < normals.length; i += 3) {
        const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
        assert.ok(Math.abs(len - 1) < .002, node.name + ' normal ' + i / 3);
      }
    }
  }
  for (const name of ['Optical_Core', 'Subsurface_Optics', 'Crystal_Nodes', 'Molecular_Link', 'Scale_Mark',
    'Printed_Label', 'Service_Plate', 'Index_Latch', 'Titanium_Fasteners', 'Amber_Lightguide']) {
    assert.ok(names.has(name), name);
  }
});

test('the optical beads fit the actual case and match the shader intersection surfaces', () => {
  const { atoms, bonds, ceramicFace, lidInside, ring } = specification;
  const vertices = name => {
    const node = document.nodes.find(node => node.name === name + '.001');
    return accessor(document.meshes[node.mesh].primitives[0].attributes.POSITION);
  };
  const extremum = (name, combine) => {
    const p = vertices(name);
    let z = p[2];
    for (let i = 5; i < p.length; i += 3) z = combine(z, p[i]);
    return z;
  };
  assert.ok(Math.abs(extremum('Internal_Ceramic', Math.max) - ceramicFace) < 1e-6);
  assert.ok(Math.abs(extremum('Frosted_Polymer', Math.min) - lidInside) < 1e-6);
  const positions = vertices('Crystal_Nodes');
  const seen = new Set();
  for (let i = 0; i < positions.length; i += 3) {
    const index = atoms.findIndex(([x, y, z, r]) =>
      Math.abs(Math.hypot(positions[i] - x, positions[i + 1] - y, positions[i + 2] - z) - r) < .0002);
    assert.ok(index >= 0, 'glass and refraction radii diverge at vertex ' + i / 3);
    seen.add(index);
  }
  assert.equal(seen.size, atoms.length);
  for (let i = 0; i < atoms.length; i++) {
    const [x, y, z, r] = atoms[i];
    assert.ok(z - r >= ceramicFace + .005 && z + r <= lidInside - .005, 'glass clearance for bead ' + i);
    const torus = Math.hypot(ring.radius - Math.hypot(x - ring.cx, y - ring.cy), z - ring.cz);
    assert.ok(torus > ring.tube + r, 'intersects glass tube at bead ' + i);
    for (let j = i + 1; j < atoms.length; j++) {
      const [a, b, c, radius] = atoms[j];
      assert.ok(Math.hypot(x - a, y - b, z - c) > radius + r, 'overlapping beads ' + i + ', ' + j);
    }
    assert.ok(bonds.some(pair => pair.includes(i)), 'unconnected bead ' + i);
  }
});

test('the 3D loop closes without a frame flip or plate collisions at any selected slot', () => {
  const cells = createArchiveLoop();
  assert.equal(cells.length, ARCHIVE_CASSETTES);
  const edge = document.nodes.find(node => node.extras?.archiveArraySurface === 'Ivory_Edges');
  const { min, max } = document.accessors[document.meshes[edge.mesh].primitives[0].attributes.POSITION];
  const half = new Vector3().fromArray(max).sub(new Vector3().fromArray(min)).multiplyScalar(.5);
  for (const cell of cells) {
    const next = cells[(cell.index + 1) % cells.length];
    assert.ok(cell.orientation.angleTo(next.orientation) < .21, 'continuous twist at ' + cell.index);
    assert.ok(cell.position.distanceTo(next.position) < .27, 'continuous spacing at ' + cell.index);
    assert.ok(cell.thickness > 0);
  }
  for (const active of [-1, ...PROJECT_SLOTS]) {
    const volumes = cells.map(cell => {
      const selected = cell.index === active;
      const slot = PROJECT_SLOTS.includes(cell.index);
      const scale = LAMINA_SCALE * (1 + (slot ? PROJECT_SCALE : 0) + (selected ? LIFT_SCALE : 0));
      const offset = new Vector3(selected ? -LIFT_DISTANCE : 0, 0, 0).applyQuaternion(cell.orientation);
      const basis = new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(cell.orientation));
      return new OBB(offset.add(cell.position), half.clone().multiply(new Vector3(scale, scale, LAMINA_SCALE * cell.thickness)), basis);
    });
    for (let i = 0; i < cells.length; i++) {
      for (let j = i + 1; j < cells.length; j++) {
        assert.ok(!volumes[i].intersectsOBB(volumes[j]), 'intersection of ' + i + ' and ' + j + ' while selecting ' + active);
      }
    }
  }
});

test('the local studio uses an intact linear half-float atlas and both camera plates are available', () => {
  const asset = name => readFileSync(new URL('../public/assets/archive/' + name, import.meta.url));
  const studio = gunzipSync(asset('studio-pmrem.bin'));
  assert.equal(studio.length, 768 * 1024 * 4 * 2);
  const values = new Uint16Array(studio.buffer, studio.byteOffset, studio.length / 2);
  assert.ok(values.every(n => (n & 0x7c00) !== 0x7c00), 'the light map must not contain infinities or NaN');
  assert.ok(values.some(n => n > 0x3c00 && n < 0x7c00), 'preserve bright studio highlights above one');
  for (const file of ['archive-fallback-dark.webp', 'archive-wave.webp', 'archive-return.webp']) {
    const plate = asset(file);
    assert.equal(plate.toString('ascii', 8, 12), 'WEBP');
  }
});


const { ArchiveLayouts } = await loadSource('../src/features/home/scene/archive-layouts.ts');
const { archiveLayout } = await loadSource('../src/features/home/scene/project-archive.ts');

test('the wave is the default and both rigs have unique addresses for every recent project', () => {
  for (const input of [undefined, null, 'wave', 'invalid', false, {}, 1]) assert.equal(archiveLayout(input), 'wave');
  assert.equal(archiveLayout('mobius'), 'mobius');
  const cells = createArchiveLoop();
  assert.equal(cells.length, 5 * 32);
  assert.equal(new Set(cells.map(c => c.field.lane * 32 + c.field.row)).size, cells.length);
  assert.deepEqual(cells[0].field, { lane: 2, row: 12 });
  assert.equal(PROJECT_SLOTS.length, 12);
  assert.equal(LOOP_ADDRESSES.length, 48);
  assert.equal(new Set(LOOP_ADDRESSES).size, 48);
  for (const i of PROJECT_SLOTS) assert.ok(LOOP_ADDRESSES.includes(i));
});

test('the mounted cases have full-depth shells, matching mechanisms and complete optical parts', () => {
  const byPart = new Map(document.nodes.filter(n => n.extras?.archiveArraySurface)
    .map(n => [n.extras.archiveArraySurface, n]));
  let cost = 0;
  for (const [name, node] of byPart) {
    const mesh = document.meshes[node.mesh].primitives[0];
    const p = accessor(mesh.attributes.POSITION);
    const n = accessor(mesh.attributes.NORMAL);
    const i = accessor(mesh.indices);
    assert.ok(p.every(Number.isFinite) && n.every(Number.isFinite), name);
    assert.ok(i.every(value => value * 3 < p.length), name);
    cost += i.length / 3;
  }
  assert.ok(cost <= 9000, 'combined per-cartridge cost ' + cost);
  const bounds = node => document.accessors[document.meshes[node.mesh].primitives[0].attributes.POSITION];
  for (const name of ['Ivory_Edges', 'Frosted_Polymer', 'Index_Latch', 'Printed_Label', 'Crystal_Nodes',
    'Subsurface_Optics', 'Molecular_Link', 'Service_Plate', 'Amber_Lightguide', 'Internal_Ceramic']) {
    const mounted = bounds(byPart.get(name));
    const close = bounds(document.nodes.find(node => node.name === name + '.001'));
    for (const side of ['min', 'max']) for (let d = 0; d < 3; d++) {
      assert.ok(Math.abs(mounted[side][d] - close[side][d]) < .025, name + ' mismatched axis ' + d);
    }
  }
});

test('all full-size cases clear one another at rest, during withdrawal and during project changes', () => {
  const cells = createArchiveLoop();
  const rig = new ArchiveLayouts();
  const pose = new Object3D();
  const half = new Vector3(2.555, 1.905, .435);
  const volume = (index, height) => {
    const mounted = rig.arrange(pose, cells[index], 0, 0, height, PROJECT_SLOTS.includes(index), height > 0, 0, true, 0);
    assert.ok(mounted);
    const basis = new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(pose.quaternion));
    assert.equal(pose.scale.x, pose.scale.z, 'no compressed housing during travel');
    return new OBB(pose.position.clone(), half.clone().multiply(pose.scale), basis);
  };
  for (const layout of ['wave', 'mobius']) {
    rig.setLayout(layout);
    const indices = layout === 'wave' ? cells.map(c => c.index) : LOOP_ADDRESSES;
    for (const active of PROJECT_SLOTS) {
      rig.update(cells[active], true, 0);
      const seated = indices.map(i => volume(i, i === active ? 1 : 0));
      for (let i = 0; i < seated.length; i++) {
        for (let j = i + 1; j < seated.length; j++) {
          assert.ok(!seated[i].intersectsOBB(seated[j]), layout + ' collision at ' + indices[i] + '/' + indices[j]);
        }
      }
      if (layout !== 'mobius') continue;
      for (let n = 0; n <= 40; n++) {
        const t = n / 40;
        const lifting = volume(active, t);
        for (const [i, box] of seated.entries()) {
          if (indices[i] !== active) assert.ok(!lifting.intersectsOBB(box), 'extraction of ' + active + ' at ' + t);
        }
        for (const other of PROJECT_SLOTS) {
          if (other === active) continue;
          assert.ok(!lifting.intersectsOBB(volume(other, 1 - t)), 'handoff ' + active + ' / ' + other + ' at ' + t);
        }
      }
    }
  }
});

test('switching can reverse in place, while reduced motion changes pose immediately', () => {
  const focus = createArchiveLoop()[0];
  const rig = new ArchiveLayouts();
  assert.equal(rig.progress, 0);
  rig.setLayout('mobius');
  for (let i = 0; i < 21; i++) assert.equal(rig.update(focus, false, 1 / 60), true);
  const partial = rig.progress;
  assert.ok(partial > .4 && partial < .5);
  rig.setLayout('wave');
  rig.update(focus, false, 1 / 60);
  assert.ok(rig.progress > 0 && rig.progress < partial && partial - rig.progress < .03);
  rig.setLayout('mobius');
  assert.equal(rig.update(focus, true, 0), false);
  assert.equal(rig.progress, 1);
  rig.setLayout('wave');
  assert.equal(rig.update(focus, true, 0), false);
  assert.equal(rig.progress, 0);
});
