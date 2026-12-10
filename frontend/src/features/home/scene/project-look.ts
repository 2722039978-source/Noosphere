import * as THREE from 'three';

const lightMaterials: Record<string, readonly [string, string?]> = {
  Frosted_Polymer: ['#f6f6f5', '#eeeeec'],
  Internal_Ceramic: ['#a6a6a4'],
  Printed_Label: ['#eeedeb'],
  Ivory_Edges: ['#e9e9e6', '#e7e7e4'],
  Titanium_Fasteners: ['#adadab', '#adadab'],
  Champagne_Index: ['#d9d9d7', '#d0d0ce'],
  Optical_Diffuser: ['#dddcd9', '#9b9b98'],
  Subsurface_Optics: ['#a5a5a3'],
  Optical_Edges: ['#c2c2bf'],
  Amber_Lightguide: ['#333331'],
};

const darkMaterials: Record<string, readonly [string, string?]> = {
  Frosted_Polymer: ['#a6a6a3', '#555553'],
  Internal_Ceramic: ['#4d4d4a'],
  Printed_Label: ['#363634'],
  Ivory_Edges: ['#737370', '#686865'],
  Titanium_Fasteners: ['#a1a19f', '#7e7e7c'],
  Champagne_Index: ['#5e5e5a', '#494947'],
  Optical_Diffuser: ['#777774', '#393936'],
  Subsurface_Optics: ['#525250'],
  Optical_Edges: ['#777775'],
  Amber_Lightguide: ['#20201f'],
};

export function readProjectLook(container: HTMLElement) {
  const css = getComputedStyle(container);
  const dark = css.getPropertyValue('--notebook-color-scheme').trim() === 'dark';
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    dark,
    background: color('--bg-app', dark ? '#161615' : '#f7f5f0'),
    paper: color('--bg-panel', dark ? '#1d1d1b' : '#fbfaf7'),
    ink: color('--text-1', dark ? '#f3f0e9' : '#1a1a18'),
    metadata: color('--text-3', dark ? '#a49c90' : '#68625a'),
    signal: color('--signal', dark ? '#e06a52' : '#c2412d'),
    materials: dark ? darkMaterials : lightMaterials,
    light: dark
      ? { exposure: .92, environment: .63, hemisphere: .52, key: 1.3, fill: .66, blank: .51 }
      : { exposure: 1.14, environment: .42, hemisphere: .75, key: 1.52, fill: .43, blank: .72 },
  };
}

export type ProjectLook = ReturnType<typeof readProjectLook>;

export function applyProjectLighting(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  key: THREE.DirectionalLight,
  floor: THREE.MeshStandardMaterial,
  look: ProjectLook,
) {
  const { light, background, dark } = look;
  (scene.background as THREE.Color).set(background);
  (scene.fog as THREE.Fog).color.set(background);
  floor.color.set(background);
  floor.emissive.set(background);
  floor.emissiveIntensity = dark ? .24 : .08;
  renderer.toneMappingExposure = light.exposure;
  scene.environmentIntensity = light.environment;
  scene.traverse(object => {
    if (object instanceof THREE.HemisphereLight) {
      object.color.set('#f1f1ef');
      object.groundColor.set(dark ? '#313130' : '#babab6');
      object.intensity = light.hemisphere;
    } else if (object instanceof THREE.DirectionalLight) {
      object.color.set('#fafaf8');
      object.intensity = object === key ? light.key : light.fill;
    }
  });
}
