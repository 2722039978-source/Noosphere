/**
 * Parametric source for the archive instrument. Run from frontend with
 * node scripts/build-archive.mjs. Only the generated GLB ships with the app.
 * Units: width 5, height 3.7, positive Z towards the cover. The modelling
 * helpers keep small radii in the silhouette, even at inspection magnification.
 */
import specification from '../src/features/home/scene/instrument.json' with { type: 'json' };
import { writeFile } from 'node:fs/promises';
import * as T from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const { sin, cos, PI } = Math;
const rad = degrees => degrees * PI / 180;
const axis = new T.Vector3(0, 0, 1);
const turn = normal => new T.Quaternion().setFromUnitVectors(axis, normal.clone().normalize());
const V = (x, y, z) => new T.Vector3(x, y, z);

// Sweep ordered counter-clockwise sections from back to front. The front
// end can turn inwards to model a recess, with a true bore instead of ink.
function loft(sections, cap = false, closed = false) {
  const positions = [], indices = [], n = sections[0].length;
  for (const section of sections) for (const point of section) positions.push(...point);
  for (let j = 0; j < sections.length - (closed ? 0 : 1); j++) {
    const a = j * n, b = ((j + 1) % sections.length) * n;
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      indices.push(a + i, a + k, b + k, a + i, b + k, b + i);
    }
  }
  if (cap === 'radial') {
    // A scalloped drive is star-shaped. A fan from its first boundary
    // vertex crosses the lobes, so cap both ends from their true centres.
    const back = positions.length / 3, front = n * (sections.length - 1);
    positions.push(0, 0, sections[0][0][2], 0, 0, sections.at(-1)[0][2]);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      indices.push(back, j, i, back + 1, front + i, front + j);
    }
  } else if (cap) {
    const front = n * (sections.length - 1);
    for (let i = 1; i < n - 1; i++) indices.push(0, i + 1, i, front, front + i, front + i + 1);
  }
  const mesh = new T.BufferGeometry();
  mesh.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  mesh.setIndex(indices);
  mesh.computeVertexNormals();
  return mesh;
}

// Concentric edge loops preserve the flat face adjacent to a rolled rim.
function roundSection(w, h, cut, inset, z, steps = 6, fillet = cut) {
  const r = Math.max(.0001, fillet - inset);
  const section = [];
  for (let i = 0; i < 4; i++) {
    const sx = i === 0 || i === 3 ? 1 : -1, sy = i < 2 ? 1 : -1;
    for (let j = 0; j <= steps; j++) {
      const theta = (i + j / steps) * PI / 2;
      const top = i % 2 === 0 ? j > steps / 2 : j <= steps / 2;
      section.push([(w / 2 - (top ? cut : fillet)) * sx + cos(theta) * r,
        (h / 2 - (top ? fillet : cut)) * sy + sin(theta) * r, z]);
    }
  }
  return section;
}

function plate(w, h, d, corner, bevel, steps = 8, fillet = corner, rolls = 4) {
  const loops = [];
  const add = (q, z) => loops.push(roundSection(w, h, corner, q, z, steps, fillet));
  const half = d / 2, edge = Math.min(bevel, half * .97);
  add(edge * 1.04, -half);
  for (const sign of [-1, 1]) {
    for (let j = 0; j <= rolls; j++) {
      const a = (sign === 1 ? j : rolls - j) / rolls * PI / 2;
      add(edge * (1 - cos(a)), (half - edge + edge * sin(a)) * sign);
    }
  }
  add(edge * 1.04, half);
  const geometry = loft(loops, true);
  const normal = geometry.attributes.normal, n = loops[0].length;
  for (let i = 0; i < n; i++) {
    normal.setXYZ(i, 0, 0, -1);
    normal.setXYZ(normal.count - n + i, 0, 0, 1);
  }
  return geometry;
}

