import { tr } from '../../../lib/language.ts';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ARCHIVE_CASSETTES } from './archive-loop';
import { ring } from './instrument.json';
import { mapDial, RackLabels } from './project-labels';
import { ARCHIVE_VISIBLE_PROJECTS, type ProjectArchiveCard } from './project-archive';

export type RackPart = { name: string; geometry: THREE.BufferGeometry; source: THREE.MeshStandardMaterial };

// The ceramic, jewel and latch require the instrument's special finishes.
// All other parts use the linear base colour and surface values of their GLB.
const finishes = ['Internal_Ceramic', 'Index_Latch', 'Optical_Core', 'Bezel_Rail', 'Printed_Label'];

function machine({ name, geometry, source }: RackPart) {
  const count = geometry.getAttribute('position').count;
  const metal = new THREE.BufferAttribute(new Float32Array(4 * count), 4);
  const finish = new THREE.BufferAttribute(new Float32Array(2 * count), 2);
  const code = finishes.indexOf(name) + 1;
  const { r, g, b } = source.color;
  for (let i = 0; i < count; i++) {
    metal.setXYZW(i, r, g, b, source.metalness);
    finish.setXY(i, source.roughness, code);
  }
  geometry.setAttribute('alloy', metal);
  geometry.setAttribute('finish', finish);
  return geometry;
}

function rackMaterial(dial: THREE.Texture, labels: THREE.Texture) {
  const material = new THREE.MeshStandardMaterial({ map: dial, envMapIntensity: .86 });
  material.addEventListener('dispose', () => labels.dispose());
  material.onBeforeCompile = shader => {
    shader.uniforms.names = { value: labels };
    const varyings = 'varying float vSlot; varying vec4 vAlloy; varying vec2 vFinish; varying vec3 vLocal;\n';
    shader.vertexShader = varyings + 'attribute float slot; attribute vec4 alloy; attribute vec2 finish;\n' + shader.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vSlot = slot;
        vAlloy = alloy;
        vFinish = finish;
        vLocal = position;`);
    shader.fragmentShader = varyings + 'uniform sampler2D names;\n' + shader.fragmentShader
      .replace('#include <map_fragment>', `
        int surface = int(vFinish.y + .5);
        vec3 indexColour = vColor.rgb;
        diffuseColor.rgb = vAlloy.rgb;
        if (surface == 1) diffuseColor.rgb = texture2D(map, vMapUv).rgb;
        if (surface == 2) diffuseColor.rgb = indexColour;
        if (surface == 4) diffuseColor.rgb = mix(diffuseColor.rgb, indexColour, .15);
        if (surface == 2 && vSlot < -.5) diffuseColor.rgb *= .82;
        if (surface == 5) {
          if (vSlot < -.5) {
            diffuseColor.rgb = vec3(.28,.225,.175);
          } else {
            vec2 uv = vec2((vLocal.x + 1.275) / 1.012, (vLocal.y - 1.274) / .218);
            uv.x = clamp(uv.x + .5, .002, .998);
            uv.y = 1. - (vSlot + .5 - uv.y * .84375) / ${ARCHIVE_VISIBLE_PROJECTS}.;
            diffuseColor.rgb = texture2D(names, uv).rgb;
          }
        }`)
      .replace('#include <color_fragment>', '')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vAlloy.a;')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        // Soft occlusion where the parts sit furthest inside the stack.
        vec2 edge = vec2(2.5, 1.85) - abs(vLocal.xy);
        float ao = .38 + .62 * exp(-max(0., min(edge.x, edge.y)) * 2.6);
        reflectedLight.indirectDiffuse *= ao;
        reflectedLight.indirectSpecular *= ao;
        reflectedLight.directDiffuse *= .6 + .4 * ao;
        if (surface == 3) totalEmissiveRadiance += vec3(1.,.14,.002) * .55;`);
  };
  return material;
}

// The thin light pipe along the top remains legible when the next drawer
// hides the side indicator. Its opaque gasket is part of the same draw.
function statusRail() {
  const rail = new THREE.BoxGeometry(1.22, .012, .109).translate(-.332, 1.851, .084);
  const material = new THREE.MeshBasicMaterial({ toneMapped: false });
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec2 vRail;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n vRail = position.xz + vec2(.332, -.084);');
    shader.fragmentShader = 'varying vec2 vRail;\n' + shader.fragmentShader.replace('#include <color_fragment>',
      `#include <color_fragment>
       float d = max(abs(vRail.x) - .577, abs(vRail.y) - .027);
       float aa = max(.001, fwidth(d) * .5);
       float intensity = 1. - smoothstep(-aa, aa, d);
       float gap = min(abs(vRail.x - .405), abs(vRail.x - .488));
       intensity *= smoothstep(.004, .012, gap);
       diffuseColor.rgb = mix(vec3(.075,.061,.048), diffuseColor.rgb, intensity);`);
  };
  const mesh = new THREE.InstancedMesh(rail, material, ARCHIVE_CASSETTES);
  mesh.name = 'Project activity indicators';
  mesh.frustumCulled = false;
  mesh.setColorAt(0, new THREE.Color());
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
  return mesh;
}

/** One shared pose buffer for the mechanical parts, glass, cover and lamp.
 * An extracted cartridge leaves the batch, so it cannot show through itself. */
export class ArchiveRack {
  private indicators = statusRail();
  private hardware: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private layers: THREE.InstancedMesh[] = [];
  private address = new Int16Array(ARCHIVE_CASSETTES).fill(-1);
  private count = 0;
  private labels: RackLabels;
  private slot = new THREE.InstancedBufferAttribute(new Float32Array(ARCHIVE_CASSETTES), 1)
    .setUsage(THREE.DynamicDrawUsage);

