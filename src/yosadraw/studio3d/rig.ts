import * as T from 'three';
import type { Key } from '../motion/keys';

/**
 * Rig de personajes: plantillas de esqueleto, pesos automáticos, cinemática inversa
 * (IK), «apuntar a» y utilidades para posar en espejo e importar animaciones.
 *
 * Convención de los huesos (la de Blender): un hueso va de su origen (cabeza) a su
 * cola, que en sus coordenadas locales está en `tail` (los creados aquí, en +Y).
 */
export type V3 = [number, number, number];
export interface BoneSpec { name: string; parent: string | null; head: V3; tail: V3; deform?: boolean }

const v3 = (a: V3) => new T.Vector3(a[0], a[1], a[2]);

/**
 * Matriz del mundo de un hueso que va de `head` a `tail`: su eje Y apunta a la cola y
 * su eje Z, lo más cerca posible de delante (+Z), para que girar «X» doble codos y
 * rodillas como se espera.
 */
export function boneBasis(head: V3, tail: V3): T.Matrix4 {
  const y = v3(tail).sub(v3(head));
  if (y.lengthSq() < 1e-12) y.set(0, 1, 0);
  y.normalize();
  const ref = Math.abs(y.z) > 0.9 ? new T.Vector3(0, y.z > 0 ? -1 : 1, 0) : new T.Vector3(0, 0, 1);
  const x = new T.Vector3().crossVectors(y, ref).normalize();
  const z = new T.Vector3().crossVectors(x, y).normalize();
  return new T.Matrix4().makeBasis(x, y, z).setPosition(v3(head));
}

/**
 * Esqueleto humano (19 huesos) ajustado a la caja de un personaje que mira a +Z.
 * Sirve tanto para personajes en pose T (brazos abiertos) como con los brazos bajados.
 * Rodillas un poco adelantadas y codos un poco atrás: así la IK sabe hacia dónde doblar.
 */