function frame(w, h, cut, fillet, profile) {
  return loft(profile.map(([inset, z]) => roundSection(w, h, cut, inset, z, 12, fillet)), false, true);
}
function lathe(profile, steps = 64, solid = false) {
  return loft(profile.map(([r, z, lobes = 0]) => Array.from({ length: steps }, (_, i) => {
    const a = i * PI * 2 / steps;
    const radius = r * (1 + lobes * (.18 * cos(6 * a) + .028 * cos(12 * a)));
    return [radius * cos(a), radius * sin(a), z];
  })), solid && profile.some(row => row[2]) ? 'radial' : solid, !solid);
}
function sleeve(radius, inner, height, bevel = .005, segments = 48) {
  const t = height / 2, b = Math.min(bevel, (radius - inner) * .4, t * .8);
  return lathe([[radius - b, -t], [radius, -t + b], [radius, t - b], [radius - b, t],
    [inner + b, t], [inner, t - b], [inner, -t + b], [inner + b, -t]], segments);
}

const groups = new Map();
function part(name, geometry, x = 0, y = 0, z = 0) {
  if (!groups.has(name)) groups.set(name, []);
  geometry.translate(x, y, z);
  geometry.deleteAttribute('uv');
  groups.get(name).push(geometry);
}
const place = (material, geometry, point, normal) => {
  if (normal) geometry.applyQuaternion(turn(normal));
  part(material, geometry, ...point);
};

const metal = 'Titanium_Fasteners', bright = 'Optical_Edges', ink = 'Carbon_Ink';
const alloy = 'Champagne_Index', glass = 'Subsurface_Optics', guide = 'Amber_Lightguide';

// Outer crystal pressure frame, rear retaining lip, inner seal and flat window.
const rimProfile = [
  [.086, -.328], [.048, -.321], [.014, -.293], [0, -.257], [0, .259], [.009, .284],
  [.038, .318], [.059, .329], [.12, .329], [.151, .305], [.158, .286],
  [.158, -.278], [.138, -.313], [.115, -.328],
];
part('Ivory_Edges', frame(5, 3.7, .31, .145, rimProfile));
part('Frosted_Polymer', plate(4.74, 3.44, .029, .254, .01, 12, .11), 0, 0, specification.lidInside + .0145);
part('Optical_Diffuser', plate(4.728, 3.428, .07, .274, .022, 10, .105), 0, 0, -.254);
part('Internal_Ceramic', plate(4.624, 3.325, .026, .24, .009, 10, .085), 0, 0, specification.ceramicFace - .013);
part(metal, frame(4.743, 3.443, .26, .11, [[0, -.223], [0, .25], [.012, .27], [.031, .28], [.042, .267], [.042, -.223]]));
for (const z of [-.285, .274]) {
  part(bright, frame(4.92, 3.62, .285, .13, [[0, z], [.004, z + .01], [.02, z + .011], [.025, z - .003]]));
}
// Fine inner metallic seams catch the edges of the bevel under grazing light.
for (const side of [-1, 1]) {
  const z = side * .316;
  for (const start of [.042, .123]) {
    const profile = [[start, z - .013], [start + .003, z], [start + .012, z], [start + .015, z - .013]];
    part('Bezel_Rail', frame(5, 3.7, .31, .145, side === 1 ? profile : profile.map(([d, h]) => [d, 2 * z - h]).reverse()));
  }
}
part(ink, frame(4.714, 3.414, .251, .099, [[0, .287], [.002, .291], [.012, .291], [.014, .287]]));
part(alloy, frame(4.65, 3.35, .259, .104, [[0, -.198], [0, -.19], [.004, -.186], [.008, -.185], [.014, -.186], [.018, -.19], [.018, -.198]]));

