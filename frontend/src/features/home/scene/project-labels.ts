import { tr } from '../../../lib/language.ts';
import * as THREE from 'three';
import { atoms, bonds, ring } from './instrument.json';
import { ARCHIVE_VISIBLE_PROJECTS, middleElide, type ProjectArchiveCard } from './project-archive';

function printTexture(width: number, height: number, anisotropy: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(8, anisotropy);
  return texture;
}

function printLabel(context: CanvasRenderingContext2D, ordinal: string, name: string) {
  context.fillStyle = '#171716';
  context.fillRect(0, 0, 1024, 216);
  context.textBaseline = 'middle';
  context.font = '600 112px Consolas, monospace';
  context.fillStyle = '#fffaf1';
  context.fillText(ordinal + ' /', 40, 113, 250);
  context.font = '600 113px MiSans, "Microsoft YaHei", sans-serif';
  context.fillText(middleElide(name, 655, text => context.measureText(text).width), 321, 108);
}

/** Rack faces share one typeset strip. Print only real projects, leaving the
 * remaining carriers unmarked. The guard band prevents mip bleed at a slant. */
export class RackLabels {
  readonly texture: THREE.CanvasTexture;

  constructor(anisotropy: number) {
    this.texture = printTexture(512, ARCHIVE_VISIBLE_PROJECTS * 128, anisotropy);
  }

  sync(cards: readonly ProjectArchiveCard[]) {
    const ctx = this.texture.image.getContext('2d')!;
    ctx.fillStyle = '#171716';
    ctx.fillRect(0, 0, this.texture.image.width, this.texture.image.height);
    cards.forEach((card, index) => {
      ctx.save();
      ctx.translate(0, index * 128 + 10);
      ctx.scale(.5, .5);
      printLabel(ctx, String(card.ordinal ?? index + 1).padStart(2, '0'), card.name);
      ctx.restore();
    });
    this.texture.needsUpdate = true;
  }
}

/** The selected plate owns one name strip, regardless of project count. */
export class ProjectLabel {
  private texture: THREE.CanvasTexture;
  private reverse: THREE.CanvasTexture;
  private revision = '';

  constructor(model: THREE.Group, anisotropy: number, recess: THREE.Box3) {
    this.texture = printTexture(1024, 216, anisotropy);
    const size = recess.getSize(new THREE.Vector3());
    const label = new THREE.Mesh(new THREE.PlaneGeometry(size.x - .032, size.y - .018),
      new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1 }));
    label.name = 'Live project name';
    recess.getCenter(label.position);
    label.position.z = recess.max.z + .001;
    model.add(label);

    this.reverse = printTexture(1440, 1080, anisotropy);
    const engraving = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 2.7),
      new THREE.MeshBasicMaterial({ map: this.reverse, transparent: true, depthWrite: false, toneMapped: false }));
    engraving.name = 'Service plate lettering';
    engraving.rotation.y = Math.PI;
    engraving.position.z = -.354;
    model.add(engraving);
  }

  refreshFont() { this.revision = ''; }

  sync(card: ProjectArchiveCard | undefined, index: number) {
    const name = card?.name ?? 'Noosphere';
    const ordinal = String(card?.ordinal ?? index + 1).padStart(2, '0');
    const revision = JSON.stringify([ordinal, name, card?.threadCount, card?.taskCount, card?.memoryCount]);
    if (this.revision === revision) return;
    const context = this.texture.image.getContext('2d');
    if (!context) return;
    printLabel(context, ordinal, name);
    this.texture.needsUpdate = true;
    const reverse = this.reverse.image.getContext('2d')!;
    reverse.clearRect(0, 0, 1440, 1080);
    reverse.fillStyle = '#fff8e9';
    reverse.font = 'bold 75px Arial, sans-serif';
    reverse.fillText('Noosphere', 51, 88);
    reverse.fillStyle = '#ff761f';
    reverse.fillRect(450, 74, 15, 15);
    reverse.textAlign = 'right';
    reverse.font = '600 52px MiSans, sans-serif';
    reverse.fillStyle = '#fff8e9';
    reverse.fillText(ordinal + ' / ' + middleElide(name, 562, text => reverse.measureText(text).width), 1388, 84);
    reverse.textAlign = 'left';
    reverse.fillStyle = '#e7d7bf';
    reverse.fillRect(52, 133, 1336, 2);
    reverse.fillRect(52, 905, 1336, 2);
    if (!card) {
      reverse.font = '600 46px Consolas, monospace';
      reverse.fillText('OPTICAL ARCHIVE', 52, 1023);
      this.reverse.needsUpdate = true;
      this.revision = revision;
      return;
    }
    const counts = [card.threadCount, card.taskCount, card.memoryCount];
    [tr("对话"), tr("任务"), tr("记忆")].forEach((name, i) => {
      const x = i * 268 + 52;
      reverse.font = '500 42px MiSans, sans-serif';
      reverse.fillText(name, x, 1023);
      reverse.font = '600 56px Consolas, monospace';
      reverse.fillText(counts[i]?.toString().padStart(2, '0') ?? '—', x + 108, 1024, 120);
    });
    this.reverse.needsUpdate = true;
    this.revision = revision;
  }
}

