import * as THREE from 'three';

/** A soft studio contact shadow on a transparent stage. Its two lobes close
 * into one as a card is drawn out of the loop. Rendered behind the sculpture. */
export function contactShadow() {
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    uniforms: { strength: { value: 1 }, detail: { value: 0 }, side: { value: 0 }, accent: { value: new THREE.Color() } },
    vertexShader: `
      varying vec2 p;
      void main() {
        p = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 p;
      uniform float strength;
      uniform float detail;
      uniform float side;
      uniform vec3 accent;
      void main() {
        vec2 d = vec2(abs(p.x) - .435 * (1. - detail), p.y - p.x * .16 * detail);
        float foot = exp(-dot(d*d, vec2(mix(26., 3.2, detail), 10.)));
        float skirt = exp(-dot(d*d, vec2(mix(13., 4., detail), 5.)));
        float spill = exp(-dot(p*p, vec2(12., 11.)));
        vec2 e = vec2(p.x + .29 * side, d.y);
        float caustic = exp(-dot(e*e, vec2(39., 141.))) + .55 * exp(-dot(p*p, vec2(72., 293.)));
        vec3 ink = mix(vec3(.045,.023,.01), accent, spill * mix(.59, .13, detail));
        ink += detail * caustic * (accent + vec3(.2,.12,.026));
        float fade = 1. - smoothstep(.78, 1., max(abs(p.x), abs(p.y)));
        gl_FragColor = vec4(ink, (.39 * foot + .16 * skirt + .12 * spill) * fade * strength);
        #include <colorspace_fragment>
      }`,
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  shadow.renderOrder = -1;
  return shadow;
}