// Corner bosses with annular seals, turned washers and concave six-lobed drives.
for (const x of [-2.079, 2.079]) for (const y of [-1.427, 1.427]) {
  part(metal, sleeve(.142, .083, .53, .008), x, y, .066);
  for (const z of [-.134, -.084, .193, .239]) part(bright, sleeve(.147, .139, .014, .002), x, y, z);
  part(ink, sleeve(.177, .1, .013, .002), x, y, .341);
  part(alloy, sleeve(.169, .127, .033, .006, 72), x, y, .361);
  part(ink, sleeve(.135, .018, .006, .001), x, y, .356);
  const socket = lathe([
    [.112, .346], [.126, .36], [.126, .379], [.118, .391], [.108, .395],
    [.063, .395], [.051, .395, 1], [.045, .388, 1], [.045, .36, 1], [.048, .346, 1],
  ], 96);
  part(metal, socket.rotateZ(x * 2 + y), x, y);
  for (const r of [.086, .108]) {
    part(bright, new T.TorusGeometry(r, .0016, 6, 72), x, y, .395);
  }
  // The narrow reveal between the head and washer remains dark from the side.
  part(ink, sleeve(.13, .124, .009, .001, 64), x, y, .375);
  part(ink, lathe([[.059, .35], [.06, .359]], 24, true), x, y);
  // Corner guard behind the washer, milled back towards the viewing area.
  const guard = plate(.47, .465, .055, .143, .018, 12, .062);
  part('Satin_Steel', guard, x, y, .28);
  part(bright, frame(.459, .454, .137, .061, [[0, .298], [.002, .304], [.014, .309], [.016, .296]]), x, y);
  part(metal, sleeve(.174, .117, .06, .009, 72), x, y, .308);
}

// Covered light pipe recessed into the side, with a slim matching front aperture.
part(ink, plate(.183, 1.782, .094, .084, .018), -2.42, 0, .106);
part(alloy, plate(.156, 1.742, .08, .077, .016).rotateY(-PI / 2), -2.481, 0, .088);
part(ink, plate(.121, 1.659, .041, .06, .015).rotateY(-PI / 2), -2.514, 0, .088);
part(guide, plate(.075, 1.566, .046, .036, .017, 10).rotateY(-PI / 2), -2.527, 0, .088);
part(guide, plate(.032, 1.407, .016, .015, .005), -2.425, 0, .325);
part('Light_Core', plate(.024, 1.473, .01, .01175, .004).rotateY(-PI / 2), -2.549, 0, .088);
for (const y of [-1.11, 1.11]) {
  part(metal, sleeve(.061, .024, .014).rotateY(-PI / 2), -2.504, y, .088);
  part(ink, lathe([[.027, 0], [.027, .009]], 24, true).rotateY(-PI / 2), -2.5, y, .088);
}

// The milled end opposite the light pipe has a ribbed grip and two
// countersunk locator pins. The inset crosses the crystal edge by .009.
part('Satin_Steel', plate(.325, 1.558, .028, .09, .011, 8).rotateY(PI / 2), 2.505, 0, 0);
for (let i = -9; i <= 9; i++) {
  const h = .216 - .079 * (i / 9) ** 4;
  part(metal, plate(h, .024, .02, .011, .007, 4, .011, 2).rotateY(PI / 2), 2.522, i * .076, 0);
}
for (const y of [-1.11, 1.11]) {
  part(metal, sleeve(.076, .03, .03, .006).rotateY(PI / 2), 2.507, y, 0);
  part(ink, lathe([[.031, 0], [.031, .014]], 32, true).rotateY(PI / 2), 2.504, y, 0);
}

// Ceramic index latch and its knurled top, sprung metal retainer and printed nameplate.
part(metal, plate(.781, .26, .735, .066, .021), -1.536, 1.741, .004);
part(ink, plate(.571, .226, .741, .061, .012), -1.536, 1.765, .014);
part('Index_Latch', plate(.497, .221, .745, .04, .019), -1.536, 1.782, .029);
for (let i = 0; i < 13; i++) {
  part('Index_Latch', plate(.024, .014, .391, .006, .005, 3), -1.746 + i * .035, 1.897, .02);
}
for (let i = -1; i <= 1; i++) {
  part('Index_Latch', plate(.018, .113, .017, .008, .005, 4), -1.536 + i * .056, 1.779, .403);
}
part('Printed_Label', plate(1.044, .236, .024, .027, .005), -1.275, 1.274, .354);
for (let i = 0; i < 3; i++) {
  const w = [.635, .446, .28][i];
  part(ink, plate(w, .009, .004, .004, .001, 3), -1.797 + w / 2, 1.077 - i * .062, .338);
}

