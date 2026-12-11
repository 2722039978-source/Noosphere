import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { ProjectLook } from './project-look';

export function createArchiveLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, .04);
  scene.environment = environment.texture;
  room.dispose();
  pmrem.dispose();

  const hemisphere = new THREE.HemisphereLight();
  const key = new THREE.DirectionalLight();
  const fill = new THREE.DirectionalLight();
  const rim = new THREE.DirectionalLight();

  key.castShadow = true;
  Object.assign(key.shadow.camera, {
    left: -17, right: 17, top: 16, bottom: -16, near: .1, far: 48,
  });
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.normalBias = .024;
  key.shadow.bias = -.0002;
  key.shadow.radius = 4.5;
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
    environment.dispose();
  }

  return { apply, aimHero, dispose };
}

function setDirectional(light: THREE.DirectionalLight, value: ProjectLook['studio']['key']) {
  light.color.set(value.color);
  light.intensity = value.intensity;
  light.position.set(...value.position);
}