export function humanoidSpec(min: V3, max: V3): BoneSpec[] {
  const H = Math.max(0.1, max[1] - min[1]), y0 = min[1];
  const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
  const hw = Math.max(0.05 * H, (max[0] - min[0]) / 2);
  const Y = (k: number) => y0 + k * H;
  const out: BoneSpec[] = [
    { name: 'Raíz', parent: null, head: [cx, y0, cz], tail: [cx, y0, cz + 0.25 * H], deform: false },
    { name: 'Cadera', parent: 'Raíz', head: [cx, Y(0.52), cz], tail: [cx, Y(0.58), cz] },
    { name: 'Columna', parent: 'Cadera', head: [cx, Y(0.58), cz], tail: [cx, Y(0.68), cz] },
    { name: 'Pecho', parent: 'Columna', head: [cx, Y(0.68), cz], tail: [cx, Y(0.8), cz] },
    { name: 'Cuello', parent: 'Pecho', head: [cx, Y(0.8), cz], tail: [cx, Y(0.87), cz] },
    { name: 'Cabeza', parent: 'Cuello', head: [cx, Y(0.87), cz], tail: [cx, Y(1), cz] },
  ];
  const tpose = hw > 0.33 * H;
  const legX = Math.min(0.065 * H, hw * 0.45);
  for (const [sfx, sx] of [['L', 1], ['R', -1]] as const) {
    const X = (d: number) => cx + sx * d;
    const sh: V3 = [X(0.1 * H), Y(0.79), cz];
    out.push({ name: `Hombro.${sfx}`, parent: 'Pecho', head: [X(0.02 * H), Y(0.78), cz], tail: sh });
    if (tpose) {
      const reach = Math.max(0.2 * H, hw * 0.97 - 0.1 * H);
      const el: V3 = [X(0.1 * H + reach * 0.42), Y(0.79), cz - 0.012 * H], wr: V3 = [X(0.1 * H + reach * 0.82), Y(0.79), cz], tip: V3 = [X(0.1 * H + reach), Y(0.79), cz];
      out.push({ name: `Brazo.${sfx}`, parent: `Hombro.${sfx}`, head: sh, tail: el }, { name: `Antebrazo.${sfx}`, parent: `Brazo.${sfx}`, head: el, tail: wr }, { name: `Mano.${sfx}`, parent: `Antebrazo.${sfx}`, head: wr, tail: tip });
    } else {
      const ax = Math.max(0.13 * H, Math.min(hw * 0.92, 0.22 * H));
      const el: V3 = [X(ax * 0.85), Y(0.62), cz - 0.015 * H], wr: V3 = [X(ax), Y(0.47), cz], tip: V3 = [X(ax * 1.03), Y(0.39), cz];
      out.push({ name: `Brazo.${sfx}`, parent: `Hombro.${sfx}`, head: sh, tail: el }, { name: `Antebrazo.${sfx}`, parent: `Brazo.${sfx}`, head: el, tail: wr }, { name: `Mano.${sfx}`, parent: `Antebrazo.${sfx}`, head: wr, tail: tip });
    }
    const hip: V3 = [X(legX), Y(0.5), cz], knee: V3 = [X(legX), Y(0.27), cz + 0.015 * H], ankle: V3 = [X(legX), Y(0.045), cz - 0.01 * H], toe: V3 = [X(legX), y0 + 0.005 * H, cz + 0.11 * H];
    out.push({ name: `Muslo.${sfx}`, parent: 'Cadera', head: hip, tail: knee }, { name: `Pierna.${sfx}`, parent: `Muslo.${sfx}`, head: knee, tail: ankle }, { name: `Pie.${sfx}`, parent: `Pierna.${sfx}`, head: ankle, tail: toe });
  }
  return out;
}
/** Cadena de huesos (cola, tentáculo, cuerda, pelo, serpiente…). */
export function chainSpec(head: V3, tail: V3, n: number, name = 'Cadena'): BoneSpec[] {
  const k = Math.max(1, Math.min(32, Math.round(n)));
  const at = (i: number): V3 => [head[0] + ((tail[0] - head[0]) * i) / k, head[1] + ((tail[1] - head[1]) * i) / k, head[2] + ((tail[2] - head[2]) * i) / k];
  return Array.from({ length: k }, (_, i) => ({ name: `${name} ${i + 1}`, parent: i ? `${name} ${i}` : null, head: at(i), tail: at(i + 1) }));
}
/** Cuadrúpedo (perro, gato, caballo) ajustado a una caja con la cabeza hacia +Z. */
export function quadrupedSpec(min: V3, max: V3): BoneSpec[] {
  const H = Math.max(0.1, max[1] - min[1]), L = Math.max(0.1, max[2] - min[2]), y0 = min[1];
  const cx = (min[0] + max[0]) / 2, z0 = min[2], hw = Math.max(0.05, (max[0] - min[0]) / 2);
  const Z = (k: number) => z0 + k * L, Y = (k: number) => y0 + k * H;
  const back = Y(0.68);
  const out: BoneSpec[] = [
    { name: 'Raíz', parent: null, head: [cx, y0, Z(0.5)], tail: [cx, y0, Z(0.7)], deform: false },
    { name: 'Cadera', parent: 'Raíz', head: [cx, back, Z(0.22)], tail: [cx, back, Z(0.4)] },
    { name: 'Columna', parent: 'Cadera', head: [cx, back, Z(0.4)], tail: [cx, back, Z(0.62)] },
    { name: 'Pecho', parent: 'Columna', head: [cx, back, Z(0.62)], tail: [cx, Y(0.72), Z(0.78)] },
    { name: 'Cuello', parent: 'Pecho', head: [cx, Y(0.72), Z(0.78)], tail: [cx, Y(0.88), Z(0.86)] },
    { name: 'Cabeza', parent: 'Cuello', head: [cx, Y(0.88), Z(0.86)], tail: [cx, Y(0.84), Z(1)] },
    ...chainSpec([cx, back, Z(0.22)], [cx, Y(0.55), Z(0)], 3, 'Cola').map((b, i) => ({ ...b, parent: i ? b.parent : 'Cadera' })),
  ];
  const lx = hw * 0.55;
  for (const [sfx, sx] of [['L', 1], ['R', -1]] as const) {
    const X = cx + sx * lx;
    for (const [part, z, par] of [['Pata delantera', 0.74, 'Pecho'], ['Pata trasera', 0.24, 'Cadera']] as const) {
      const a: V3 = [X, Y(0.6), Z(z)], b: V3 = [X, Y(0.32), Z(z) + (par === 'Pecho' ? -0.02 : 0.03) * L], c: V3 = [X, Y(0.05), Z(z)], d: V3 = [X, y0, Z(z) + 0.06 * L];
      out.push({ name: `${part} 1.${sfx}`, parent: par, head: a, tail: b }, { name: `${part} 2.${sfx}`, parent: `${part} 1.${sfx}`, head: b, tail: c }, { name: `${part} 3.${sfx}`, parent: `${part} 2.${sfx}`, head: c, tail: d });
    }
  }
  return out;
}