// Interrupted optical torus. The tangent of the ring also drives all the
// end caps, indexing collars, set screws and etched divisions.
const { ring, atoms, bonds } = specification;
const { cx, cy, cz, radius, tube, gap, gapHalf, joins } = ring;
const center = angle => V(cx + radius * cos(rad(angle)), cy + radius * sin(rad(angle)), cz);
const tangent = angle => V(-sin(rad(angle)), cos(rad(angle)), 0);
const arc = (r, tube, rings, sides) => new T.TorusGeometry(r, tube, sides, rings, rad(360 - 2 * gapHalf))
  .rotateZ(rad(gap + gapHalf));
part(glass, arc(radius, tube, 328, 56), cx, cy, cz);
part(bright, arc(radius - .109, .006, 256, 6), cx, cy, cz - .018);
part(alloy, arc(radius + .109, .004, 256, 6), cx, cy, cz);
part('Scale_Ground', arc(radius, .089, 240, 16).scale(1, 1, .075), cx, cy, cz - .035);
for (const angle of [gap - gapHalf, gap + gapHalf, ...joins]) {
  const anchor = center(angle), normal = tangent(angle);
  const along = dist => anchor.clone().addScaledVector(normal, dist);
  place(metal, sleeve(.202, .153, .108, .011, 72), anchor, normal);
  for (const s of [-1, 1]) {
    place(alloy, sleeve(.193, .153, .017, .004), along(.057 * s), normal);
    place(ink, sleeve(.18, .155, .008, .002), along(.069 * s), normal);
    place(bright, sleeve(.17, .155, .012, .003), along(.079 * s), normal);
  }
  // Hold the tube off the ceramic on small stepped supports.
  const foot = anchor.clone().add(V(0, 0, -.211));
  place(alloy, sleeve(.064, .018, .033, .003, 40), foot);
  place(ink, sleeve(.028, .012, .008, .002, 32), anchor.clone().add(V(0, 0, .202)));
  place(bright, sleeve(.023, .012, .009, .002, 32), anchor.clone().add(V(0, 0, .206)));
  place(metal, lathe([[.019, .205], [.019, .21], [.015, .213], [.012, .213],
    [.009, .21, 1], [.009, .203, 1]], 36), anchor);
  place(ink, lathe([[.011, .203], [.011, .205]], 24, true), anchor);
  for (const shift of [-.039, .039]) {
    place(bright, new T.TorusGeometry(.202, .0018, 6, 60), along(shift), normal);
  }
  if (Math.abs(angle - gap) < 12) {
    const end = Math.sign(gap - angle);
    place(alloy, sleeve(.149, .066, .031, .006, 64), along(.054 * end), normal);
    place(guide, sleeve(.096, .022, .015, .003), along(.073 * end), normal);
  }
}
// Lay each fine graduation onto the tube itself. The profile follows the
// surface, so the ink remains visible at grazing angles without z-fighting.
for (let i = 0; i < 216; i++) {
  const angle = i * 360 / 216;
  if (Math.abs(angle - gap) < gapHalf + 4.3 || joins.some(j => Math.abs(angle - j) < 4.2)) continue;
  const major = i % 9 === 0, medium = i % 3 === 0;
  const h = major ? .105 : medium ? .062 : .032;
  const w = major ? .008 : medium ? .006 : .0045;
  const sections = [];
  for (let j = 0; j <= 5; j++) {
    const x = .057 - h + h * j / 5;
    const z = Math.sqrt(tube * tube - x * x) + .0025;
    sections.push([[x, -w / 2, z - .003], [x, w / 2, z - .003],
      [x, w / 2, z], [x, -w / 2, z]]);
  }
  place('Scale_Mark', loft(sections, true).rotateZ(rad(angle)), center(angle));
}
place('Optical_Core', new T.SphereGeometry(.157, 80, 48), center(gap));
place('Light_Core', new T.SphereGeometry(.067, 40, 24), center(gap));
place(alloy, new T.TorusGeometry(.158, .0028, 6, 80), center(gap), tangent(gap));

