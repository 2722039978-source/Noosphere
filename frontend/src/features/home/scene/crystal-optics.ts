import { ring, atoms, ceramicFace } from './instrument.json';
import type { MeshPhysicalMaterial } from 'three';

// Three's standard transmission samples the opaque scene at an offset. In
// convex glass there is a second curved surface. Trace the refracted ray
// through it and one internal reflection into the studio probe. Locally the
// ring is a cylinder with a tangent axis; for a sphere the axis is zero.
const refraction = /* glsl */ `
  #if defined(USE_TRANSMISSION) && defined(ENVMAP_TYPE_CUBE_UV)
    vec3 exitNormal(vec3 normalIn, vec3 ray, vec3 axis) {
      vec3 across = ray - axis * dot(axis, ray);
      return normalize(normalIn - across * (2. * dot(normalIn, across) / max(.0001, dot(across, across))));
    }

    vec3 probe(vec3 ray) {
      // Nearby light cards have parallax even between two adjacent lenses.
      vec3 offset = (vWorldPosition - modelMatrix[3].xyz) / (2.68 * length(modelMatrix[0].xyz));
      return textureCubeUV(envMap, envMapRotation * normalize(ray + offset), .085).rgb;
    }

    #if defined(NODE_GLASS)
      vec3 localRay(vec3 ray) {
        return normalize(ray * mat3(modelMatrix));
      }

      // Intersect the outgoing ray with the ceramic face and project that
      // point onto the existing opaque pass. Fall back at the viewport edge.
      vec3 dial(vec3 exitPoint, vec3 ray, vec3 base) {
        vec3 dir = localRay(ray);
        float t = (exitPoint.z - (${ceramicFace})) / max(.01, -dir.z);
        vec4 p = projectionMatrix * viewMatrix * modelMatrix * vec4(exitPoint + t * dir, 1.);
        vec2 uv = p.xy / max(.001, p.w) * .5 + .5;
        vec2 border = min(uv, 1. - uv);
        float blend = smoothstep(.0, .08, min(border.x, border.y)) * smoothstep(.1, .38, -dir.z);
        vec4 face = textureLod(transmissionSamplerMap, uv, .6);
        return mix(base, face.rgb, blend * face.a);
      }

      // A neighbouring bead catches a small, moving reflection in the
      // current bead. Both use the exact centers and radii from the build.
      vec3 neighbour(vec3 ray, vec3 studio) {
        vec3 d = localRay(ray);
        float distanceToHit = 4.;
        vec3 hit = vec3(0.);
        for (int i = 0; i < NODE_COUNT; i++) {
          vec3 relative = vLocal - beads[i].xyz;
          float b = dot(relative, d);
          float h = b * b - dot(relative, relative) + beads[i].w * beads[i].w;
          float t = -b - sqrt(max(.0, h));
          if (h > .0 && t > .002 && t < distanceToHit) {
            distanceToHit = t;
            hit = (relative + d * t) / beads[i].w;
          }
        }
        if (distanceToHit > 3.) return studio;
        vec3 worldNormal = normalize(mat3(modelMatrix) * hit);
        float glint = pow(1. - abs(dot(hit, d)), 2.);
        return vec3(.095, .078, .061) + probe(reflect(ray, worldNormal)) * (.36 + glint);
      }
    #endif

    vec3 glassPath(vec3 n, vec3 v, vec3 axis, float ior) {
      vec3 inside = refract(-v, n, 1. / ior);
      vec3 rear = exitNormal(n, inside, axis);
      vec3 outRay = refract(inside, -rear, ior);
      vec3 bounce = reflect(inside, rear);
      vec3 front = exitNormal(rear, bounce, axis);
      vec3 returned = refract(bounce, -front, ior);
      return probe(outRay) * .58 + probe(returned) * .115;
    }
  #endif
`;