/** Distancia de `p` al segmento a–b. */
function segDist(px: number, py: number, pz: number, a: V3, b: V3): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const L2 = dx * dx + dy * dy + dz * dz;
  let t = L2 > 0 ? ((px - a[0]) * dx + (py - a[1]) * dy + (pz - a[2]) * dz) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = a[0] + dx * t - px, y = a[1] + dy * t - py, z = a[2] + dz * t - pz;
  return Math.sqrt(x * x + y * y + z * z);
}
/**
 * Pesos automáticos: cada vértice (en el mundo) se reparte entre los huesos más
 * cercanos (hasta 4), con una caída fuerte (1/d⁴) para que cada parte siga a su hueso y
 * las articulaciones se doblen suaves. `rigid` = todo al hueso más cercano (piezas
 * duras: robots, armaduras). Los huesos que no deforman no reciben peso.
 */
export function autoWeights(verts: ArrayLike<number>, bones: { head: V3; tail: V3; deform: boolean }[], rigid = false): { idx: number[]; wt: number[] } {
  const n = verts.length / 3, idx = new Array<number>(n * 4).fill(0), wt = new Array<number>(n * 4).fill(0);
  const use = bones.map((b, i) => (b.deform ? i : -1)).filter(i => i >= 0);
  if (!use.length) return { idx, wt };
  let size = 0;
  for (const i of use) size = Math.max(size, Math.hypot(bones[i].tail[0] - bones[i].head[0], bones[i].tail[1] - bones[i].head[1], bones[i].tail[2] - bones[i].head[2]));
  const eps = Math.max(1e-4, size * 0.05);
  const d = new Float64Array(use.length);
  for (let v = 0; v < n; v++) {
    const px = verts[v * 3], py = verts[v * 3 + 1], pz = verts[v * 3 + 2];
    for (let j = 0; j < use.length; j++) d[j] = segDist(px, py, pz, bones[use[j]].head, bones[use[j]].tail);
    const order = Array.from(use.keys()).sort((a, b) => d[a] - d[b]).slice(0, rigid ? 1 : 4);
    const w = order.map(j => 1 / Math.pow(d[j] + eps, 4));
    let sum = w.reduce((a, b) => a + b, 0);
    // Los pesos muy pequeños sobran (sólo cuestan y ensucian).
    for (let k = 0; k < w.length; k++) if (w[k] / sum < 0.02) w[k] = 0;
    sum = w.reduce((a, b) => a + b, 0) || 1;
    order.forEach((j, k) => { idx[v * 4 + k] = use[j]; wt[v * 4 + k] = Math.round((w[k] / sum) * 1000) / 1000; });
  }
  return { idx, wt };
}
/** Normaliza los 4 pesos de cada vértice (suman 1; si todos son 0, quedan en 0). */
export function normalizeWeights(wt: number[]) {
  for (let v = 0; v < wt.length; v += 4) {
    const s = wt[v] + wt[v + 1] + wt[v + 2] + wt[v + 3];
    if (s > 1e-6) for (let k = 0; k < 4; k++) wt[v + k] = Math.round((wt[v + k] / s) * 1000) / 1000;
  }
}
/** Peso de un hueso en un vértice. */
export function weightOf(idx: number[], wt: number[], v: number, bone: number): number {
  let w = 0;
  for (let k = 0; k < 4; k++) if (idx[v * 4 + k] === bone) w += wt[v * 4 + k];
  return w;
}
/**
 * Pone el peso `w` de un hueso en un vértice: ocupa la ranura que ya tenía, una vacía
 * o la de menos peso; el resto de huesos se reescala para que todo sume 1.
 */
