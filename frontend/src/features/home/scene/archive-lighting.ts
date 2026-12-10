import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export function createArchiveLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, .04);
  scene.environment = environment.texture;
  scene.userData.disposeEnvironment = () => environment.dispose();
  room.dispose();
  pmrem.dispose();

  const key = new THREE.DirectionalLight();
  key.position.set(-6, 14, -5);
  const fill = new THREE.DirectionalLight();
  fill.position.set(7, 8, -10);
  scene.add(new THREE.HemisphereLight(), key, fill);
  return key;
}