// Each molecular bond has recessed ferrules at the actual spherical interfaces.
for (const [x, y, z, r] of atoms) {
  part('Crystal_Nodes', new T.SphereGeometry(r, r > .135 ? 64 : 36, r > .135 ? 40 : 24), x, y, z);
}
for (const [i, j] of bonds) {
  const a = new T.Vector3().fromArray(atoms[i]), b = new T.Vector3().fromArray(atoms[j]);
  const normal = b.clone().sub(a).normalize();
  a.addScaledVector(normal, atoms[i][3] * .926);
  b.addScaledVector(normal, -atoms[j][3] * .926);
  const len = a.distanceTo(b);
  const shaft = lathe([[.023, -len / 2], [.023, -len * .37], [.018, -len * .2], [.018, len * .2],
    [.023, len * .37], [.023, len / 2]], 36, true);
  place('Molecular_Link', shaft, a.clone().lerp(b, .5), normal);
  for (const [point, sign] of [[a, 1], [b, -1]]) {
    const seat = point.clone().addScaledVector(normal, .014 * sign);
    place(alloy, sleeve(.031, .013, .041, .004, 28), point, normal);
    place(metal, sleeve(.035, .026, .009, .002, 24), seat, normal);
    // A tiny polished end remains visible through the adjacent glass node.
    place(bright, lathe([[.013, -.029], [.02, -.024], [.017, -.009]], 24, true), point,
      normal.clone().multiplyScalar(sign));
  }
}

// Rotate the service face towards the viewer to model it, then turn it
// back. Its stepped graphite insert, sockets and contacts are solid meshes.
function rear(name, geometry, x = 0, y = 0, z = 0) {
  part(name, geometry.rotateY(PI), -x, y, -z);
}
rear('Service_Plate', plate(4.631, 3.336, .068, .256, .026, 12, .12), 0, 0, .319);
rear(metal, frame(4.623, 3.328, .255, .119, [
  [0, .32], [.011, .356], [.019, .364], [.035, .363], [.042, .353], [.04, .321],
]));
rear(ink, frame(4.49, 3.195, .215, .108, [[0, .352], [.002, .356], [.011, .356], [.012, .35]]));
for (const x of [-2.057, 2.057]) for (const y of [-1.379, 1.379]) {
  rear(ink, sleeve(.138, .054, .028, .008), x, y, .362);
  rear(metal, lathe([[.097, .354], [.108, .365], [.108, .379], [.096, .39],
    [.081, .391], [.056, .391, 1], [.043, .38, 1], [.043, .356, 1]], 72), x, y);
}
for (const side of [-1, 1]) {
  for (let step = -7; step <= 7; step++) {
    const w = .239 - .085 * (step / 7) ** 2;
    rear(ink, plate(w, .037, .013, .018, .005, 4, .018, 1), 1.969 * side, step * .102, .354);
    rear('Vent', plate(w - .01, .027, .009, .013, .003, 4, .013, 1), 1.969 * side, step * .102, .357);
  }
}
rear(ink, plate(1.165, .316, .04, .084, .014), 1.129, -1.162, .36);
for (let i = 0; i < 10; i++) {
  rear(alloy, plate(.076, i === 0 || i === 9 ? .245 : .204, .031, .024, .007, 6, .024, 2),
    .674 + i * .101, -1.159, .379);
}
// A stepped, chamfered metal inlay follows the path of the archive ribbon.
const emblem = new T.CatmullRomCurve3(Array.from({ length: 96 }, (_, i) => {
  const a = i * PI / 48;
  const d = 1 + .55 * cos(a) ** 2;
  const rise = -.117 + .234 * ((1 + cos(a)) / 2) ** 64;
  return V(1.418 * sin(a) / d, .658 * sin(2 * a) / d, rise);
}), true);
// Flatten the cross section of the inlay. The near strand passes above
// the guide on the far strand at the crossover with clearance to spare.
const inlay = (name, r, height, segments) =>
  rear(name, new T.TubeGeometry(emblem, 272, r, segments, true).scale(1, 1, .235), 0, 0, height);