export function setWeight(idx: number[], wt: number[], v: number, bone: number, w: number) {
  w = Math.max(0, Math.min(1, w));
  const o = v * 4;
  let slot = -1;
  for (let k = 0; k < 4; k++) if (idx[o + k] === bone && wt[o + k] > 0) { slot = k; break; }
  if (slot < 0) {
    if (w <= 0) return;
    let low = 0;
    for (let k = 1; k < 4; k++) if (wt[o + k] < wt[o + low]) low = k;
    slot = low; idx[o + slot] = bone; wt[o + slot] = 0;
  }
  const rest = [0, 1, 2, 3].filter(k => k !== slot), others = rest.reduce((a, k) => a + wt[o + k], 0);
  wt[o + slot] = w;
  if (others > 1e-6) for (const k of rest) wt[o + k] = (wt[o + k] / others) * (1 - w);
  else if (w < 1 && w > 0) { /* sin otros huesos: queda con su peso parcial (se normaliza al dibujar) */ }
  for (let k = 0; k < 4; k++) wt[o + k] = Math.round(wt[o + k] * 1000) / 1000;
}

// ---------------------------------------------------------------- IK y apuntar

const _q = new T.Quaternion(), _pq = new T.Quaternion(), _lq = new T.Quaternion(), _p = new T.Vector3(), _s = new T.Vector3(), _tp = new T.Vector3(), _ts = new T.Vector3();
const _a = new T.Vector3(), _b = new T.Vector3(), _j = new T.Vector3(), _e = new T.Vector3();
/** Gira un nodo (matriz local, sin actualización automática) por `qWorld` alrededor de su origen. */
function rotateWorld(node: T.Object3D, qWorld: T.Quaternion) {
  node.matrix.decompose(_p, _lq, _s);
  if (node.parent) node.parent.matrixWorld.decompose(_tp, _pq, _ts); else _pq.identity();
  // local' = P⁻¹ · q · P · local
  _q.copy(_pq).invert().multiply(qWorld).multiply(_pq).multiply(_lq).normalize();
  node.matrix.compose(_p, _q, _s);
  node.updateMatrixWorld(true);
}
/** Punta (cola) de un hueso en el mundo. */
export function tailWorld(node: T.Object3D, tail: T.Vector3, out = new T.Vector3()) { return out.copy(tail).applyMatrix4(node.matrixWorld); }
/**
 * Cinemática inversa (CCD) con polo: gira los huesos de `chain` (de la raíz al final)
 * para que la cola del último llegue a `target`; `pole` decide hacia dónde se doblan
 * (rodillas y codos). Trabaja sobre las matrices locales de los nodos.
 */
export function solveIK(chain: T.Object3D[], tail: T.Vector3, target: T.Vector3, pole: T.Vector3 | null = null, iters = 14) {
  if (!chain.length) return;
  const end = chain[chain.length - 1];
  for (let it = 0; it < iters; it++) {
    for (let i = chain.length - 1; i >= 0; i--) {
      const jn = chain[i];
      _j.setFromMatrixPosition(jn.matrixWorld);
      tailWorld(end, tail, _e);
      _a.subVectors(_e, _j); _b.subVectors(target, _j);
      if (_a.lengthSq() < 1e-12 || _b.lengthSq() < 1e-12) continue;
      _a.normalize(); _b.normalize();
      if (_a.dot(_b) > 0.999999) continue;
      rotateWorld(jn, new T.Quaternion().setFromUnitVectors(_a, _b));
    }
    if (tailWorld(end, tail, _e).distanceToSquared(target) < 1e-8) break;
  }
  if (pole && chain.length >= 2) {
    // Gira la cadena entera sobre el eje raíz→objetivo para que la articulación mire al polo.
    const root = new T.Vector3().setFromMatrixPosition(chain[0].matrixWorld);
    const axis = tailWorld(end, tail).sub(root);
    if (axis.lengthSq() < 1e-10) return;
    axis.normalize();
    const mid = new T.Vector3().setFromMatrixPosition(chain[1].matrixWorld).sub(root);
    const pv = pole.clone().sub(root);
    mid.addScaledVector(axis, -mid.dot(axis)); pv.addScaledVector(axis, -pv.dot(axis));
    if (mid.lengthSq() < 1e-10 || pv.lengthSq() < 1e-10) return;
    mid.normalize(); pv.normalize();
    const ang = Math.atan2(new T.Vector3().crossVectors(mid, pv).dot(axis), mid.dot(pv));
    rotateWorld(chain[0], new T.Quaternion().setFromAxisAngle(axis, ang));
  }
}
/** Apuntar: gira el hueso para que su cola mire a `target` (cabeza, ojos, torretas). */
export function aimAt(node: T.Object3D, tail: T.Vector3, target: T.Vector3) {
  _j.setFromMatrixPosition(node.matrixWorld);
  tailWorld(node, tail, _e);
  _a.subVectors(_e, _j); _b.subVectors(target, _j);
  if (_a.lengthSq() < 1e-12 || _b.lengthSq() < 1e-12) return;
  rotateWorld(node, new T.Quaternion().setFromUnitVectors(_a.normalize(), _b.normalize()));
}