export function mapDial(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute('position');
  const uv = new THREE.BufferAttribute(new Float32Array(position.count * 2), 2);
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, .5 + position.getX(i) / 5, .5 + position.getY(i) / 3.7);
  }
  geometry.setAttribute('uv', uv);
}

/** Instrument markings printed directly on the ceramic below the mechanism. */
export function dialTexture(geometry: THREE.BufferGeometry, anisotropy: number, pixelsPerUnit: number) {
  mapDial(geometry);
  const map = printTexture(5 * pixelsPerUnit, Math.round(3.7 * pixelsPerUnit), anisotropy);
  const ctx = map.image.getContext('2d')!;
  ctx.scale(pixelsPerUnit, -pixelsPerUnit);
  ctx.translate(2.5, -1.85);
  const ceramic = ctx.createLinearGradient(-1.4, 1.65, .95, -1.8);
  ceramic.addColorStop(0, '#f3e6d7');
  ceramic.addColorStop(.37, '#fffaf3');
  ceramic.addColorStop(1, '#efe3d3');
  ctx.fillStyle = ceramic;
  ctx.fillRect(-2.5, -1.85, 5, 3.7);

  // Soft contact occlusion from the ring and the glass molecule onto the
  // instrument face. Real-time cast shadows supply the directional component.
  const { cx, cy, gap, radius } = ring;
  const shade = (x: number, y: number, r: number, shadow: string) => {
    const falloff = ctx.createRadialGradient(x, y, 0, x, y, r);
    falloff.addColorStop(0, shadow);
    falloff.addColorStop(.37, shadow + '99');
    falloff.addColorStop(1, shadow + '00');
    ctx.fillStyle = falloff;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  };
  const shadow = ctx.createRadialGradient(cx + .06, cy - .087, 0, cx + .06, cy - .087, 1.57);
  for (const [stop, opacity] of [[0, .11], [.49, .045], [.61, .22], [.69, .37], [.755, .28], [.81, .33], [.925, .085], [1, 0]]) {
    shadow.addColorStop(stop, 'rgba(79,48,26,' + opacity + ')');
  }
  ctx.fillStyle = shadow;
  ctx.fillRect(-2.5, -1.85, 5, 3.7);
  for (const angle of [...ring.joins, gap - ring.gapHalf, gap + ring.gapHalf]) {
    const a = angle * Math.PI / 180;
    shade(cx + radius * Math.cos(a) + .05, cy + radius * Math.sin(a) - .07, .315, '#997d64');
  }
  ctx.globalAlpha = .34;
  for (const [i, j] of bonds) {
    ctx.beginPath();
    ctx.moveTo(atoms[i][0] + .066, atoms[i][1] - .093);
    ctx.lineTo(atoms[j][0] + .066, atoms[j][1] - .093);
    ctx.strokeStyle = '#a68a6e';
    ctx.lineWidth = .022;
    ctx.stroke();
  }
  ctx.globalAlpha = .62;
  for (const [x, y, z, r] of atoms) {
    shade(x + .058 + z * .19, y - .08 - z * .28, r * 1.83, '#81624c');
    shade(x + .065, y - .094, r * .86, '#ffecce');
  }
  ctx.globalAlpha = .67;
  for (const x of [-2.079, 2.079]) for (const y of [-1.427, 1.427]) {
    shade(x, y, .48, '#775033');
  }
  const a = gap * Math.PI / 180;
  ctx.globalAlpha = .5;
  shade(cx + radius * Math.cos(a), cy + radius * Math.sin(a), .51, '#ff9f21');
  ctx.globalAlpha = 1;
  // Narrow shade at the seating lip and a bright line where it meets enamel.
  for (const side of [-1, 1]) {
    for (const vertical of [true, false]) {
      const end = (vertical ? 2.32 : 1.668) * side;
      const lip = vertical ? ctx.createLinearGradient(end, 0, end * .91, 0)
        : ctx.createLinearGradient(0, end, 0, end * .91);
      lip.addColorStop(0, '#49290999');
      lip.addColorStop(.27, '#5027063b');
      lip.addColorStop(1, '#653d0f00');
      ctx.fillStyle = lip;
      ctx.fillRect(-2.5, -1.85, 5, 3.7);
    }
  }
  ctx.beginPath();
  ctx.moveTo(-1.62, 1.525);
  for (const [x, y] of [[1.66,1.525],[2.162,1.023],[2.162,-1.023],[1.66,-1.525],[-1.66,-1.525],
    [-2.162,-1.023],[-2.162,1.023],[-1.66,1.525]]) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.strokeStyle = '#fff9e9';
  ctx.lineWidth = .014;
  ctx.stroke();
  ctx.translate(.004, -.006);
  ctx.strokeStyle = '#a89884';
  ctx.lineWidth = .005;
  ctx.stroke();
  ctx.translate(-.004, .006);
  ctx.strokeStyle = '#655345';
  ctx.lineWidth = .006;
  ctx.setLineDash([.007, .023]);
  for (const [x, y, radius] of [[cx, cy, 1.451], [-1.006, -.175, .81]]) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineWidth = .004;
  ctx.strokeStyle = '#8b7b69';
  for (const [x, y] of [[-1.565, -.562], [1.86, .87], [1.78, -.814]]) {
    for (let i = -1; i < 6; i++) {
      const dist = i < 0 ? 0 : Math.sqrt(3) * .096;
      const a = Math.PI / 3 * i + Math.PI / 6;
      ctx.beginPath();
      for (let j = 0; j < 6; j++) {
        ctx.lineTo(x + Math.cos(a) * dist + .096 * Math.cos(j * Math.PI / 3),
          y + Math.sin(a) * dist + .096 * Math.sin(j * Math.PI / 3));
      }
      ctx.closePath();
      ctx.stroke();
    }
  }
  ctx.lineWidth = .008;
  ctx.strokeStyle = '#453f38';
  ctx.beginPath();
  for (const [x, y] of [[-.50, 1.32], [1.49, 1.285], [-1.205, .049], [1.65, -1.25], [-1.16, -1.29], [1.922, 0]]) {
    ctx.moveTo(x - .05, y); ctx.lineTo(x + .05, y);
    ctx.moveTo(x, y - .05); ctx.lineTo(x, y + .05);
  }
  ctx.stroke();
  ctx.save();
  ctx.scale(1 / 480, -1 / 480);
  ctx.font = 'bold 39px Arial, sans-serif';
  ctx.fillStyle = '#514a43';
  ctx.fillText('NOOSPHERE', -1.81 * 480, 1.154 * 480);
  ctx.font = '27px Consolas, monospace';
  ctx.fillText('OPTICAL ARCHIVE', -1.81 * 480, 1.238 * 480);
  ctx.restore();
  return map;
}
