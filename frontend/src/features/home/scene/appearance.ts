import * as THREE from 'three';
import { applyCrystalOptics } from './crystal-optics';
import { dialTexture } from './project-labels';

// Attach the fine surface finish in model space so it follows the part.
// Derivatives fade the grain as it falls below one display pixel.
function surfaceFinish(material: THREE.MeshStandardMaterial) {
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec3 vFinish;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n vFinish = position;');
    shader.fragmentShader = `
      varying vec3 vFinish;
      float grain(vec3 p, vec3 frequency) {
        vec3 uvw = p * frequency;
        vec3 variation = fwidth(uvw);
        float filterWidth = max(max(variation.x, variation.y), variation.z);
        vec3 q = fract(floor(uvw) * vec3(.1031,.103,.0973));
        q += dot(q, q.yxz + 33.33);
        return (fract((q.x + q.y) * q.z) - .5) * (1. - smoothstep(.8, 2.6, filterWidth));
      }
      ` + shader.fragmentShader.replace('#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float tooth = grain(vFinish, vec3(197.));
        float brush = grain(vFinish, vec3(22., 286., 286.));
        float finish = mix(tooth, brush, metalness);
        roughnessFactor = clamp(roughnessFactor + finish * .085, .08, 1.);
        diffuseColor.rgb *= 1. + finish * .115;`);
  };
}

/** Use the authored GLB surface values. Keep the printed cover out of the
 * transmission pass: an additional refractive slab would blur the dial. */
export function instrumentMaterial(name: string, source: THREE.MeshStandardMaterial,
  geometry: THREE.BufferGeometry, anisotropy: number, software: boolean, dialDensity: number) {
  const surface = new THREE.MeshPhysicalMaterial({
    name, color: source.color, roughness: source.roughness, metalness: source.metalness,
  });
  if (name === 'Internal_Ceramic') {
    surface.map = dialTexture(geometry, anisotropy, dialDensity);
    surface.color.set('#fffdfb');
    surface.metalness = .035;
    surface.roughness = .54;
    surfaceFinish(surface);
  } else if (name === 'Frosted_Polymer') {
    surface.transparent = true;
    surface.depthWrite = false;
    surface.opacity = .021;
    surface.roughness = .13;
    surface.specularIntensity = .45;
  } else if (name === 'Ivory_Edges' || name === 'Subsurface_Optics' || name === 'Crystal_Nodes' || name === 'Optical_Core') {
    const edge = name === 'Ivory_Edges', core = name === 'Optical_Core';
    // CPU rasterizers pay for the whole opaque pass a second time for
    // refraction. Preserve the moving reflections and actual curved geometry.
    if (software) {
      surface.transparent = true;
      surface.depthWrite = false;
      surface.opacity = core ? .85 : edge ? .44 : .28;
      surface.roughness = .08;
      surface.color.set(core ? '#ff7900' : '#f4f2ee');
      if (core) surface.emissive.set('#fb5900').multiplyScalar(.062);
      return surface;
    }
    surface.transmission = core ? .73 : .98;
    surface.roughness = edge ? .045 : .018;
    surface.thickness = edge ? .132 : name === 'Crystal_Nodes' ? .19 : .067;
    surface.ior = edge ? 1.51 : 1.59;
    surface.attenuationDistance = core ? .2 : 2.8;
    surface.attenuationColor.set(core ? '#ff7302' : '#fff1df');
    surface.envMapIntensity = edge ? .76 : 1.34;
    if (edge) {
      surface.attenuationDistance = .59;
      surface.attenuationColor.set('#e8d9cc');
      surface.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <transmission_fragment>',
          `#include <transmission_fragment>
            float grazing = 1. - abs(dot(n, v));
            vec3 bounce = textureCubeUV(envMap, envMapRotation * reflect(-v, n), .085).rgb;
            totalDiffuse = min(totalDiffuse * .62, vec3(1.25));
            totalDiffuse *= mix(vec3(.73,.81,.95), vec3(.95,.87,.75), grazing);
            totalSpecular = totalSpecular * .64 + bounce * .063;`);
      };
    }
    if (!edge) applyCrystalOptics(surface, core ? 'amber' : name === 'Crystal_Nodes' ? 'sphere' : 'tube');
    surface.clearcoat = edge ? .15 : name === 'Subsurface_Optics' ? .44 : .16;
    surface.clearcoatRoughness = .045;
    surface.dispersion = edge ? .42 : .25;
    if (core) surface.emissive.set('#fb5900').multiplyScalar(.062);
  } else if (name === 'Light_Core') {
    surface.emissive.set('#ffdc69').multiplyScalar(3);
  } else if (name === 'Index_Latch') {
    surface.clearcoat = .63;
    surface.clearcoatRoughness = .08;
  } else if (surface.metalness > .55) {
    surface.envMapIntensity = name === 'Optical_Edges' ? .58 : .8;
    surfaceFinish(surface);
  }
  return surface;
}