// ---------------------------------------------------------------- espejo y animaciones importadas

/** Nombre del hueso del otro lado (Brazo.L ↔ Brazo.R, LeftArm ↔ RightArm, Izq ↔ Der…), o null. */
export function mirrorName(n: string): string | null {
  const pairs: [RegExp, string, string][] = [
    [/([._ -])L$/, 'L', 'R'], [/([._ -])R$/, 'R', 'L'], [/([._ -])l$/, 'l', 'r'], [/([._ -])r$/, 'r', 'l'],
  ];
  for (const [re, , to] of pairs) if (re.test(n)) return n.replace(re, `$1${to}`);
  // Palabras completas: «Cadera» no es «Ca-der-a». En minúscula, la palabra empieza tras un
  // separador o al principio; las abreviaturas (Izq/Der) no pueden seguir con minúscula.
  const words: [string, string, boolean][] = [['Left', 'Right', false], ['left', 'right', false], ['LEFT', 'RIGHT', false], ['Izquierd', 'Derech', false], ['izquierd', 'derech', false], ['Izq', 'Der', true], ['izq', 'der', true]];
  for (const [a, b, abbr] of words) {
    for (const [x, y] of [[a, b], [b, a]]) {
      const pre = x[0] === x[0].toLowerCase() ? '(^|[^a-zA-ZáéíóúñÁÉÍÓÚÑ])' : '()';
      const re = new RegExp(`${pre}${x}${abbr ? '(?![a-záéíóúñ])' : ''}`);
      if (re.test(n)) return n.replace(re, `$1${y}`);
    }
  }
  return null;
}
/** Quita prefijos de programas («mixamorig:Hips» → «hips») para emparejar huesos por nombre. */
export function boneKey(n: string): string { return n.replace(/^.*[:|]/, '').replace(/^(mixamorig|bip0?1|armature|def)[_ .-]?/i, '').replace(/[\s_.-]/g, '').toLowerCase(); }
/** Ángulo (grados) sin saltos respecto al anterior: 179 → -179 se queda en 181. */
export const unwrapDeg = (prev: number, cur: number) => cur + 360 * Math.round((prev - cur) / 360);
/**
 * Keyframes a partir de muestras (una por fotograma), quitando los que se pueden
 * deducir en línea recta de sus vecinos con un error menor que `tol`. Devuelve null si
 * el valor no cambia (basta con el valor fijo).
 */
export function bakeKeys(times: number[], vals: number[], tol: number): Key[] | null {
  const n = vals.length;
  if (!n) return null;
  let lo = vals[0], hi = vals[0];
  for (const v of vals) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (hi - lo <= tol) return null;
  const keep = [0];
  let a = 0;
  for (let i = 2; i < n; i++) {
    let ok = true;
    for (let j = a + 1; j < i; j++) {
      const u = (times[j] - times[a]) / Math.max(1e-9, times[i] - times[a]);
      if (Math.abs(vals[a] + (vals[i] - vals[a]) * u - vals[j]) > tol) { ok = false; break; }
    }
    if (!ok) { keep.push(i - 1); a = i - 1; }
  }
  if (keep[keep.length - 1] !== n - 1) keep.push(n - 1);
  return keep.map(i => ({ t: Math.round(times[i] * 10000) / 10000, v: Math.round(vals[i] * 10000) / 10000, e: 'linear' }));
}