const glass = /* glsl */ `
  #if defined(USE_TRANSMISSION) && defined(ENVMAP_TYPE_CUBE_UV)
    float NoV = max(.0, dot(n, v));
    vec3 axis = vec3(0.);
    #if defined(TUBE_GLASS)
      axis = normalize(vTubeAxis);
    #endif
    vec3 inner = glassPath(n, v, axis, material.ior);
    // Wavelength separation at the exit interface of a high-dispersion glass.
    #ifndef AMBER_GLASS
      float spread = .014 * (1. - NoV);
      inner.r = glassPath(n, v, axis, material.ior - spread).r;
      inner.b = glassPath(n, v, axis, material.ior + spread).b;
    #endif
    float rim = smoothstep(.24, 1., 1. - NoV);
    float band = smoothstep(.0, .55, 1. - NoV);
    #if defined(AMBER_GLASS)
      float chord = sqrt(max(.0, 1. - NoV * NoV)) / material.ior;
      float aperture = 1. - smoothstep(.32, .467, chord);
      float focus = exp(-50. * abs(.426 - chord));
      float beam = .48 + .46 * dot(n, normalize(vec3(.7,-.6,.1)));
      totalDiffuse = totalDiffuse * vec3(.21, .021, .001) +
        inner * vec3(2.8,.56,.011) * (.24 + band * .7) +
        vec3(1.,.35,.012) * ((.045 + beam * .46) * aperture + 2.7 * focus * beam);
      totalSpecular *= .71;
    #elif defined(NODE_GLASS)
      vec3 inside = refract(-v, n, 1. / material.ior);
      vec3 rear = exitNormal(n, inside, axis);
      vec3 outRay = refract(inside, -rear, material.ior);
      vec3 exitPoint = vLocal - localRay(inside) * (2. * dot(n, inside) * vRadius);
      vec3 background = dial(exitPoint, outRay, totalDiffuse);
      vec3 reflected = neighbour(reflect(-v, n), probe(reflect(-v, n)));
      totalDiffuse = mix(background, inner, .57 + band * .4);
      totalDiffuse *= mix(vec3(.86, .88, .91), vec3(.32, .39, .48), rim);
      totalSpecular = totalSpecular * .27 + reflected * (.063 + .46 * pow(1. - NoV, 4.));
    #else
      totalDiffuse = mix(totalDiffuse, inner, .30 + band * .63);
      float shoulder = smoothstep(.42, .71, NoV) * (1. - smoothstep(.7, .99, NoV));
      totalDiffuse *= 1. - .36 * shoulder;
      totalDiffuse *= mix(vec3(.95,.93,.89),vec3(.59,.56,.52),rim);
      totalSpecular *= 1.16;
    #endif
  #endif
`;

export function applyCrystalOptics(surface: MeshPhysicalMaterial, shape: 'tube' | 'sphere' | 'amber') {
  surface.defines ??= {};
  if (shape === 'sphere') {
    surface.defines.NODE_GLASS = 1;
    surface.defines.NODE_COUNT = atoms.length;
  }
  if (shape === 'tube') surface.defines.TUBE_GLASS = 1;
  if (shape === 'amber') surface.defines.AMBER_GLASS = 1;
  surface.onBeforeCompile = shader => {
    // The local optical axis shares its center with the interrupted torus.
    if (shape === 'sphere') shader.uniforms.beads = { value: new Float32Array(atoms.flat()) };
    const varying = /* glsl */ `
      #ifdef TUBE_GLASS
        varying vec3 vTubeAxis;
      #elif defined(NODE_GLASS)
        varying vec3 vLocal;
        varying float vRadius;
        uniform vec4 beads[NODE_COUNT];
      #endif
    `;
    shader.vertexShader = varying + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef TUBE_GLASS
        vec2 radial = position.xy - vec2(${ring.cx}, ${ring.cy});
        vTubeAxis = mat3(modelMatrix) * vec3(-radial.y, radial.x, 0.);
      #elif defined(NODE_GLASS)
        vLocal = position;
        vRadius = .0;
        for (int i = 0; i < NODE_COUNT; i++) {
          if (abs(distance(position, beads[i].xyz) - beads[i].w) < .0002) vRadius = beads[i].w;
        }
      #endif`);
    shader.fragmentShader = varying + shader.fragmentShader
      .replace('void main() {', refraction + '\nvoid main() {')
      .replace('#include <transmission_fragment>', '#include <transmission_fragment>\n' + glass);
  };
}
