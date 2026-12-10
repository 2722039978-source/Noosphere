import * as THREE from "three";
import type { ProjectLook } from './project-look';

type Surface = THREE.MeshPhysicalMaterial;
type Palette = { high: Surface; low?: Surface };

// The array and selected file share geometry. Morph their surface properties
// on one mesh so transparent shells never overlap during a quality change.
export class CardAppearance {
  private palettes = new Map<string, Palette>();

  register(name: string, high: Surface, low?: Surface) {
    this.palettes.set(name, { high, low });
  }

  applyProjectLook(look: ProjectLook) {
    for (const [name, { high, low }] of this.palettes) {
      const colors = look.materials[name];
      if (colors) {
        high.color.set(colors[0]);
        low?.color.set(colors[1] ?? colors[0]);
      }
      if (name === 'Frosted_Polymer') {
        high.attenuationColor.set(look.dark ? '#8a8a88' : '#eeeeec');
        low?.attenuationColor.set(look.dark ? '#656563' : '#dededc');
      }
    }
  }

  disposePalettes() {
    this.palettes.forEach(({ high, low }) => { high.dispose(); low?.dispose(); });
    this.palettes.clear();
  }

  prepare(group: THREE.Group) {
    for (const child of group.children) {
      const mesh = child as THREE.Mesh;
      const name = mesh.userData.surface as string;
      const palette = this.palettes.get(name);
      if (!palette) continue;
      const mat = palette.high.clone();
      const amount = { value: 0 };
      mesh.material = mat;
      mesh.userData.appearance = amount;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.archiveQuality = amount;
        shader.fragmentShader =
          "uniform float archiveQuality;\n" + shader.fragmentShader;
        if (name === "Frosted_Polymer") {
          shader.vertexShader =
            "varying float vArchiveHeight;\n" + shader.vertexShader;
          shader.vertexShader = shader.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\nvArchiveHeight = position.y / 3.7;",
          );
          shader.fragmentShader =
            "varying float vArchiveHeight;\n" + shader.fragmentShader;
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <color_fragment>",
            "#include <color_fragment>\ndiffuseColor.rgb *= mix(mix(vec3(0.46), vec3(1.0), smoothstep(0.1, 1.0, vArchiveHeight)), vec3(1.0), archiveQuality);",
          );
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <roughnessmap_fragment>",
            "#include <roughnessmap_fragment>\nroughnessFactor = mix(0.28, mix(0.48, 0.035, smoothstep(0.36, 0.68, vArchiveHeight)), archiveQuality);",
          );
        } else if (!palette.low) {
          // Stable screen-space coverage adds internal geometry without an
          // abrupt visibility toggle or a second transparent body.
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <color_fragment>",
            "#include <color_fragment>\nfloat coverage = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));\nif (archiveQuality <= coverage) discard;",
          );
        }
      };
      mat.customProgramCacheKey = () =>
        `archive-surface-${name}-${Boolean(palette.low)}`;
    }
  }

  apply(group: THREE.Group, value: number) {
    for (const child of group.children) {
      const mesh = child as THREE.Mesh;
      const palette = this.palettes.get(mesh.userData.surface);
      if (!palette) continue;
      mesh.userData.appearance.value = value;
      const { high, low } = palette;
      const mat = mesh.material as Surface;
      if (!low) {
        mat.color.copy(high.color);
        continue;
      }
      mat.color.copy(low.color).lerp(high.color, value);
      if (
        mat.attenuationColor &&
        low.attenuationColor &&
        high.attenuationColor
      ) {
        mat.attenuationColor
          .copy(low.attenuationColor)
          .lerp(high.attenuationColor, value);
        mat.attenuationDistance =
          Number.isFinite(low.attenuationDistance) &&
          Number.isFinite(high.attenuationDistance)
            ? THREE.MathUtils.lerp(
                low.attenuationDistance,
                high.attenuationDistance,
                value,
              )
            : high.attenuationDistance;
      }
      for (const key of [
        "roughness",
        "metalness",
        "transmission",
        "thickness",
        "clearcoat",
        "clearcoatRoughness",
      ] as const) {
        mat[key] = THREE.MathUtils.lerp(low[key] ?? 0, high[key] ?? 0, value);
      }
      // Keep the same transmission shader/pass throughout the transition.
      if (high.transmission > 0)
        mat.transmission = Math.max(0.000001, mat.transmission);
      // Crossing zero toggles USE_CLEARCOAT and compiles a new GPU program mid-motion.
      if (high.clearcoat > 0 || (low.clearcoat ?? 0) > 0)
        mat.clearcoat = Math.max(0.000001, mat.clearcoat);
    }
  }

}