inlay(metal, .071, .384, 18);
inlay(ink, .024, .398, 10);
inlay(guide, .013, .402, 10);

// The rack is a second build of the instrument at the same physical size.
// Keep the real pressure-frame profile, ceramic depth, glass circuit, fasteners,
// slide switch, contact bank and service-face inlay. Small radii use fewer
// rings, and the shader resolves surface details below a rack pixel.
const rack = new Map();
// These sleeves open into the backing plate. Only their outside and lip
// can be seen, even from behind, so leave out the inner return.
const collar = (profile, steps) => loft(profile.map(([r, z]) => Array.from({ length: steps }, (_, i) =>
  [r * cos(i * 2 * PI / steps), r * sin(i * 2 * PI / steps), z])));
function repeat(name, geometry, x = 0, y = 0, z = 0) {
  if (!rack.has(name)) rack.set(name, []);
  geometry.translate(x, y, z);
  geometry.deleteAttribute('uv');
  rack.get(name).push(geometry);
}
const patch = (w, h, d, r) => plate(w, h, d, r, Math.min(.018, r * .32), 1, r, 1);
const belt = (w, h, cut, fillet, profile) =>
  loft(profile.map(([q, z]) => roundSection(w, h, cut, q, z, 3, fillet)), false, true);
repeat('Ivory_Edges', belt(5, 3.7, .31, .145, rimProfile));
repeat('Frosted_Polymer', plate(4.74, 3.44, .029, .254, .01, 2, .11, 1), 0, 0, specification.lidInside + .0145);
repeat('Optical_Diffuser', plate(4.728, 3.428, .07, .274, .022, 2, .105, 1), 0, 0, -.254);
repeat('Internal_Ceramic', plate(4.624, 3.325, .026, .24, .009, 3, .085, 1), 0, 0, specification.ceramicFace - .013);
repeat('Bezel_Rail', belt(4.743, 3.443, .26, .11, [[0, -.223], [0, .25], [.012, .27], [.031, .28], [.042, .267], [.042, -.223]]));
for (const z of [-.285, .274]) {
  repeat(bright, belt(4.92, 3.62, .285, .13, [[0, z], [.02, z + .011], [.025, z - .003]]));
}
for (const x of [-2.079, 2.079]) for (const y of [-1.427, 1.427]) {
  repeat(metal, collar([[.142, -.187], [.142, .355], [.124, .395], [.055, .395]], 12), x, y);
  repeat(ink, collar([[.177, .33], [.177, .35], [.128, .36]], 16), x, y);
  repeat('Contact_Gold', collar([[.169, .348], [.165, .373], [.128, .377]], 16), x, y);
  repeat(ink, lathe([[.057, .379, 1], [.051, .393, 1]], 12, true).rotateZ(x * 2 + y), x, y);
  repeat('Satin_Steel', plate(.47, .465, .055, .143, .018, 1, .062, 1), x, y, .28);
}
repeat(ink, patch(.156, 1.742, .094, .077).rotateY(-PI / 2), -2.481, 0, .088);
repeat(guide, patch(.075, 1.566, .046, .036).rotateY(-PI / 2), -2.527, 0, .088);
repeat(guide, new T.BoxGeometry(.032, 1.407, .016), -2.425, 0, .325);
repeat('Satin_Steel', patch(.325, 1.558, .028, .09).rotateY(PI / 2), 2.505, 0, 0);
for (const [x, z] of [[-2.504, .088], [2.507, 0]]) for (const y of [-1.11, 1.11]) {
  const sign = Math.sign(x);
  repeat('Bezel_Rail', collar([[.066, -.012], [.064, .014], [.027, .016]], 12)
    .rotateY(sign * PI / 2), x, y, z);
  repeat(ink, lathe([[.031, 0], [.03, .009]], 8, true).rotateY(sign * PI / 2), x, y, z);
}
for (let i = -9; i <= 9; i++) {
  const h = .216 - .079 * (i / 9) ** 4;
  repeat('Bezel_Rail', new T.BoxGeometry(.02, .024, h), 2.522, i * .076, 0);
}
repeat('Satin_Steel', patch(.781, .26, .735, .066), -1.536, 1.741, .004);
repeat(ink, patch(.571, .226, .741, .061), -1.536, 1.765, .014);
repeat('Index_Latch', patch(.497, .221, .745, .04), -1.536, 1.782, .029);
for (let i = 0; i < 13; i++) {
  repeat('Index_Latch', new T.BoxGeometry(.024, .014, .391), -1.746 + i * .035, 1.897, .02);
}
for (let i = -1; i <= 1; i++) {
  repeat('Index_Latch', new T.BoxGeometry(.018, .113, .017), -1.536 + i * .056, 1.779, .403);
}
repeat('Printed_Label', new T.BoxGeometry(1.044, .236, .024), -1.275, 1.274, .354);
for (let i = 0; i < 3; i++) {
  const w = [.635, .446, .28][i];
  repeat(ink, new T.BoxGeometry(w, .009, .004), -1.797 + w / 2, 1.077 - i * .062, .338);
}
repeat(glass, arc(radius, tube, 48, 8), cx, cy, cz);
for (const angle of [gap - gapHalf, gap + gapHalf, ...joins]) {
  repeat(alloy, collar([[.165, -.074], [.202, -.054], [.202, .054], [.165, .074]], 9)
    .applyQuaternion(turn(tangent(angle))), ...center(angle));
}
repeat('Optical_Core', new T.SphereGeometry(.157, 10, 6), ...center(gap));
for (const [x, y, z, r] of atoms) {
  repeat('Crystal_Nodes', new T.SphereGeometry(r, r > .135 ? 12 : 8, r > .135 ? 7 : 5), x, y, z);
}
for (const [i, j] of bonds) {
  const start = new T.Vector3().fromArray(atoms[i]), end = new T.Vector3().fromArray(atoms[j]);
  const normal = end.clone().sub(start).normalize();
  start.addScaledVector(normal, atoms[i][3] * .926);
  end.addScaledVector(normal, -atoms[j][3] * .926);
  const size = start.distanceTo(end);
  repeat('Molecular_Link', new T.CylinderGeometry(.02, .02, size, 6, 1, true).rotateX(PI / 2)
    .applyQuaternion(turn(normal)), ...start.lerp(end, .5));
}
repeat('Service_Plate', plate(4.631, 3.336, .068, .256, .026, 3, .12, 1), 0, 0, -.319);
repeat('Satin_Steel', belt(4.623, 3.328, .255, .119, [[0, .32], [.019, .364], [.042, .353]]).rotateY(PI));
for (const x of [-2.057, 2.057]) for (const y of [-1.379, 1.379]) {
  repeat('Bezel_Rail', collar([[.108, .346], [.106, .378], [.085, .391], [.044, .391]], 8).rotateY(PI), x, y);
}
for (const side of [-1, 1]) {
  for (let step = -7; step <= 7; step++) {
    const w = .239 - .085 * (step / 7) ** 2;
    repeat('Vent', new T.BoxGeometry(w, .037, .013), 1.969 * side, step * .102, -.354);
  }
}
repeat(ink, new T.BoxGeometry(1.165, .316, .04), -1.129, -1.162, -.36);
for (let i = 0; i < 10; i++) {
  repeat('Contact_Gold', new T.BoxGeometry(.076, i === 0 || i === 9 ? .245 : .204, .031), -.674 - i * .101, -1.159, -.379);
}
repeat('Satin_Steel', new T.TubeGeometry(emblem, 64, .071, 5, true).scale(1, 1, .235).rotateY(PI), 0, 0, -.384);

