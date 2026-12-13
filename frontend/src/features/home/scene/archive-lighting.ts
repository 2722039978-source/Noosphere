import * as THREE from 'three';
import type { ProjectLook } from './project-look';

export function createArchiveLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  let released = false;
  let environment: { dispose(): void } | undefined;
  async function load() {
    try {
      // Pre-filtering the static softboxes on every page entry would queue
      // hundreds of draws ahead of the first visible frame. Preserve the
      // native linear RGBA16F values, including highlights well above 1.
      const response = await fetch('/assets/archive/studio-pmrem.bin');
      if (!response.ok || !response.body) throw Error('Missing studio environment');
      const pixels = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      if (released) return;
      const width = 768, height = 1024;
      if (pixels.byteLength !== width * height * 8) throw Error('Invalid studio environment');
      const texture = new THREE.DataTexture(new Uint16Array(pixels), width, height, THREE.RGBAFormat, THREE.HalfFloatType);
      texture.mapping = THREE.CubeUVReflectionMapping;
      texture.colorSpace = THREE.LinearSRGBColorSpace;
      texture.minFilter = texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      environment = scene.environment = texture;
    } catch {
      if (released) return;
      const { bakeArchiveStudio } = await import('./archive-studio');
      if (released) return;
      const target = bakeArchiveStudio(renderer);
      environment = target;
      scene.environment = target.texture;
    }
  }

  const hemisphere = new THREE.HemisphereLight();
  const key = new THREE.DirectionalLight();
  const fill = new THREE.DirectionalLight();
  const rim = new THREE.DirectionalLight();

  key.castShadow = true;
  Object.assign(key.shadow.camera, {
    left: -8, right: 8, top: 7, bottom: -7, near: .1, far: 48,
  });
  function resizeShadow(size: number) {
    key.shadow.radius = 2.5 * size / 2048;
    if (key.shadow.mapSize.x === size) return;
    key.shadow.map?.dispose();
    key.shadow.map = null;
    key.shadow.mapSize.set(size, size);
    renderer.shadowMap.needsUpdate = true;
  }
  key.shadow.normalBias = .008;
  key.shadow.bias = -.0002;
  key.shadow.intensity = .61;
  scene.add(hemisphere, key, fill, rim);

  let baseKeyPos: readonly [number, number, number] = [-10.5, 11.5, 6];
  let baseRimPos: readonly [number, number, number] = [6, 5, 10];
  const baseRimColor = new THREE.Color('#FFA44F');

  function apply(look: ProjectLook) {
    const { studio } = look;
    renderer.toneMappingExposure = studio.exposure;
    scene.environmentIntensity = studio.environment;
    hemisphere.color.set(studio.hemisphere.sky);
    hemisphere.groundColor.set(studio.hemisphere.ground);
    hemisphere.intensity = studio.hemisphere.intensity;
    baseKeyPos = studio.key.position;
    setDirectional(key, studio.key);
    setDirectional(fill, studio.fill);
    setDirectional(rim, studio.rim);
    baseRimPos = studio.rim.position;
    baseRimColor.set(studio.rim.color);
  }

  function aimHero(target: THREE.Vector3, cursorX: number, cursorY: number, ambientTime = 0, accent?: THREE.Color, accentStrength = 0) {
    const sweepX = Math.sin(ambientTime * .42) * 2.1;
    const sweepY = Math.cos(ambientTime * .31) * .95;
    const sweepZ = Math.sin(ambientTime * .27) * 1.4;
    rim.position.set(
      baseRimPos[0] + target.x * .25 + cursorX * 2.4 - sweepX * .85,
      baseRimPos[1] + cursorY * 1.1 + sweepY * .65,
      baseRimPos[2] + target.z * .2 + sweepZ * .75,
    );
    rim.color.copy(baseRimColor);
    if (accent && accentStrength > 0) rim.color.lerp(accent, Math.min(0.45, accentStrength));
    key.position.set(
      baseKeyPos[0] + cursorX * 1.8 + sweepX * .9,
      baseKeyPos[1] + cursorY * .7 + sweepY * .45,
      baseKeyPos[2] - cursorY * 1.0 - sweepZ * .65,
    );
  }

  function dispose() {
    key.shadow.dispose();
    released = true;
    environment?.dispose();
  }

  return { load, apply, aimHero, resizeShadow, dispose };
}

function setDirectional(light: THREE.DirectionalLight, value: ProjectLook['studio']['key']) {
  light.color.set(value.color);
  light.intensity = value.intensity;
  light.position.set(...value.position);
}
