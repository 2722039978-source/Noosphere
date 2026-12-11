import * as THREE from 'three';
import type { ArchiveSurface, ProjectLook, SurfaceSpec } from './project-look';

type Material = THREE.MeshPhysicalMaterial;
type Palette = { name: ArchiveSurface; high: Material; array?: Material };

const stableLayer = .000001;
const pbrDefaults = {
  metalness: 0,
  transmission: 0,
  thickness: 0,
  ior: 1.5,
  clearcoat: 0,
  clearcoatRoughness: 0,
  envMapIntensity: 1,
} as const;

export class CardAppearance {
  private palettes: Palette[] = [];
  private quality = { value: 0 };
  private ceramicCoverage = { value: 0 };
  private base = { value: new THREE.Vector3() };
  private top = { value: new THREE.Vector3() };
  private frostedRoughness = { value: new THREE.Vector2() };
  private darkTransmission = { value: 0 };
  private highColor = new THREE.Color();

  constructor(private look: ProjectLook, private environment: THREE.Texture | null) {
    this.applyLook(look);
  }

  create(name: ArchiveSurface, side: THREE.Side, geometry: THREE.BufferGeometry) {
    const { high: highSpec, array: arraySpec } = this.look.materials[name];
    const high = new THREE.MeshPhysicalMaterial({ name, side });
    const array = arraySpec && new THREE.MeshPhysicalMaterial({ name, side });
    if (highSpec.envMapIntensity !== undefined) high.envMap = this.environment;
    if (array && arraySpec.envMapIntensity !== undefined) array.envMap = this.environment;
    if (name === 'Frosted_Polymer') {
      geometry.computeBoundingBox();
      const bounds = geometry.boundingBox!;
      const origin = bounds.min.y.toFixed(6);
      const height = (bounds.max.y - bounds.min.y).toFixed(6);
      this.frostedShader(high, origin, height, true);
      if (array) this.frostedShader(array, origin, height, false);
    } else if (!array) {
      high.onBeforeCompile = shader => {
        shader.uniforms.archiveQuality = name === 'Internal_Ceramic' ? this.ceramicCoverage : this.quality;
        shader.fragmentShader = 'uniform float archiveQuality;\n' + shader.fragmentShader.replace(
          '#include <color_fragment>',
          '#include <color_fragment>\nfloat coverage = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));\nif (archiveQuality <= coverage) discard;',
        );
      };
      high.customProgramCacheKey = () => 'archive-internal-surface';
    }
    const palette = { name, high, array };
    this.palettes.push(palette);
    this.applyPalette(palette);
    return { high, array };
  }

  private frostedShader(material: Material, origin: string, height: string, high: boolean) {
    material.onBeforeCompile = shader => {
      shader.uniforms.archiveGradientBase = this.base;
      shader.uniforms.archiveGradientTop = this.top;
      shader.uniforms.archiveQuality = this.quality;
      shader.uniforms.archiveFrostedRoughness = this.frostedRoughness;
      shader.uniforms.archiveDarkTransmission = this.darkTransmission;
      shader.vertexShader = 'varying float vArchiveHeight;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\nvArchiveHeight = (position.y - ${origin}) / ${height};`,
      );
      shader.fragmentShader = [
        'varying float vArchiveHeight;',
        'uniform vec3 archiveGradientBase, archiveGradientTop;',
        'uniform vec2 archiveFrostedRoughness;',
        'uniform float archiveQuality, archiveDarkTransmission;',
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
            vec3 archiveGradient = mix(archiveGradientBase, archiveGradientTop, smoothstep(.1, 1.0, vArchiveHeight));
            diffuseColor.rgb *= ${high ? 'mix(archiveGradient, vec3(1.0), archiveQuality)' : 'archiveGradient'};`,
        ).replace(
          '#include <roughnessmap_fragment>',
          high
            ? '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, mix(archiveFrostedRoughness.x, archiveFrostedRoughness.y, smoothstep(.10, .88, vArchiveHeight)), archiveQuality);'
            : '#include <roughnessmap_fragment>',
        ).replace(
          '#include <transmission_fragment>',
          // The attenuation color tints the transmitted view through the dark
          // polymer. Preserve the optics beneath it by reserving most of the
          // extremely dark base tint for the reflected diffuse lobe.
          high ? THREE.ShaderChunk.transmission_fragment.replace(
            'material.roughness, material.diffuseContribution,',
            'material.roughness, mix(material.diffuseContribution, vec3(1.0), archiveDarkTransmission),',
          ) : '#include <transmission_fragment>',
        ),
      ].join('\n');
    };
    material.customProgramCacheKey = () => `archive-frosted-${high}-${origin}-${height}`;
  }

  applyLook(look: ProjectLook) {
    this.look = look;
    /* Deep warm obsidian troughs rising to brushed bronze-champagne ridges */
    this.base.value.set(.21, .18, .15);
    this.top.value.set(1.06, .99, .91);
    this.frostedRoughness.value.set(.38, .06);
    this.darkTransmission.value = .74;
    for (const palette of this.palettes) this.applyPalette(palette);
  }

  setQuality(value: number) {
    if (this.quality.value === value) return;
    this.quality.value = value;
    for (const palette of this.palettes) this.applySelected(palette);
  }

  setDetail(detail: number) {
    // Fine ceramic engravings resolve as the inspection camera closes in.
    this.ceramicCoverage.value = THREE.MathUtils.smoothstep(detail, .28, .84);
  }

  private applyPalette(palette: Palette) {
    this.applySelected(palette);
    const array = this.look.materials[palette.name].array;
    if (palette.array && array) this.setSurface(palette.array, array, array, 1);
  }

  private applySelected({ name, high: material }: Palette) {
    const { high, array } = this.look.materials[name];
    this.setSurface(material, array ?? high, high, this.quality.value, true);
  }

  private setSurface(material: Material, from: SurfaceSpec, to: SurfaceSpec, amount: number, selected = false) {
    material.color.set(from.color).lerp(this.highColor.set(to.color), amount);
    material.roughness = THREE.MathUtils.lerp(from.roughness, to.roughness, amount);
    for (const key of Object.keys(pbrDefaults) as (keyof typeof pbrDefaults)[]) {
      const value = THREE.MathUtils.lerp(from[key] ?? pbrDefaults[key], to[key] ?? pbrDefaults[key], amount);
      // Keep the selected shader variants stable when transmission or coat fades to zero.
      const stable = selected && (key === 'transmission' && to.transmission || key === 'clearcoat' && from.clearcoat);
      material[key] = stable ? Math.max(stableLayer, value) : value;
    }
    material.attenuationColor.set(to.attenuationColor ?? '#FFFFFF');
    material.attenuationDistance = to.attenuationDistance ?? Infinity;
  }
}
