import * as THREE from 'three';
import { middleElide, type ProjectArchiveCard } from './project-archive';
import type { ProjectLook } from './project-look';

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const WIDTH = 1024;
const HEIGHT = 476;
const contentWidth = 940;
const left = 42;
const headingFont = '600 83px MiSans, "Microsoft YaHei", sans-serif';
const metadataFont = '58px "Cascadia Code", Consolas, monospace';

type Label = {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  canvas: HTMLCanvasElement;
  reveal: { value: number };
  revision: string;
};

export class ProjectLabels {
  private labels = new Map<string, Label>();
  private fontLoaded = false;
  private geometry = new THREE.PlaneGeometry(.99, .46);
  private offset = new THREE.Vector3(-1.36, 3.04, .255);

  constructor(private scene: THREE.Scene, private anisotropy: number) {}

  markFontLoaded() { this.fontLoaded = true; }

  private create() {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = this.anisotropy;
    const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false, fog: false });
    const reveal = { value: 1 };
    material.onBeforeCompile = shader => {
      shader.uniforms.projectLabelReveal = reveal;
      shader.fragmentShader = 'uniform float projectLabelReveal;\n' + shader.fragmentShader.replace(
        '#include <map_fragment>',
        '#include <map_fragment>\nif (vMapUv.y < 1.0 - projectLabelReveal) discard;',
      );
    };
    material.customProgramCacheKey = () => 'project-archive-label';
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.visible = false;
    this.scene.add(mesh);
    return { canvas, mesh, reveal, revision: '' };
  }

  sync(projects: readonly ProjectArchiveCard[], look: ProjectLook) {
    const current = new Set(projects.map(project => project.id));
    for (const [id, label] of this.labels) {
      if (!current.has(id)) {
        this.remove(label);
        this.labels.delete(id);
      }
    }

    for (const card of projects) {
      const label = this.labels.get(card.id) ?? this.create();
      this.labels.set(card.id, label);
      const revision = JSON.stringify([card.name, card.path, card.threadCount, card.taskCount, card.memoryCount,
        card.lastOpenedAt, look.paper, look.ink, look.metadata, this.fontLoaded]);
      if (label.revision === revision) continue;
      const context = label.canvas.getContext('2d');
      if (!context) continue;
      context.fillStyle = look.paper;
      context.fillRect(0, 0, WIDTH, HEIGHT);
      context.strokeStyle = look.metadata;
      context.globalAlpha = .28;
      context.lineWidth = 2;
      context.strokeRect(12, 12, WIDTH - 24, HEIGHT - 24);
      context.globalAlpha = 1;
      context.fillStyle = look.ink;
      context.font = headingFont;
      context.fillText(middleElide(card.name, contentWidth, text => context.measureText(text).width), left, 118);
      context.fillStyle = look.metadata;
      context.font = metadataFont;
      context.fillText(middleElide(card.path, contentWidth, text => context.measureText(text).width), left, 209);
      const amount = (value: number | undefined) => Number.isSafeInteger(value) && value! >= 0 ? String(value) : '—';
      const counts = `${amount(card.threadCount)} 对话 · ${amount(card.taskCount)} 任务 · ${amount(card.memoryCount)} 记忆`;
      context.fillText(middleElide(counts, contentWidth, text => context.measureText(text).width), left, 308);
      const opened = card.lastOpenedAt ? new Date(card.lastOpenedAt) : null;
      const openedText = opened && Number.isFinite(opened.valueOf()) ? date.format(opened) : '最后打开 —';
      context.fillText(openedText, left, 393);
      label.mesh.material.map!.needsUpdate = true;
      label.revision = revision;
    }
  }

  attach(id: string, position: THREE.Vector3, rotation: THREE.Euler, scale: number, reveal: number) {
    const label = this.labels.get(id);
    if (!label) return;
    label.mesh.visible = reveal > 0 && scale > 0;
    label.mesh.quaternion.setFromEuler(rotation);
    label.mesh.position.copy(this.offset);
    // The larger sheet stays inside the selected cassette's left panel.
    label.mesh.position.x += (scale - 1) * .27;
    label.mesh.position.applyQuaternion(label.mesh.quaternion).add(position);
    label.mesh.scale.setScalar(scale);
    label.reveal.value = reveal;
    return label.mesh.position;
  }

  private remove(label: Label) {
    label.mesh.removeFromParent();
    label.mesh.material.map?.dispose();
    label.mesh.material.dispose();
  }

  dispose() {
    for (const label of this.labels.values()) this.remove(label);
    this.labels.clear();
    this.geometry.dispose();
  }
}