  constructor(scene: THREE.Scene, parts: RackPart[], dial: THREE.Texture, software: boolean) {
    const frame = parts.filter(p => ['Ivory_Edges', 'Subsurface_Optics', 'Crystal_Nodes'].includes(p.name));
    const glass = parts.find(p => p.name === 'Frosted_Polymer');
    const guide = parts.find(p => p.name === 'Amber_Lightguide');
    if (!guide || !glass || frame.length !== 3) throw new Error(tr("环形档案缺少光学部件"));
    const solids = parts.filter(p => p !== glass && p !== guide && !frame.includes(p));
    const body = mergeGeometries(solids.map(machine));
    mapDial(body);
    const layer = (name: string, geometry: THREE.BufferGeometry, material: THREE.Material) => {
      const mesh = new THREE.InstancedMesh(geometry, material, ARCHIVE_CASSETTES);
      mesh.name = name;
      mesh.frustumCulled = false;
      if (this.layers.length) mesh.instanceMatrix = this.layers[0].instanceMatrix;
      else mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.layers.push(mesh);
      scene.add(mesh);
      return mesh;
    };
    this.labels = new RackLabels(dial.anisotropy);
    body.setAttribute('slot', this.slot);
    this.hardware = layer('Archive mechanisms', body, rackMaterial(dial, this.labels.texture));
    this.hardware.castShadow = this.hardware.receiveShadow = true;
    const crystal = new THREE.MeshPhysicalMaterial({
      color: '#fff5e8', transmission: software ? 0 : .96, thickness: .054, ior: 1.51, roughness: .059,
      transparent: software, depthWrite: !software, opacity: software ? .32 : 1,
      attenuationColor: '#e8d9cc', attenuationDistance: .29, envMapIntensity: .88,
    });
    if (!software) crystal.onBeforeCompile = shader => {
      shader.vertexShader = 'varying vec3 vBody;\n' + shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n vBody = position;');
      shader.fragmentShader = 'varying vec3 vBody;\n' + shader.fragmentShader.replace('#include <transmission_fragment>',
        `#include <transmission_fragment>
          float grazing = 1. - abs(dot(n, v));
          vec3 bounce = textureCubeUV(envMap, envMapRotation * reflect(-v, n), .086).rgb;
          bool bezel = max(abs(vBody.x) - 2.25, abs(vBody.y) - 1.62) > 0.;
          if (bezel) {
            totalDiffuse = min(totalDiffuse * .62, vec3(1.15));
            totalDiffuse *= mix(vec3(.73,.81,.95), vec3(.95,.87,.75), grazing);
            totalSpecular = totalSpecular * .54 + bounce * .044;
          } else {
            totalDiffuse *= vec3(.8, .86, .94) * (.81 - .4 * grazing);
            totalSpecular += bounce * .105;
            // The 216 engraved divisions sit on the curved surface. Fade
            // subpixel lines rather than letting them strobe while orbiting.
            vec2 p = vBody.xy - vec2(${ring.cx}, ${ring.cy});
            float r = length(p) - ${ring.radius};
            float division = atan(p.y, p.x) * (216. / (2. * PI));
            float aa = max(.001, fwidth(division));
            float line = 1. - smoothstep(.05, .05 + aa, abs(fract(division + .5) - .5));
            float ink = line * (1. - smoothstep(.32, 1.2, aa));
            if (abs(r) < .058 && vBody.z > ${ring.cz}) {
              totalDiffuse *= 1. - .65 * ink;
              totalSpecular *= 1. - .72 * ink;
            }
          }`);
    };
    layer('Polished circuit', mergeGeometries(frame.map(p => p.geometry)), crystal);
    layer('Cover glass', glass.geometry, new THREE.MeshPhysicalMaterial({
      color: '#fffaf2', transparent: true, opacity: .021, depthWrite: false, roughness: .13, specularIntensity: .45,
    }));
    this.lamps = layer('Side light pipes', guide.geometry, new THREE.MeshBasicMaterial({ toneMapped: false }));
    for (const mesh of [this.hardware, this.lamps]) {
      mesh.setColorAt(0, new THREE.Color());
      mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    }
    scene.add(this.indicators);
    this.begin();
  }

  labelProjects(cards: readonly ProjectArchiveCard[]) { this.labels.sync(cards); }

  begin() {
    this.count = 0;
    this.address.fill(-1);
    this.indicators.count = 0;
  }

  mount(index: number, pose: THREE.Matrix4, enamel: THREE.Color, light: THREE.Color, ordinal: number) {
    this.slot.setX(this.count, ordinal);
    this.address[index] = this.count;
    this.hardware.setMatrixAt(this.count, pose);
    this.hardware.setColorAt(this.count, enamel);
    this.lamps.setColorAt(this.count, light);
    this.count++;
  }

  indicate(pose: THREE.Matrix4, color: THREE.Color) {
    const i = this.indicators.count++;
    this.indicators.setMatrixAt(i, pose);
    this.indicators.setColorAt(i, color);
  }

  commit() {
    this.indicators.visible = this.indicators.count > 0;
    if (this.indicators.visible) {
      this.indicators.instanceMatrix.needsUpdate = true;
      this.indicators.instanceColor!.needsUpdate = true;
    }
    for (const mesh of this.layers) {
      mesh.count = this.count;
      mesh.visible = this.count > 0;
    }
    if (!this.count) return;
    this.slot.needsUpdate = true;
    this.hardware.instanceMatrix.needsUpdate = true;
    this.hardware.instanceColor!.needsUpdate = this.lamps.instanceColor!.needsUpdate = true;
  }

  getPose(index: number, matrix: THREE.Matrix4) {
    const instance = this.address[index];
    if (instance < 0) return false;
    this.hardware.getMatrixAt(instance, matrix);
    return true;
  }
}
