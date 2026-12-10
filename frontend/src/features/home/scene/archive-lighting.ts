import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

export type LightingLook = "baseline" | "refined";

// The archive and its independent viewer use the same studio illumination.
// Each renderer needs its own PMREM render target / WebGL texture.
export function createArchiveLighting(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  look: LightingLook = "baseline",
) {
  const refined = look === "refined";
  renderer.toneMappingExposure = refined ? 1.0 : 1.05;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  scene.environment = environment.texture;
  scene.userData.disposeEnvironment = () => environment.dispose();
  room.dispose();
  pmrem.dispose();
  scene.environmentIntensity = refined ? 0.52 : 0.48;
  const sky = new THREE.HemisphereLight(
      "#fffaf5",
      refined ? "#b49b80" : "#b4a18c",
      refined ? 0.5 : 0.65,
  );
  const key = new THREE.DirectionalLight(
    refined ? "#fff4e5" : "#fff7ed",
    refined ? 1.7 : 1.4,
  );
  key.position.set(
    ...((refined ? [-8, 14, 4] : [-6, 14, -5]) as [number, number, number]),
  );
  const fill = new THREE.DirectionalLight("#ffffff", refined ? 0.3 : 0.6);
  fill.position.set(7, 8, -10);
  const rim = new THREE.DirectionalLight();
  rim.position.set(5, 4, 8);
  scene.add(sky, key, fill, rim);
  // Keep one environment and shadow map for the lifetime of the renderer.
  function setTheme(dark: boolean, accent: string) {
    renderer.toneMappingExposure = dark ? .86 : 1.04;
    scene.environmentIntensity = dark ? .28 : .56;
    sky.color.set(dark ? '#91aeef' : '#f3f8ff');
    sky.groundColor.set(dark ? '#172138' : '#b7c4d5');
    sky.intensity = dark ? .52 : .75;
    key.color.set(dark ? '#a7c5ff' : '#fff6ea');
    key.intensity = dark ? 1.3 : refined ? 1.7 : 1.48;
    fill.color.set(dark ? '#71cce6' : '#cadfff');
    fill.intensity = dark ? 1.15 : .52;
    rim.color.set(accent);
    rim.intensity = dark ? 2.25 : .55;
  }
  return { key, setTheme };
}