// On the rack the thin illuminated inlay is flush with its metal bed.
// Sample both edges on the real raised crossover instead of a screen decal.
const stripes = [1, -1].map(side => Array.from({ length: 72 }, (_, i) => {
  const p = emblem.getPointAt(i / 72);
  const t = emblem.getTangentAt(i / 72);
  return [p.x - t.y * .017 * side, p.y + t.x * .017 * side, p.z * .235];
}));
repeat(guide, loft(stripes).rotateY(PI), 0, 0, -.403);

const finishes = {
  Ivory_Edges: ['#fff5e8', .08, .07, .95], Frosted_Polymer: ['#fffdf9', 0, .035, .99],
  Optical_Diffuser: ['#ddd4c5', .36, .33], Internal_Ceramic: ['#efe6d9', .17, .36],
  Subsurface_Optics: ['#fff9ef', .03, .035, .93], Crystal_Nodes: ['#fffaf0', .02, .025, .96],
  Scale_Ground: ['#fff5e9', .25, .29], Satin_Steel: ['#d1c4b5', .62, .3],
  Champagne_Index: ['#dbb481', .89, .2], Titanium_Fasteners: ['#c5b7aa', .91, .20],
  Bezel_Rail: ['#989ba2', .92, .135], Service_Plate: ['#393836', .56, .36], Vent: ['#0c0c0b', .08, .74],
  Contact_Gold: ['#dbb481', .89, .2], Molecular_Link: ['#ad9885', .9, .19], Scale_Mark: ['#41352a', .21, .47],
  Optical_Edges: ['#eceff3', .97, .15], Carbon_Ink: ['#28241e', .39, .51],
  Index_Latch: ['#bcdf16', .46, .20], Printed_Label: ['#131414', .14, .52],
  Amber_Lightguide: ['#ff6803', .1, .14], Light_Core: ['#fffbd0', .05, .11],
  Optical_Core: ['#ff9503', .08, .09, .4],
};
// Independent scenes prevent a general GLB viewer from drawing the solid
// array proxy through the glass of the high-detail instrument.
const scene = new T.Scene();
scene.name = 'Noosphere instrument';
const proxy = new T.Scene();
proxy.name = 'Archive array LOD';
function assemble(name, geometry, array = false) {
  const [color, metalness, roughness, transmission] = finishes[name];
  const material = new T.MeshPhysicalMaterial({ name: name + '.001', color, metalness, roughness });
  if (transmission && !array) {
    material.transmission = transmission;
    material.thickness = name === 'Frosted_Polymer' ? .029 : .245;
    material.ior = 1.49;
  }
  const mesh = new T.Mesh(geometry, material);
  mesh.name = name + (array ? '_Array' : '.001');
  if (array) mesh.userData.archiveArraySurface = name;
  (array ? proxy : scene).add(mesh);
}
for (const [name, geometries] of groups) assemble(name, mergeGeometries(geometries));
for (const [name, geometries] of rack) assemble(name, mergeGeometries(geometries), true);
// The native exporter expects the browser's asynchronous binary FileReader.
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
};
const bytes = await new GLTFExporter().parseAsync([scene, proxy], { binary: true });
const output = new URL('../public/assets/archive-cassette.glb', import.meta.url);
await writeFile(output, new Uint8Array(bytes));
const triangles = meshes => meshes.reduce((sum, mesh) => sum + mesh.geometry.index.count / 3, 0);
console.log({ bytes: bytes.byteLength, hero: triangles(scene.children), repeated: triangles(proxy.children) });
