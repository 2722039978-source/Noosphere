import type { ColorRepresentation } from 'three';

type Surface = {
  color: string;
  roughness: number;
  metalness?: number;
  transmission?: number;
  thickness?: number;
  ior?: number;
  attenuationColor?: string;
  attenuationDistance?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  envMapIntensity?: number;
};
type Layer = { high: Surface; array?: Surface };

/* Warm brushed-bronze, smoked-obsidian glass & bright machined titanium matching Sakiko Portfolio 2.0 Dark */
const darkMaterials = {
  Frosted_Polymer: {
    high: {
      color: '#463A2E', roughness: .14, metalness: .08, transmission: .88, thickness: .24, ior: 1.50,
      attenuationColor: '#2B1F13', attenuationDistance: 1.35, envMapIntensity: 1.30,
    },
    array: {
      color: '#302922', roughness: .24, metalness: .46, clearcoat: .62, clearcoatRoughness: .16,
      envMapIntensity: 1.30,
    },
  },
  Optical_Diffuser: {
    high: { color: '#3B3127', roughness: .60, metalness: .06 },
    array: { color: '#14110E', roughness: .68, metalness: .08 },
  },
  Internal_Ceramic: { high: { color: '#211E1B', roughness: .60, metalness: .06 } },
  Subsurface_Optics: { high: { color: '#5E4934', roughness: .32, metalness: .30, envMapIntensity: 1.10 } },
  Optical_Edges: { high: { color: '#8F7B62', roughness: .20, metalness: .60, envMapIntensity: 1.35 } },
  Ivory_Edges: {
    high: {
      color: '#5A4D40', roughness: .25, metalness: .50, transmission: .42, thickness: .05, ior: 1.48,
      envMapIntensity: 1.25,
    },
    array: { color: '#473D33', roughness: .26, metalness: .52, envMapIntensity: 1.25 },
  },
  Champagne_Index: {
    high: { color: '#C8A36E', roughness: .22, metalness: .86, envMapIntensity: 1.55 },
    array: { color: '#AD8858', roughness: .24, metalness: .84, envMapIntensity: 1.48 },
  },
  Titanium_Fasteners: {
    high: { color: '#E2DCD2', roughness: .18, metalness: .94, envMapIntensity: 1.65 },
    array: { color: '#DDD6CB', roughness: .20, metalness: .94, envMapIntensity: 1.60 },
  },
  Printed_Label: { high: { color: '#18191C', roughness: .68, metalness: .04 } },
} satisfies Record<string, Layer>;

export type ArchiveSurface = keyof typeof darkMaterials;

export function isArchiveSurface(name: string): name is ArchiveSurface {
  return Object.prototype.hasOwnProperty.call(darkMaterials, name);
}

type Directional = { color: ColorRepresentation; intensity: number; position: readonly [number, number, number] };
type Studio = {
  exposure: number;
  environment: number;
  hemisphere: { sky: ColorRepresentation; ground: ColorRepresentation; intensity: number };
  key: Directional;
  fill: Directional;
  rim: Directional;
  spot: Directional;
};

/* Warm dark-gallery studio: grazing champagne key + warm fill + golden-amber rim */
const darkStudio: Studio = {
  exposure: 1.15,
  environment: .88,
  hemisphere: { sky: '#EBD7BE', ground: '#12100D', intensity: .45 },
  key: { position: [-9.5, 12.2, 6.8], color: '#FFF0DA', intensity: 2.95 },
  fill: { position: [9, 7, -8], color: '#645E58', intensity: .46 },
  rim: { position: [6, 5.4, 10.2], color: '#FFA44F', intensity: 3.1 },
  spot: { position: [-4.5, 14.5, 9.5], color: '#FFE4BC', intensity: 0 },
};

export function readProjectLook(container: HTMLElement) {
  const css = getComputedStyle(container);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    dark: true as const,
    background: color('--surface-chassis', '#111214'),
    ink: color('--text-1', '#F3EFE6'),
    metadata: color('--text-3-ink', '#969188'),
    amber: color('--accent-amber', '#FF9442'),
    teal: color('--accent-optics', '#B9E432'),
    signal: color('--accent-signal', '#FF7B68'),
    blank: '#635B51',
    materials: darkMaterials as Record<ArchiveSurface, Layer>,
    studio: darkStudio,
  };
}

export type ProjectLook = ReturnType<typeof readProjectLook>;
export type SurfaceSpec = Surface;
