import * as THREE from 'three';
import { middleElide, type ProjectArchiveCard } from './project-archive';
import type { ProjectLook } from './project-look';

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const width = 1024;
const height = 476;
const contentWidth = 928;
const left = 48;
const headingFont = '700 84px MiSans, "Microsoft YaHei", sans-serif';
const metadataFont = '52px "JetBrains Mono", "Cascadia Code", Consolas, "Microsoft YaHei", monospace';
const eyebrowFont = '600 44px "JetBrains Mono", "Cascadia Code", Consolas, "Microsoft YaHei", monospace';

type Label = {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  canvas: HTMLCanvasElement;
  reveal: { value: number };
  revision: string;
};

export class ProjectLabels {
  private labels = new Map<string, Label>();
  private fontLoaded = false;
  private geometry: THREE.PlaneGeometry;
  private offset = new THREE.Vector3();

  constructor(private scene: THREE.Scene, private anisotropy: number, recess: THREE.Box3) {
    const size = recess.getSize(new THREE.Vector3());
    const inset = .011;
    const printHeight = Math.min(size.y - inset * 2, (size.x - inset * 2) * height / width);
    this.geometry = new THREE.PlaneGeometry(printHeight * width / height, printHeight);
    recess.getCenter(this.offset);
    this.offset.z = recess.max.z + .0004;
  }

  markFontLoaded() { this.fontLoaded = true; }

  private create() {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = this.anisotropy;
    const material = new THREE.MeshStandardMaterial({
      map, roughness: .66, metalness: .05, fog: true, toneMapped: true,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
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

    const paper = look.materials.Printed_Label.high.color;
    projects.forEach((card, index) => {
      const label = this.labels.get(card.id) ?? this.create();
      this.labels.set(card.id, label);
      const status = card.pendingApprovalCount ? '待审批' : card.running ? '运行中' : '就绪';
      const dotColor = card.pendingApprovalCount ? look.signal : card.running ? look.teal : look.amber;
      const revision = JSON.stringify([index, card.name, card.path, card.threadCount, card.taskCount, card.memoryCount,
        card.lastOpenedAt, status, dotColor, paper, look.ink, look.metadata, look.amber, this.fontLoaded]);
      if (label.revision === revision) return;
      const context = label.canvas.getContext('2d');
      if (!context) return;

      /* Matte carbon archival plate with subtle warm hairline frame */
      context.fillStyle = paper;
      context.fillRect(0, 0, width, height);

      /* Left specimen lightguide accent stripe */
      context.fillStyle = dotColor;
      context.fillRect(0, 0, 14, height);

      /* Hairline top-header rule */
      context.strokeStyle = 'rgba(255, 244, 230, 0.16)';
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(left, 102);
      context.lineTo(width - left, 102);
      context.stroke();

      /* Eyebrow: mark + SPECIMEN index + right status telemetry */
      context.font = eyebrowFont;
      this.drawMark(context, left + 22, 58, look.amber);
      context.fillStyle = look.metadata;
      context.fillText(`SPECIMEN / ${String(index + 1).padStart(2, '0')}`, left + 56, 74);

      context.fillStyle = card.pendingApprovalCount ? look.signal : card.running ? look.teal : look.metadata;
      context.textAlign = 'right';
      context.fillText(status, width - left - 32, 74);
      context.textAlign = 'left';

      context.fillStyle = dotColor;
      context.beginPath();
      context.arc(width - left - 10, 58, 9, 0, Math.PI * 2);
      context.fill();

      /* Bold project title with Sakiko orange period punctuation */
      context.fillStyle = look.ink;
      context.font = headingFont;
      const titleText = middleElide(card.name, contentWidth - 28, text => context.measureText(text).width);
      context.fillText(titleText, left, 198);
      const titleWidth = context.measureText(titleText).width;
      context.fillStyle = look.amber;
      context.fillText('.', left + titleWidth + 2, 198);

      /* Mono path & telemetry footer */
      context.fillStyle = look.metadata;
      context.font = metadataFont;
      context.fillText(middleElide(card.path, contentWidth, text => context.measureText(text).width), left, 276);

      context.strokeStyle = 'rgba(255, 244, 230, 0.10)';
      context.beginPath();
      context.moveTo(left, 314);
      context.lineTo(width - left, 314);
      context.stroke();

      const amount = (value: number | undefined) => Number.isSafeInteger(value) && value! >= 0 ? String(value).padStart(2, '0') : '—';
      const counts = `${amount(card.threadCount)} 对话  │  ${amount(card.taskCount)} 任务  │  ${amount(card.memoryCount)} 记忆`;
      context.fillStyle = look.ink;
      context.globalAlpha = .86;
      context.fillText(middleElide(counts, contentWidth, text => context.measureText(text).width), left, 372);
      context.globalAlpha = 1;

      const opened = card.lastOpenedAt ? new Date(card.lastOpenedAt) : null;
      const openedText = opened && Number.isFinite(opened.valueOf()) ? date.format(opened) : '最后打开 —';
      context.fillStyle = look.metadata;
      context.fillText(middleElide(openedText, contentWidth, text => context.measureText(text).width), left, 434);

      label.mesh.material.map!.needsUpdate = true;
      label.revision = revision;
    });
  }

  private drawMark(context: CanvasRenderingContext2D, x: number, y: number, color: string) {
    /* Sakiko-inspired precision 6-ray asterisk / orbital mark */
    context.strokeStyle = color;
    context.lineWidth = 4;
    context.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const angle = (i * Math.PI) / 3;
      const dx = Math.cos(angle) * 14;
      const dy = Math.sin(angle) * 14;
      context.beginPath();
      context.moveTo(x - dx, y - dy);
      context.lineTo(x + dx, y + dy);
      context.stroke();
    }
  }

  attach(id: string, position: THREE.Vector3, rotation: THREE.Euler, reveal: number) {
    const label = this.labels.get(id);
    if (!label) return;
    label.mesh.visible = reveal > 0;
    label.mesh.quaternion.setFromEuler(rotation);
    label.mesh.position.copy(this.offset).applyQuaternion(label.mesh.quaternion).add(position);
    label.reveal.value = reveal;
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
