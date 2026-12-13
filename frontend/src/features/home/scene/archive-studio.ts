import * as THREE from 'three';

/** Source of the half-float studio atlas. Only used by the asset builder
 * and when a browser cannot decode the local atlas. */
export function bakeArchiveStudio(renderer: THREE.WebGLRenderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new THREE.Scene();
  room.background = new THREE.Color(.27, .235, .207);
  // A small product studio. Bright and dark strips are paired to resolve
  // even on a polished edge that's only a couple of pixels across.
  const plane = new THREE.PlaneGeometry();
  const surfaces: THREE.MeshBasicMaterial[] = [];
  const panel = (x: number, y: number, z: number, w: number, h: number, luminance: number,
    color = '#fffdfa', tilt = 0) => {
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(luminance), side: THREE.DoubleSide,
    });
    surfaces.push(material);
    const strip = new THREE.Mesh(plane, material);
    strip.scale.set(w, h, 1);
    strip.position.set(x, y, z);
    strip.lookAt(0, 0, 0);
    strip.rotateZ(tilt);
    room.add(strip);
  };
  panel(0, -9, 0, 42, 39, 1.2, '#f9e5cf');
  panel(0, 8, 0, 36, 27, 1.45, '#fff6ed');
  panel(0, 0, -9, 30, 17, .31, '#d3e2fc');
  panel(0, 0, 9, 23, 15, .93);
  panel(-6, 3.4, 5, 3, 8, 7.5);
  panel(-3.9, -.18, -3, .43, 8, 3.3, '#afceff', -.13);
  panel(-1.3, 2.25, -5, 3.15, .54, 4.1, '#fff4dc', -.33);
  panel(-2.15, 2.97, -5, 1.8, .19, 2.7, '#ffcc92', -.33);
  panel(1.49, .73, -4.5, .52, 3.2, 1.9, '#dcebff', -.94);
  panel(2.38, .31, -4.5, .25, 2.2, 3.1, '#fffbea', -.94);
  panel(.33, 1.15, -4.3, .32, 1.84, .025, '#191821', -.95);
  panel(-.5, 2.52, -5, 14, .41, .06, '#ffffff', .11);
  panel(4, -3.5, -3, .32, 9, 7.4, '#e1ecff', .68);
  panel(-1.69, -.2, -6, 1.23, 7, .135, '#9aabc8', -.28);
  panel(3.2, -1.7, -3, .55, 9, .032, '#ffffff', .46);
  panel(-4, 4.7, 5, .55, 8, 24);
  panel(-3, 3.9, 5, .28, 8, .04);
  panel(-4, -.6, 2, .58, 7, .013);
  panel(-5, 0, -.5, .51, 9, 6, '#d1e3ff');
  panel(4, 0, 5, 2.1, 9, .07, '#ffffff', -.23);
  panel(5, .8, 5, .55, 10, 10, '#fff5e6', -.23);
  panel(5, 1, 0, 1.8, 10, 2.1, '#d5e5ff');
  panel(6, -.7, -4, 2.5, 9, .035);
  panel(6, 1, -2, .45, 8, 12);
  panel(1.4, 6, -4, 5.1, 1.32, 11, '#fcfdff', .18);
  panel(1, 5, -4.8, 14, .8, .033);
  panel(-1, -2.2, -6, 14, 1.8, .035);
  panel(-3.5, -3.7, -6, 4, .55, 14, '#ffb760', -.25);
  panel(1.4, -3.9, -6, 3.6, 2.1, 6.7, '#ecf7ff', -.22);
  panel(3.1, -3.63, -6, .2, 3, 16, '#ffcd92', .82);
  panel(0, -2.6, 4, 13, 1.3, .13, '#cec2ad', .12);
  panel(-2, -3.6, 4, 5, .36, 7, '#ffca94', .21);
  panel(1.25, -3.4, 4, .64, 1.6, 6, '#ecf3ff', -.24);
  panel(1.16, 1.9, 4, 3.53, 1.68, .07, '#4f4643', -.37);
  panel(-.77, 2.75, 4.1, 1.67, .34, 9, '#ffedda', -.37);
  const environment = pmrem.fromScene(room, 0);
  plane.dispose();
  surfaces.forEach(surface => surface.dispose());
  pmrem.dispose();
  return environment;
}
