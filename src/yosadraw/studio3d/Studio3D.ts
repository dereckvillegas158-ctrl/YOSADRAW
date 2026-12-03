import { Box3, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { Document } from '../doc/Document';
import type { CanvasEngine } from '../engine';
import { Emitter } from '../engine/Emitter';
import { keyAt, setValue, toggleKey, valueAt, type EaseType, type Key, type Prop } from '../motion/keys';
import { setEase, smoothProp, type EaseSpec } from '../motion/keytools';
import type { ProjectLibrary } from '../project/library';
import { toast } from '../ui/dom';
import { genDef, type GenType } from './generators';
import { WMATS, generateModel, guessRole, roleMotion, type WMat } from './weaponGen';
import { DEFAULT_MODEL, REAL_MODELS, type RealModel } from './realGuns';
import * as M from './mesh';
import { autoWeights, boneBasis, chainSpec, humanoidSpec, mirrorName, quadrupedSpec, setWeight, type BoneSpec, type V3 } from './rig';
import {
  History3, LIQUIDS, PRIMS, defaultWeapon, type PartRole, type Weapon3, type WeaponKind, type WPart3, cameraObject, cardPhys, defaultFluid, type Fluid3, type LiquidType, PART_TYPES, defaultParticles, type Particles3, type PartType, defaultAudio, defaultTuber, type Audio3, type Part3, defaultObjStyle, type ObjStyle, defaultCtrl, defaultFx, defaultPhys, type Ctrl3, type Fx3, type Phys3, type Rule3, clone, effLocked, forEachMatProp, forEachProp3, genObject, lightObject, newMaterial, newObject, newScene, objOf, presetMaterial,
  primHeight, primObject, rebuild, sceneOf, sid, subtree, boneObject, type LightType, type Mat3, type Obj3, type PrimType, type Scene3, type Studio3,
} from './model';

export type Mode3 = 'object' | 'edit';
export type SelMode = 'vert' | 'edge' | 'face';
export type Tool3 = 'select' | 'move' | 'rotate' | 'scale' | 'create' | 'block' | 'paint' | 'aim' | 'weights';
import type { Shading } from './prefs';

export type { Prefs3, Shading } from './prefs';
export { normalizePrefs3 } from './prefs';
import type { Prefs3 } from './prefs';

export interface Studio3Deps { engine: CanvasEngine; projects: ProjectLibrary; prefs: Prefs3; persist: () => void }

const TF_KEYS = ['px', 'py', 'pz', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz'] as const;
type TfKey = typeof TF_KEYS[number];
const D2R = Math.PI / 180;

/** Portapapeles de keyframes 3D: por propiedad, con tiempos relativos. */
interface KeyClip3 { items: { path: string; keys: Key<unknown>[] }[] }

/**
 * Estado y acciones de YOSADRAW 3D Studio (sin interfaz): proyecto, historial,
 * selección de objetos y de vértices/aristas/caras, modo objeto/edición, herramienta,
 * tiempo y reproducción. El visor y los paneles escuchan sus eventos.
 */
export class Studio3D extends Emitter<{ change: string; select: void; time: number; mode: void; tool: void; open: boolean; play: boolean; view: void }> {
  hist: History3 | null = null;
  doc: Document | null = null;
  /** Objetos elegidos (el último es el activo). */
  sel: string[] = [];
  mode: Mode3 = 'object';
  selMode: SelMode = 'face';
  ev = new Set<number>(); ee = new Set<string>(); ef = new Set<number>();
  tool: Tool3 = 'move';
  createPrim: PrimType | { gen: GenType } = 'box';
  block = { size: 1, prim: 'box' as PrimType, mat: '' };
  paint = { color: '#ff4d6d', size: 24, opacity: 1 };
  snap = true;
  /** Restricción de eje del gizmo (null = libre). */
  axis: 'x' | 'y' | 'z' | null = null;
  playing = false;
  private raf = 0;
  private keyClip: KeyClip3 | null = null;
  private objClip: { objs: Obj3[]; mats: Mat3[] } | null = null;

  constructor(readonly deps: Studio3Deps) { super(); }

  get prefs() { return this.deps.prefs; }
  get active() { return !!this.hist; }
  get s(): Studio3 { return this.hist!.s; }
  get scene(): Scene3 { return sceneOf(this.s); }
  get time() { return this.s.time; }
  get fps() { return this.scene.fps; }
  /** Pintar pesos: hueso activo y pincel (radio en m, fuerza 0..1, modo). */
  weightBone: string | null = null;
  wBrush: { radius: number; strength: number; mode: 'add' | 'sub' | 'set' | 'smooth'; mirror: boolean } = { radius: 0.15, strength: 0.5, mode: 'add', mirror: false };
  setWeightBone(id: string | null) { this.weightBone = id; this.emit('select', undefined); }
  get selected(): Obj3[] { return this.hist ? this.sel.map(id => objOf(this.scene, id)).filter((o): o is Obj3 => !!o) : []; }
  get one(): Obj3 | null { const s = this.selected; return s.length ? s[s.length - 1] : null; }
  obj(id: string) { return objOf(this.scene, id); }
  mat(id: string) { return this.s.materials.find(m => m.id === id); }

  // ---------------------------------------------------------------- abrir

  open(doc: Document) {
    this.close();
    this.doc = doc;
    this.hist = new History3(doc.s3d!, (s, label) => this.changed(s, label));
    this.sel = []; this.mode = 'object'; this.clearEdit();
    this.emit('open', true);
    this.emit('change', '');
  }
  close() {
    if (!this.hist) return;
    this.pause();
    this.hist = null; this.doc = null; this.sel = [];
    this.emit('open', false);
  }
  private changed(s: Studio3, label: string) {
    if (this.doc) this.doc.s3d = s;
    this.sel = this.sel.filter(id => !!objOf(sceneOf(s), id));
    const o = this.one;
    if (this.mode === 'edit' && (!o || !o.mesh)) { this.mode = 'object'; this.emit('mode', undefined); }
    if (label) this.deps.engine.markChanged();
    this.emit('change', label);
  }

  edit(label: string, fn: (s: Studio3, sc: Scene3) => boolean | void): boolean {
    if (!this.hist) return false;
    if (this.hist.pending) this.hist.commit('Cambio');
    try { return this.hist.edit(label, s => fn(s, sceneOf(s))); }
    catch (e) { toast(e instanceof Error ? e.message : String(e), 'error'); return false; }
  }
  /** Cambio continuo (arrastrar): en vivo y `commit` lo registra como un paso. */
  live(fn: (s: Studio3, sc: Scene3) => void) { if (!this.hist) return; this.hist.begin(); fn(this.s, this.scene); this.emit('change', ''); }
  commit(label: string) { this.hist?.commit(label); }
  cancel() { this.hist?.cancel(); }
  undo() { this.hist?.undo(); }
  redo() { this.hist?.redo(); }

  // ---------------------------------------------------------------- selección

  select(ids: string[], add = false) {
    const ok = ids.filter(id => { const o = this.obj(id); return o && !effLocked(this.scene, o); });
    if (!add) this.sel = [];
    for (const id of ok) { const i = this.sel.indexOf(id); if (add && i >= 0 && ok.length === 1) this.sel.splice(i, 1); else { if (i >= 0) this.sel.splice(i, 1); this.sel.push(id); } }
    if (this.mode === 'edit') this.exitEdit();
    this.emit('select', undefined);
  }
  selectAll() {
    if (this.mode === 'edit') { this.editSelectAll(); return; }
    this.select(this.scene.objects.filter(o => o.visible && !o.folder && o.kind !== 'group').map(o => o.id));
  }
  /** Avisa de cambios de vista o de selección de geometría (visor y paneles se actualizan). */
  emitView() { this.emit('view', undefined); }
  keysChanged() { this.emit('select', undefined); }
  setTool(t: Tool3) { this.tool = t; this.emit('tool', undefined); }
  setAxis(a: 'x' | 'y' | 'z' | null) { this.axis = this.axis === a ? null : a; this.emit('tool', undefined); }
  setShading(m: Shading) { this.prefs.shading = m; this.deps.persist(); this.emit('view', undefined); }

  // ---------------------------------------------------------------- matrices (mundo)

  /** Transformación local de un objeto en el tiempo actual. */
  localMatrix(o: Obj3, t = this.time): Matrix4 {
    const v = (k: TfKey) => valueAt(o.tf[k], t);
    return new Matrix4().compose(new Vector3(v('px'), v('py'), v('pz')), new Quaternion().setFromEuler(new Euler(v('rx') * D2R, v('ry') * D2R, v('rz') * D2R)), new Vector3(v('sx'), v('sy'), v('sz')));
  }
  worldMatrix(o: Obj3, t = this.time): Matrix4 {
    const m = this.localMatrix(o, t);
    let p = o.parent ? this.obj(o.parent) : undefined;
    let guard = 0;
    while (p && guard++ < 100) { m.premultiply(this.localMatrix(p, t)); p = p.parent ? this.obj(p.parent) : undefined; }
    return m;
  }
  /** Caja del objeto (y sus hijos) en el mundo. */
  worldBox(o: Obj3): Box3 {
    const b = new Box3();
    for (const x of subtree(this.scene, o.id)) {
      const W = this.worldMatrix(x);
      if (x.mesh?.v.length) { const v = x.mesh.v; for (let i = 0; i < v.length; i += 3) b.expandByPoint(new Vector3(v[i], v[i + 1], v[i + 2]).applyMatrix4(W)); }
      else b.expandByPoint(new Vector3().setFromMatrixPosition(W));
    }
    return b;
  }
  /** Pone la matriz del mundo `W` a un objeto (calcula su transformación local). */
  setWorld(o: Obj3, W: Matrix4, key = false) {
    const parent = o.parent ? this.obj(o.parent) : undefined;
    const L = parent ? new Matrix4().copy(this.worldMatrix(parent)).invert().multiply(W) : W.clone();
    const p = new Vector3(), q = new Quaternion(), s = new Vector3();
    L.decompose(p, q, s);
    const e = new Euler().setFromQuaternion(q);
    const vals: Record<TfKey, number> = { px: p.x, py: p.y, pz: p.z, rx: e.x / D2R, ry: e.y / D2R, rz: e.z / D2R, sx: s.x, sy: s.y, sz: s.z };
    for (const k of TF_KEYS) this.setP(o.tf[k], round(vals[k]), key);
  }
  /** Cambia una propiedad en el tiempo actual (crea keyframe si está animada, con Auto Keyframe o `key`). */
  setP<T>(p: Prop<T>, v: T, key = false) { setValue(p, this.localTime(), v, key || this.prefs.autoKey); }
  localTime() { return Math.round(this.time * this.fps) / this.fps; }

  // ---------------------------------------------------------------- crear objetos

  uniqueName(sc: Scene3, base: string) {
    const names = new Set(sc.objects.map(o => o.name));
    if (!names.has(base)) return base;
    for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
  }
  /** Material por nombre de preset (lo crea si no existe en el proyecto). */
  matByName(s: Studio3, name: string): string {
    let m = s.materials.find(x => x.name === name);
    if (!m) { m = presetMaterial(name); s.materials.push(m); }
    return m.id;
  }
  private place(o: Obj3, label: string) {
    this.edit(label, (_s, sc) => { o.name = this.uniqueName(sc, o.name); sc.objects.push(o); });
    this.sel = [o.id];
    if (this.mode === 'edit') this.exitEdit();
    this.emit('select', undefined);
    return o;
  }
  /** Primitiva apoyada en el suelo en `at` (x, z) con sus medidas por defecto o las dadas. */
  addPrim(t: PrimType, at: [number, number, number] | null = null, p?: Record<string, number>) {
    const def = PRIMS.find(x => x.type === t)!;
    const pp = { ...def.p, ...(p ?? {}) };
    const y = (at?.[1] ?? 0) + (t === 'torus' ? pp.r : primHeight(t, pp) / 2);
    const mat = this.s.materials.find(m => m.name === 'Material')?.id ?? this.s.materials[0].id;
    return this.place(primObject(t, mat, [at?.[0] ?? 0, y, at?.[2] ?? 0], pp), `Añadir ${def.label.toLowerCase()}`);
  }
  addGen(t: GenType, at: [number, number, number] | null = null, p?: Record<string, number>) {
    let o: Obj3 | null = null;
    this.edit(`Añadir ${genDef(t).label.toLowerCase()}`, (s, sc) => {
      o = genObject(t, genDef(t).mats.map(n => this.matByName(s, n)), at ?? [0, 0, 0], p);
      o.name = this.uniqueName(sc, o.name);
      sc.objects.push(o);
    });
    if (o) { this.sel = [(o as Obj3).id]; this.emit('select', undefined); }
    return o as Obj3 | null;
  }
  addLight(t: LightType) { return this.place(lightObject(t), 'Añadir luz'); }
  addCamera() {
    const c = cameraObject();
    this.place(c, 'Añadir cámara');
    if (!this.scene.camera) this.edit('Cámara activa', (_s, sc) => { sc.camera = c.id; });
    return c;
  }
  setCamera(id: string) { this.edit('Cámara activa', (_s, sc) => { sc.camera = id; }); }

  // ---------------------------------------------------------------- organizar

  duplicate(offset = true) {
    const roots = this.roots();
    if (!roots.length) return;
    const out: string[] = [];
    this.edit('Duplicar', (_s, sc) => {
      for (const r of roots) {
        const map = new Map<string, string>();
        const all = subtree(sc, r.id);
        for (const o of all) map.set(o.id, sid('ob'));
        for (const o of all) {
          const c = clone(o);
          c.id = map.get(o.id)!;
          c.parent = o.id === r.id ? o.parent : map.get(o.parent!) ?? o.parent;
          if (o.id === r.id) { c.name = this.uniqueName(sc, o.name.replace(/ \d+$/, '')); if (offset) c.tf.px.v += 1; }
          remapRig(c, map);
          sc.objects.push(c);
          if (o.id === r.id) out.push(c.id);
        }
      }
    });
    this.sel = out;
    this.emit('select', undefined);
  }
  /** Los elegidos sin los que ya están dentro de otro elegido. */
  roots(): Obj3[] {
    const set = new Set(this.sel);
    return this.selected.filter(o => { let p = o.parent; while (p) { if (set.has(p)) return false; p = this.obj(p)?.parent ?? null; } return true; });
  }
  remove() {
    if (this.mode === 'edit') { this.deleteGeom(); return; }
    const roots = this.roots();
    if (!roots.length) return;
    const ids = new Set(roots.flatMap(r => subtree(this.scene, r.id).map(o => o.id)));
    this.edit(ids.size === 1 ? 'Eliminar' : `Eliminar ${ids.size} objetos`, (_s, sc) => {
      sc.objects = sc.objects.filter(o => !ids.has(o.id));
      // Mallas enlazadas a huesos borrados: vuelven a su forma de reposo.
      for (const o of sc.objects) { if (o.skin?.bones.some(b => ids.has(b))) delete o.skin; if (o.bone?.ik && (ids.has(o.bone.ik.target ?? '') || ids.has(o.bone.ik.pole ?? ''))) { if (ids.has(o.bone.ik.target ?? '')) o.bone.ik.target = null; if (ids.has(o.bone.ik.pole ?? '')) o.bone.ik.pole = null; } if (o.bone?.look && ids.has(o.bone.look.target ?? '')) o.bone.look.target = null; }
      if (sc.camera && ids.has(sc.camera)) sc.camera = sc.objects.find(o => o.kind === 'camera')?.id ?? null;
    });
    this.sel = [];
    this.emit('select', undefined);
  }
  /** Agrupa los elegidos en un grupo nuevo (en su centro) o en una carpeta. */
  group(folder = false) {
    const roots = this.roots();
    if (!roots.length) { if (folder) this.newFolder(); return; }
    const g = newObject('group', folder ? 'Carpeta' : 'Grupo');
    g.folder = folder;
    const box = new Box3(); for (const r of roots) box.union(this.worldBox(r));
    const c = box.isEmpty() ? new Vector3() : box.getCenter(new Vector3());
    if (!folder) { g.tf.px.v = round(c.x); g.tf.py.v = round(box.isEmpty() ? 0 : box.min.y); g.tf.pz.v = round(c.z); }
    this.edit(folder ? 'Nueva carpeta' : 'Agrupar', (_s, sc) => {
      g.name = this.uniqueName(sc, g.name);
      g.parent = roots[0].parent;
      sc.objects.push(g);
      for (const r of roots) { const W = this.worldMatrix(r); r.parent = g.id; if (!folder) this.setWorld(r, W); }
    });
    this.sel = [g.id];
    this.emit('select', undefined);
  }
  newFolder() { const g = newObject('group', 'Carpeta'); g.folder = true; this.place(g, 'Nueva carpeta'); }
  ungroup() {
    const gs = this.selected.filter(o => o.kind === 'group');
    if (!gs.length) { toast('Elige un grupo o una carpeta.'); return; }
    const kids: string[] = [];
    this.edit('Desagrupar', (_s, sc) => {
      for (const g of gs) {
        for (const c of sc.objects.filter(o => o.parent === g.id)) { const W = this.worldMatrix(c); c.parent = g.parent; this.setWorld(c, W); kids.push(c.id); }
        sc.objects = sc.objects.filter(o => o.id !== g.id);
      }
    });
    this.sel = kids;
    this.emit('select', undefined);
  }
  /** Mueve `id` dentro de `parent` (o a la raíz) conservando su posición en el mundo; `before` = orden en la lista. */
  reparent(id: string, parent: string | null, before?: string) {
    const o = this.obj(id);
    if (!o || id === parent) return;
    if (parent && subtree(this.scene, id).some(x => x.id === parent)) { toast('No se puede meter un objeto dentro de sí mismo.'); return; }
    this.edit('Organizar', (_s, sc) => {
      const W = this.worldMatrix(o);
      const folderish = parent ? sc.objects.find(x => x.id === parent)?.folder : false;
      o.parent = parent;
      if (!folderish) this.setWorld(o, W);
      if (before) { const i = sc.objects.indexOf(o); sc.objects.splice(i, 1); const j = sc.objects.findIndex(x => x.id === before); sc.objects.splice(j < 0 ? sc.objects.length : j, 0, o); }
    });
  }
  rename(id: string, name: string) { const n = name.trim().slice(0, 60); if (n) this.edit('Renombrar', (_s, sc) => { const o = objOf(sc, id); if (o) o.name = n; }); }
  toggleVis(id: string) { this.edit('Mostrar / ocultar', (_s, sc) => { const o = objOf(sc, id); if (o) o.visible = !o.visible; }); }
  toggleLock(id: string) { this.edit('Bloquear', (_s, sc) => { const o = objOf(sc, id); if (o) o.locked = !o.locked; }); if (this.obj(id)?.locked) { this.sel = this.sel.filter(x => x !== id); this.emit('select', undefined); } }

  /** Alinea los elegidos en un eje: mínimo, centro o máximo (respecto al activo), o los apoya en el suelo. */
  align(axis: 0 | 1 | 2, how: 'min' | 'center' | 'max' | 'floor') {
    const objs = this.roots();
    if (!objs.length) return;
    const ref = how === 'floor' ? null : this.worldBox(this.one!);
    this.edit(how === 'floor' ? 'Apoyar en el suelo' : 'Alinear', () => {
      for (const o of objs) {
        if (ref && o.id === this.one!.id) continue;
        const b = this.worldBox(o);
        if (b.isEmpty()) continue;
        const k = ['x', 'y', 'z'][axis] as 'x' | 'y' | 'z';
        const target = how === 'floor' ? 0 : how === 'min' ? ref!.min[k] : how === 'max' ? ref!.max[k] : (ref!.min[k] + ref!.max[k]) / 2;
        const cur = how === 'floor' || how === 'min' ? b.min[k] : how === 'max' ? b.max[k] : (b.min[k] + b.max[k]) / 2;
        const W = this.worldMatrix(o);
        W.premultiply(new Matrix4().makeTranslation(axis === 0 ? target - cur : 0, how === 'floor' || axis === 1 ? target - cur : 0, axis === 2 ? target - cur : 0));
        this.setWorld(o, W);
      }
    });
  }
  /** Distribuye los elegidos a la misma distancia en un eje. */
  distribute(axis: 0 | 1 | 2) {
    const objs = this.roots();
    if (objs.length < 3) { toast('Elige tres objetos o más.'); return; }
    const k = ['x', 'y', 'z'][axis] as 'x' | 'y' | 'z';
    const cs = objs.map(o => ({ o, c: this.worldBox(o).getCenter(new Vector3())[k] })).sort((a, b) => a.c - b.c);
    const a = cs[0].c, b = cs[cs.length - 1].c;
    this.edit('Distribuir', () => { cs.forEach(({ o, c }, i) => { const t = a + ((b - a) * i) / (cs.length - 1); const W = this.worldMatrix(o); W.premultiply(new Matrix4().makeTranslation(axis === 0 ? t - c : 0, axis === 1 ? t - c : 0, axis === 2 ? t - c : 0)); this.setWorld(o, W); }); });
  }

  /** Valor numérico exacto de una propiedad de transformación. */
  setTf(id: string, k: TfKey, v: number, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => { const o = objOf(sc, id); if (o) this.setP(o.tf[k], v); };
    if (live) this.live(fn); else this.edit('Transformar', fn);
  }
  /** Copia y pega objetos (Ctrl+C / Ctrl+V). */
  copyObjects() { const r = this.roots(); if (!r.length) return; this.objClip = { objs: clone(r.flatMap(x => subtree(this.scene, x.id))), mats: clone(this.s.materials) }; toast(`${r.length} ${r.length === 1 ? 'objeto copiado' : 'objetos copiados'}`); }
  pasteObjects() {
    const c = this.objClip;
    if (!c) return;
    const map = new Map(c.objs.map(o => [o.id, sid('ob')]));
    const out: string[] = [];
    this.edit('Pegar', (s, sc) => {
      for (const o of clone(c.objs)) {
        const root = !o.parent || !map.has(o.parent);
        o.id = map.get(o.id)!; o.parent = root ? null : map.get(o.parent!)!;
        if (root) { o.name = this.uniqueName(sc, o.name); out.push(o.id); }
        remapRig(o, map);
        // Materiales de otro proyecto o escena: se traen.
        for (const m of o.mats ?? []) if (!s.materials.some(x => x.id === m)) { const src = c.mats.find(x => x.id === m); if (src) s.materials.push(clone(src)); }
        sc.objects.push(o);
      }
    });
    this.sel = out; this.emit('select', undefined);
  }

  // ---------------------------------------------------------------- primitivas y generadores

  setPrimParam(id: string, key: string, v: number, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => { const o = objOf(sc, id); if (!o) return; const g = o.prim ?? o.gen; if (!g) return; g.p[key] = v; rebuild(o); };
    if (live) this.live(fn); else this.edit('Cambiar medidas', fn);
  }
  /** Convierte una primitiva o un generador en geometría editable (vértices, aristas y caras). */
  makeEditable(id: string) { this.edit('Convertir en editable', (_s, sc) => { const o = objOf(sc, id); if (o) { delete o.prim; delete o.gen; } }); }

  // ---------------------------------------------------------------- modo edición

  clearEdit() { this.ev.clear(); this.ee.clear(); this.ef.clear(); }
  enterEdit() {
    const o = this.one;
    if (!o || !o.mesh) { toast('Elige un objeto con geometría (no una luz ni una cámara).'); return; }
    if (effLocked(this.scene, o)) return;
    if (o.prim || o.gen) { this.makeEditable(o.id); toast('Ahora es geometría editable: elige vértices, aristas o caras.'); }
    this.sel = [o.id];
    this.mode = 'edit';
    this.clearEdit();
    this.emit('mode', undefined);
    this.emit('select', undefined);
  }
  exitEdit() { if (this.mode !== 'edit') return; this.mode = 'object'; this.clearEdit(); this.emit('mode', undefined); this.emit('select', undefined); }
  toggleEdit() { if (this.mode === 'edit') this.exitEdit(); else this.enterEdit(); }
  setSelMode(m: SelMode) {
    const o = this.one;
    if (o?.mesh) {
      // Convertir la selección al cambiar de modo (vértices ↔ aristas ↔ caras).
      const verts = this.editVerts(o.mesh);
      this.clearEdit();
      if (m === 'vert') for (const v of verts) this.ev.add(v);
      else if (m === 'edge') for (const [a, b] of M.edgeList(o.mesh)) { if (verts.has(a) && verts.has(b)) this.ee.add(M.ekey(a, b)); }
      else o.mesh.f.forEach((f, i) => { if (f.every(x => verts.has(x))) this.ef.add(i); });
    }
    this.selMode = m;
    this.emit('select', undefined);
  }
  /** Vértices afectados por la selección actual (sea del modo que sea). */
  editVerts(m: M.Mesh): Set<number> {
    const s = new Set<number>(this.ev);
    for (const k of this.ee) for (const x of k.split('_')) s.add(Number(x));
    for (const fi of this.ef) for (const x of m.f[fi] ?? []) s.add(x);
    return s;
  }
  editSelectAll() {
    const o = this.one; if (!o?.mesh) return;
    const any = this.ev.size + this.ee.size + this.ef.size > 0;
    this.clearEdit();
    if (!any) {
      if (this.selMode === 'vert') for (let i = 0; i < M.vcount(o.mesh); i++) this.ev.add(i);
      else if (this.selMode === 'edge') for (const [a, b] of M.edgeList(o.mesh)) this.ee.add(M.ekey(a, b));
      else o.mesh.f.forEach((_, i) => this.ef.add(i));
    }
    this.emit('select', undefined);
  }
  get editCount() { return this.ev.size + this.ee.size + this.ef.size; }
  /** Caras afectadas (en modo vértices/aristas: las que tienen todos sus vértices elegidos). */
  private editFaces(m: M.Mesh): number[] {
    if (this.selMode === 'face') return [...this.ef];
    const vs = this.editVerts(m);
    return m.f.map((f, i) => (f.every(x => vs.has(x)) ? i : -1)).filter(i => i >= 0);
  }
  /** Operación de modelado sobre la malla del objeto activo. */
  private meshOp(label: string, fn: (m: M.Mesh) => { mesh: M.Mesh; faces?: number[] } | M.Mesh | null) {
    const o = this.one;
    if (!o?.mesh) return;
    let res: { mesh: M.Mesh; faces?: number[] } | null = null;
    const ok = this.edit(label, (_s, sc) => {
      const x = objOf(sc, o.id)!;
      const r = fn(x.mesh!);
      if (!r) return false;
      res = 'mesh' in r ? r : { mesh: r };
      x.mesh = res.mesh;
      delete x.prim; delete x.gen;
      return true;
    });
    if (!ok) return;
    this.clearEdit();
    const r = res as { mesh: M.Mesh; faces?: number[] } | null;
    if (r?.faces) { this.selMode = 'face'; for (const f of r.faces) this.ef.add(f); }
    this.emit('select', undefined);
  }
  extrude(dist = 0.5, region = true) {
    const o = this.one; if (!o?.mesh) return;
    const faces = this.editFaces(o.mesh);
    if (!faces.length) { toast('Elige una o más caras para extruir.'); return; }
    this.meshOp(region ? 'Extruir región' : 'Extruir caras', m => M.extrude(m, faces, dist, region));
  }
  inset(t = 0.25) { const o = this.one; if (!o?.mesh) return; const f = this.editFaces(o.mesh); if (!f.length) { toast('Elige caras.'); return; } this.meshOp('Inset', m => M.inset(m, f, t)); }
  hole(t = 0.3) { const o = this.one; if (!o?.mesh) return; const f = this.editFaces(o.mesh); if (!f.length) { toast('Elige las caras donde abrir el agujero.'); return; } this.meshOp('Agujero', m => M.hole(m, f, t)); }
  bridge() {
    const o = this.one; if (!o?.mesh) return;
    const f = this.editFaces(o.mesh);
    if (f.length !== 2) { toast('Elige exactamente dos caras (con el mismo número de vértices) para unirlas con un túnel.'); return; }
    this.meshOp('Puente (agujero pasante)', m => { const r = M.bridge(m, f[0], f[1]); if (!r) toast('Las dos caras deben tener el mismo número de vértices.', 'error'); return r; });
  }
  bevel(w = 0.1) {
    const o = this.one; if (!o?.mesh) return;
    let edges: [number, number][] = [...this.ee].map(k => k.split('_').map(Number) as [number, number]);
    if (!edges.length) { const vs = this.editVerts(o.mesh); edges = M.edgeList(o.mesh).filter(([a, b]) => vs.has(a) && vs.has(b)); }
    if (!edges.length) { toast('Elige aristas (o caras) para biselar.'); return; }
    this.meshOp('Biselar', m => M.bevel(m, edges, w));
  }
  subdivide(levels = 1, smooth = true) {
    const o = this.one; if (!o?.mesh) return;
    if (o.mesh.f.length * 4 ** levels > 200000) { toast('Demasiadas caras: baja los niveles.', 'error'); return; }
    this.meshOp(smooth ? 'Suavizar (subdivisión)' : 'Subdividir', m => M.subdivide(m, levels, smooth));
    this.edit('Sombreado suave', (_s, sc) => { const x = objOf(sc, o.id); if (x && smooth) x.smooth = true; });
  }
  mergeSel(mode: 'center' | 'distance' = 'center') {
    const o = this.one; if (!o?.mesh) return;
    const vs = [...this.editVerts(o.mesh)];
    if (vs.length < 2) { toast('Elige dos vértices o más.'); return; }
    this.meshOp('Fusionar vértices', m => M.mergeVerts(m, vs, mode, 0.01));
  }
  deleteGeom() {
    const o = this.one; if (!o?.mesh || !this.editCount) return;
    if (this.selMode === 'face') { const f = [...this.ef]; this.meshOp('Borrar caras', m => M.deleteFaces(m, f)); }
    else if (this.selMode === 'edge') { const e = [...this.ee].map(k => k.split('_').map(Number) as [number, number]); this.meshOp('Borrar aristas', m => M.deleteEdges(m, e)); }
    else { const v = [...this.ev]; this.meshOp('Borrar vértices', m => M.deleteVerts(m, v)); }
  }
  flipNormals() { const o = this.one; if (!o?.mesh) return; const f = this.editCount ? this.editFaces(o.mesh) : undefined; this.meshOp('Invertir normales', m => M.flip(m, f)); }
  pushVerts(d: number) { const o = this.one; if (!o?.mesh) return; const v = [...this.editVerts(o.mesh)]; if (!v.length) return; this.meshOp('Desplazar vértices', m => M.pushVerts(m, v, d)); }
  /** Mueve los vértices elegidos con una matriz local (gizmo del modo edición): en vivo. */
  moveVerts(orig: number[], ids: number[], T: Matrix4) {
    const o = this.one; if (!o?.mesh) return;
    this.live((_s, sc) => {
      const x = objOf(sc, o.id)!;
      const v = new Vector3();
      for (let k = 0; k < ids.length; k++) { v.set(orig[k * 3], orig[k * 3 + 1], orig[k * 3 + 2]).applyMatrix4(T); M.vset(x.mesh!, ids[k], [round(v.x), round(v.y), round(v.z)]); }
      delete x.prim; delete x.gen;
    });
  }

  // ---------------------------------------------------------------- materiales

  newMat(base?: Mat3) {
    const m = base ? { ...clone(base), id: sid('mt'), name: `${base.name} copia`, fav: false } : newMaterial(`Material ${this.s.materials.length + 1}`);
    this.edit('Nuevo material', s => { s.materials.push(m); });
    return m;
  }
  addPresetMat(name: string) { const m = presetMaterial(name); this.edit(`Material ${name}`, s => { s.materials.push(m); }); return m; }
  /** Asigna un material: a las caras elegidas (modo edición), a una ranura o a todo el objeto. */
  assignMat(matId: string, slot: number | 'all' = 'all') {
    const objs = this.mode === 'edit' ? [this.one!].filter(Boolean) : this.selected.filter(o => o.mesh);
    if (!objs.length) { toast('Elige un objeto.'); return; }
    this.edit('Asignar material', (_s, sc) => {
      for (const o0 of objs) {
        const o = objOf(sc, o0.id)!;
        if (!o.mesh || !o.mats) continue;
        if (this.mode === 'edit' && this.editCount) {
          let k = o.mats.indexOf(matId);
          if (k < 0) { o.mats.push(matId); k = o.mats.length - 1; }
          for (const f of this.editFaces(o.mesh)) o.mesh.m[f] = k;
        } else if (slot === 'all') o.mats = o.mats.map(() => matId);
        else o.mats[slot] = matId;
      }
    });
  }
  setMat(id: string, fn: (m: Mat3) => void, label = 'Material', live = false) {
    const f = (s: Studio3) => { const m = s.materials.find(x => x.id === id); if (m) fn(m); };
    if (live) this.live(f); else this.edit(label, f);
  }
  /** Propiedad animable de un material en el tiempo actual. */
  setMatProp(id: string, key: 'color' | 'rough' | 'metal' | 'opacity' | 'emissive' | 'emissiveI', v: number | string, live = false) {
    this.setMat(id, m => { setValue(m[key] as Prop<number | string>, this.localTime(), v, this.prefs.autoKey); }, 'Material', live);
  }
  removeMat(id: string) {
    const used = this.s.scenes.some(sc => sc.objects.some(o => o.mats?.includes(id)));
    if (used) { toast('El material está en uso: asigna otro a esos objetos antes de borrarlo.'); return; }
    if (this.s.materials.length < 2) return;
    this.edit('Borrar material', s => { s.materials = s.materials.filter(m => m.id !== id); });
  }
  toggleFav(id: string) {
    const m = this.mat(id); if (!m) return;
    const favs = this.prefs.favMats;
    const i = favs.findIndex(f => f.name === m.name);
    if (i >= 0) favs.splice(i, 1); else favs.push({ ...clone(m), tex: null });
    this.deps.persist();
    this.setMat(id, x => { x.fav = i < 0; }, i < 0 ? 'Material favorito' : 'Quitar de favoritos');
    toast(i < 0 ? `«${m.name}» guardado en favoritos (disponible en todos tus proyectos)` : 'Quitado de favoritos');
  }
  addFavMat(i: number) { const f = this.prefs.favMats[i]; if (!f) return null; const m = { ...clone(f), id: sid('mt'), fav: true }; this.edit(`Material ${m.name}`, s => { s.materials.push(m); }); return m; }

  /** Añade una textura (imagen como data URL) y la pone en el material. */
  /** Pone (o quita, con `src` null) un mapa PBR de un material: relieve, rugosidad, metal, oclusión o emisión. */
  setMatMap(matId: string, role: 'normal' | 'rough' | 'metal' | 'ao' | 'emissive', src: string | null, name = 'Mapa') {
    const id = sid('tx');
    this.edit(src ? 'Mapa del material' : 'Quitar mapa', s => {
      const m = s.materials.find(x => x.id === matId); if (!m) return;
      if (!src) { if (m.maps) { delete m.maps[role]; if (!Object.keys(m.maps).some(k => ['normal', 'rough', 'metal', 'ao', 'emissive'].includes(k))) delete m.maps; } return; }
      s.textures.push({ id, name, src });
      const mp = (m.maps ??= {});
      mp[role] = id;
      // Con mapa, el valor del material multiplica al del mapa: se deja en 1.
      if (role === 'rough') m.rough.v = 1;
      if (role === 'metal') m.metal.v = 1;
      if (role === 'normal') mp.normalScale ??= 1;
      if (role === 'ao') mp.aoI ??= 1;
      if (role === 'emissive') { m.emissive.v = '#ffffff'; if (!(m.emissiveI.v > 0)) m.emissiveI.v = 1; }
    });
  }
  setTexture(matId: string, src: string, name: string, project: { id: string; rev: number } | null = null) {
    const id = sid('tx');
    this.edit('Textura', s => {
      s.textures.push({ id, name, src, project });
      const m = s.materials.find(x => x.id === matId);
      if (m) { m.tex = id; m.proc = null; if (m.color.v === '#c9c4d6' || !m.color.k) m.color.v = '#ffffff'; }
    });
    return id;
  }
  /** Nueva versión de una textura (tras pintar o actualizar desde el dibujo): deshacer vuelve a la anterior. */
  replaceTexture(matId: string, src: string, label: string) {
    const m = this.mat(matId); if (!m) return null;
    const old = this.s.textures.find(t => t.id === m.tex);
    const id = sid('tx');
    this.edit(label, s => { s.textures.push({ id, name: old?.name ?? 'Textura', src, project: old?.project ?? null }); const x = s.materials.find(y => y.id === matId); if (x) x.tex = id; });
    return id;
  }

  // ---------------------------------------------------------------- escenas y plantillas

  openScene(id: string) { if (!this.s.scenes.some(x => x.id === id)) return; this.pause(); this.s.open = id; this.sel = []; this.exitEdit(); this.emit('change', ''); this.emit('select', undefined); }
  addScene(copy = false) {
    const id = sid('sc');
    this.edit(copy ? 'Duplicar escena' : 'Nueva escena', s => {
      const sc = copy ? { ...clone(this.scene), id, name: `${this.scene.name} copia` } : { ...newScene(`Escena ${s.scenes.length + 1}`, s.materials), id };
      s.scenes.push(sc); s.open = id;
    });
    this.sel = []; this.emit('select', undefined);
  }
  removeScene(id: string) {
    if (this.s.scenes.length < 2) { toast('El proyecto necesita al menos una escena.'); return; }
    this.edit('Eliminar escena', s => { s.scenes = s.scenes.filter(x => x.id !== id); if (s.open === id) s.open = s.scenes[0].id; });
  }
  renameScene(id: string, name: string) { const n = name.trim().slice(0, 60); if (n) this.edit('Renombrar escena', s => { const sc = s.scenes.find(x => x.id === id); if (sc) sc.name = n; }); }
  saveTemplate(name: string) {
    const sc = clone(this.scene);
    const used = new Set(sc.objects.flatMap(o => o.mats ?? []));
    const mats = clone(this.s.materials.filter(m => used.has(m.id)));
    const tex = new Set(mats.map(m => m.tex).filter(Boolean));
    this.prefs.templates.push({ id: sid('tp'), name: name.slice(0, 60), scene: sc, materials: mats, textures: this.s.textures.filter(t => tex.has(t.id)) });
    this.deps.persist();
    toast(`Plantilla «${name}» guardada: la tienes en todos tus proyectos 3D`, 'ok');
  }
  useTemplate(id: string) {
    const tp = this.prefs.templates.find(t => t.id === id);
    if (!tp) return;
    const sid2 = sid('sc');
    this.edit(`Plantilla ${tp.name}`, s => {
      for (const m of tp.materials) if (!s.materials.some(x => x.id === m.id)) s.materials.push(clone(m));
      for (const t of tp.textures) if (!s.textures.some(x => x.id === t.id)) s.textures.push(t);
      s.scenes.push({ ...clone(tp.scene), id: sid2, name: tp.name });
      s.open = sid2;
    });
    this.sel = []; this.emit('select', undefined);
  }

  // ---------------------------------------------------------------- modo En vivo: física, personajes, reglas, efectos

  /** Física de los objetos elegidos (crea la configuración si no tenían). */
  setPhys(ids: string[], patch: Partial<Phys3>, label = 'Física') {
    this.edit(label, (_s, sc) => { for (const id of ids) { const o = objOf(sc, id); if (o && o.kind === 'mesh') o.phys = { ...(o.phys ?? (o.card ? cardPhys() : defaultPhys())), ...patch }; } });
  }
  /** Convierte los elegidos en personajes (o lo quita con `on` = false). */
  setCharacter(ids: string[], on: boolean) {
    this.edit(on ? 'Personaje' : 'Quitar personaje', (_s, sc) => {
      for (const id of ids) { const o = objOf(sc, id); if (!o || o.kind !== 'mesh') continue; if (on) { o.ctrl ??= defaultCtrl(); o.phys ??= defaultPhys('dynamic'); if (o.phys.body === 'none') o.phys.body = 'dynamic'; } else delete o.ctrl; }
    });
  }
  setCtrl(ids: string[], patch: Partial<Ctrl3>, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => { for (const id of ids) { const o = objOf(sc, id); if (o?.ctrl) o.ctrl = { ...o.ctrl, ...patch, lock: { ...o.ctrl.lock, ...(patch.lock ?? {}) } }; } };
    if (live) this.live(fn); else this.edit('Personaje', fn);
  }
  /** Estilo propio (shaders) de los objetos elegidos; `null` lo quita. */
  setStyle(ids: string[], patch: Partial<ObjStyle> | null, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => { for (const id of ids) { const o = objOf(sc, id); if (!o || o.kind !== 'mesh') continue; if (patch === null) delete o.style; else o.style = { ...defaultObjStyle(), ...(o.style ?? {}), ...patch }; } };
    if (live) this.live(fn); else this.edit('Estilo del objeto', fn);
  }
  /** Pose nueva para un dibujo (otro dibujo o imagen que se cambia en vivo con una tecla). */
  addPose(id: string, src: string, name: string, project: { id: string; rev: number } | null = null) {
    const tex = sid('tx');
    this.edit(`Pose: ${name}`, (st, sc) => {
      const o = objOf(sc, id); if (!o?.card) return;
      st.textures.push({ id: tex, name, src, ...(project ? { project } : {}) });
      const poses = (o.card.poses ??= []);
      poses.push({ id: sid('ps'), name, tex, key: String(Math.min(9, poses.length + 1)) });
    });
  }
  /** Cambia algo del dibujo (poses, teclas, transición). */
  setCard(id: string, fn: (c: NonNullable<Obj3['card']>) => void, label = 'Poses', live = false) {
    const f = (_s: Studio3, sc: Scene3) => { const o = objOf(sc, id); if (o?.card) fn(o.card); };
    if (live) this.live(f); else this.edit(label, f);
  }
  /** Grosor (volumen) de los dibujos elegidos. */
  setCardDepth(ids: string[], depth: number, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => { for (const id of ids) { const o = objOf(sc, id); if (o?.card) o.card = { ...o.card, depth: Math.max(0, Math.min(2, depth)) }; } };
    if (live) this.live(fn); else this.edit('Grosor del dibujo', fn);
  }
  get fx(): Fx3 { return { ...defaultFx(), ...(this.scene.fx ?? {}) }; }
  /** Efectos de la escena (`live` = mientras se arrastra; se registra al soltar). */
  setFx(patch: Partial<Fx3>, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => { sc.fx = { ...defaultFx(), ...(sc.fx ?? {}), ...patch }; };
    if (live) this.live(fn); else this.edit('Efectos', fn);
  }
  addRule(r: Rule3) { this.edit('Nueva regla', (_s, sc) => { (sc.rules ??= []).push(r); }); }
  updateRule(id: string, fn: (r: Rule3) => void, label = 'Regla') { this.edit(label, (_s, sc) => { const r = sc.rules?.find(x => x.id === id); if (r) fn(r); }); }
  removeRule(id: string) { this.edit('Borrar regla', (_s, sc) => { sc.rules = (sc.rules ?? []).filter(r => r.id !== id); }); }
  setScript(code: string) { if ((this.scene.script ?? '') !== code) this.edit('Programa', (_s, sc) => { sc.script = code; }); }
  /**
   * Dibujo en 3D: un cartel vertical con el dibujo de textura (lo transparente se
   * recorta), que recibe las luces, las sombras y los efectos de la escena y proyecta
   * la sombra de su silueta.
   */
  addCard(src: string, name: string, aspect: number, project: { id: string; rev: number } | null = null, height = 2) {
    const w = round(height * aspect), hh = height;
    const tex = sid('tx');
    const mat = newMaterial(name, { color: '#ffffff', rough: 0.85 });
    mat.tex = tex; mat.cut = true;
    const o = newObject('mesh', name, [0, 0, 0]);
    o.mesh = { v: [-w / 2, 0, 0, w / 2, 0, 0, w / 2, hh, 0, -w / 2, hh, 0], f: [[0, 1, 2, 3]], m: [0], uv: [[0, 0, 1, 0, 1, 1, 0, 1]] };
    o.mats = [mat.id];
    o.card = { billboard: false };
    o.phys = cardPhys();
    this.edit(`Dibujo en 3D: ${name}`, (st, sc) => { st.textures.push({ id: tex, name, src, project }); st.materials.push(mat); o.name = this.uniqueName(sc, o.name); sc.objects.push(o); });
    this.sel = [o.id];
    this.emit('select', undefined);
    return o;
  }

  /**
   * Personaje PNGTuber por capas: la capa de abajo es el cuerpo (con físicas de
   * cartel y PNGTuber) y las demás son partes hijas, un poco delante, que se
   * balancean al moverlo (pelo, orejas, accesorios…).
   */
  addLayeredCharacter(name: string, layers: { src: string; name: string; pivot: [number, number] }[], aspect: number, project: { id: string; rev: number } | null = null, height = 2) {
    if (!layers.length) return null;
    const w = round(height * aspect), hh = height;
    const quad = () => ({ v: [-w / 2, 0, 0, w / 2, 0, 0, w / 2, hh, 0, -w / 2, hh, 0], f: [[0, 1, 2, 3]], m: [0], uv: [[0, 0, 1, 0, 1, 1, 0, 1]] });
    const made: { o: Obj3; mat: Mat3; tex: { id: string; name: string; src: string; project: { id: string; rev: number } | null } }[] = [];
    layers.forEach((l, i) => {
      const tex = sid('tx');
      const mat = newMaterial(l.name, { color: '#ffffff', rough: 0.85 });
      mat.tex = tex; mat.cut = true;
      const o = newObject('mesh', i === 0 ? name : l.name, [0, 0, i === 0 ? 0 : round(0.03 * i)]);
      o.mesh = quad(); o.mats = [mat.id];
      o.card = { billboard: false };
      if (i === 0) { o.phys = cardPhys(); o.card.tuber = defaultTuber(); }
      else o.part = { sway: 0.6, pivot: l.pivot };
      made.push({ o, mat, tex: { id: tex, name: l.name, src: l.src, project } });
    });
    const body = made[0].o;
    for (const m of made.slice(1)) m.o.parent = body.id;
    this.edit(`Personaje PNGTuber: ${name}`, (st, sc) => {
      for (const m of made) { st.textures.push(m.tex); st.materials.push(m.mat); m.o.name = this.uniqueName(sc, m.o.name); sc.objects.push(m.o); }
    });
    this.sel = [body.id];
    this.emit('select', undefined);
    return body;
  }
  /** Emisor de líquido nuevo (una esfera pequeña que no se ve en vivo). */
  addFluid(liquid: LiquidType, at: [number, number, number] = [0, 1.5, 0]) {
    const mat = newMaterial(LIQUIDS[liquid].label, { color: LIQUIDS[liquid].color, rough: 0.2 });
    const o = primObject('sphere', mat.id, at, { r: 0.12, seg: 16, rings: 8 });
    o.name = `Líquido: ${LIQUIDS[liquid].label}`;
    o.fluid = defaultFluid(liquid);
    o.castShadow = false;
    this.edit(`Añadir ${LIQUIDS[liquid].label.toLowerCase()}`, (st, sc) => { st.materials.push(mat); o.name = this.uniqueName(sc, o.name); sc.objects.push(o); });
    this.sel = [o.id];
    this.emit('select', undefined);
    return o;
  }
  /** Cambia el líquido de los objetos elegidos (null = quitarlo). */
  setFluid(ids: string[], patch: Partial<Fluid3> | null, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => {
      for (const id of ids) {
        const o = objOf(sc, id); if (!o) continue;
        if (patch === null) { delete o.fluid; continue; }
        const prev = o.fluid;
        // Otro líquido: sus valores (color, espesor, manchas, estilo), conservando caudal y dirección.
        if (prev && patch.liquid && patch.liquid !== prev.liquid) { const d = defaultFluid(patch.liquid); o.fluid = { ...d, rate: prev.rate, burst: prev.burst, speed: prev.speed, spread: prev.spread, dir: prev.dir, showSource: prev.showSource, ...patch }; }
        else o.fluid = { ...defaultFluid(patch.liquid ?? prev?.liquid ?? 'blood'), ...(prev ?? {}), ...patch };
      }
    };
    if (live) this.live(fn); else this.edit('Líquido', fn);
  }
  /** Emisor de partículas nuevo (una esfera pequeña que no se ve en vivo). */
  addParticles(type: PartType, at: [number, number, number] = [0, 1.5, 0]) {
    const P = PART_TYPES[type], d = defaultParticles(type);
    const mat = newMaterial(P.label, { color: d.color === '#ffffff' ? '#c8c0d8' : d.color, rough: 0.4 });
    const o = primObject('sphere', mat.id, at, { r: 0.1, seg: 16, rings: 8 });
    o.name = `Partículas: ${P.label}`;
    o.particles = d;
    o.castShadow = false;
    this.edit(`Añadir ${P.label.toLowerCase()}`, (st, sc) => { st.materials.push(mat); o.name = this.uniqueName(sc, o.name); sc.objects.push(o); });
    this.sel = [o.id];
    this.emit('select', undefined);
    return o;
  }
  /** Cambia las partículas de los objetos elegidos (null = quitarlas). Otro tipo trae sus valores. */
  setParticles(ids: string[], patch: Partial<Particles3> | null, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => {
      for (const id of ids) {
        const o = objOf(sc, id); if (!o) continue;
        if (patch === null) { delete o.particles; continue; }
        const prev = o.particles;
        if (prev && patch.type && patch.type !== prev.type) o.particles = { ...defaultParticles(patch.type), dir: prev.dir, showSource: prev.showSource, shape: prev.shape, shapeObj: prev.shapeObj, shapeTex: prev.shapeTex, ...patch };
        else o.particles = { ...defaultParticles(patch.type ?? prev?.type ?? 'sparks'), ...(prev ?? {}), ...patch };
      }
    };
    if (live) this.live(fn); else this.edit('Partículas', fn);
  }
  // ---------------------------------------------------------------- armas

  /** Arma original por piezas (cada pieza móvil, un objeto con su recorrido). */
  addWeapon(which: Exclude<WeaponKind, 'custom'> | RealModel, at: [number, number, number] = [0, 1.2, 0]) {
    const model: RealModel = which in REAL_MODELS ? which as RealModel : DEFAULT_MODEL[which as Exclude<WeaponKind, 'custom'>];
    const M = REAL_MODELS[model], kind = M.kind;
    const g = generateModel(model);
    const root = newObject('group', g.name, at);
    const w: Weapon3 = { ...defaultWeapon(kind), model, action: M.action, caliber: M.caliber, ammo: M.ammo, rpm: M.rpm, recoil: M.recoil, muzzle: g.muzzle, eject: g.eject, ejectDir: g.ejectDir, parts: [] };
    const objs: Obj3[] = [], byName = new Map<string, Obj3>();
    const newMats: Mat3[] = [];
    this.edit(`Añadir ${M.label}`, (st, sc) => {
      // Materiales del arma (se reutilizan si el proyecto ya los tiene).
      const mat = (k: WMat) => {
        const d = WMATS[k];
        let m = st.materials.find(x => x.name === d.name) ?? newMats.find(x => x.name === d.name);
        if (!m) { m = newMaterial(d.name, { color: d.color, rough: d.rough, metal: d.metal }); newMats.push(m); st.materials.push(m); }
        return m.id;
      };
      root.name = this.uniqueName(sc, root.name);
      for (const p of g.parts) {
        const o = newObject('mesh', p.name, p.pos);
        if (p.rot) { o.tf.rx.v = p.rot[0]; o.tf.ry.v = p.rot[1]; o.tf.rz.v = p.rot[2]; }
        o.mesh = p.mesh; o.mats = p.mats.map(mat); o.smooth = false;
        o.parent = p.parent ? byName.get(p.parent)?.id ?? root.id : root.id;
        byName.set(p.name, o); objs.push(o);
        if (p.role) w.parts.push({ role: p.role, id: o.id, move: p.move ?? [0, 0, 0], rot: p.rotMove ?? [0, 0, 0], rest: [p.pos[0], p.pos[1], p.pos[2], p.rot?.[0] ?? 0, p.rot?.[1] ?? 0, p.rot?.[2] ?? 0] });
      }
      root.weapon = w;
      sc.objects.push(root, ...objs);
    });
    this.sel = [root.id];
    this.emit('select', undefined);
    return root;
  }
  /** Cambia los ajustes de las armas elegidas (null = deja de ser arma). */
  setWeapon(ids: string[], patch: Partial<Weapon3> | null, live = false) {
    const fn = (_s: Studio3, sc: Scene3) => {
      for (const id of ids) { const o = objOf(sc, id); if (!o) continue; if (patch === null) delete o.weapon; else o.weapon = { ...(o.weapon ?? defaultWeapon('custom')), ...patch }; }
    };
    if (live) this.live(fn); else this.edit('Arma', fn);
  }
  /** Caja de las mallas de un objeto y sus hijos, en el espacio de ese objeto. */
  private localBox(sc: Scene3, rootId: string) {
    const root = objOf(sc, rootId)!, inv = this.worldMatrix(root).invert(), b = new Box3(), v = new Vector3();
    for (const o of [root, ...subtree(sc, rootId)]) {
      if (!o.mesh) continue;
      const W = this.worldMatrix(o).premultiply(inv);
      for (let i = 0; i < o.mesh.v.length; i += 3) b.expandByPoint(v.set(o.mesh.v[i], o.mesh.v[i + 1], o.mesh.v[i + 2]).applyMatrix4(W));
    }
    return b;
  }
  /** Base del arma según hacia dónde apunta el cañón: derecha·arriba·adelante → vector del arma. */
  private wBasis(fwd: [number, number, number]) {
    const f = new Vector3(...fwd).normalize(), up = new Vector3(0, 1, 0), x = new Vector3().crossVectors(up, f).normalize();
    return (v: [number, number, number]): [number, number, number] => { const r = x.clone().multiplyScalar(v[0]).addScaledVector(up, v[1]).addScaledVector(f, v[2]); return [round(r.x), round(r.y), round(r.z)]; };
  }
  /**
   * Convierte cualquier modelo (un grupo importado, por ejemplo de Blender) en arma:
   * adivina las piezas por su nombre (corredera, cargador, gatillo…), calcula sus
   * recorridos, la boca del cañón y la ventana de expulsión según su tamaño.
   */
  convertToWeapon(id: string, fwd?: [number, number, number]) {
    const sc = this.scene, root = objOf(sc, id);
    if (!root) return 0;
    const b = this.localBox(sc, id);
    if (b.isEmpty()) return 0;
    const size = b.getSize(new Vector3()), c = b.getCenter(new Vector3());
    // El cañón, a lo largo del lado horizontal más largo (se puede cambiar después).
    const F: [number, number, number] = fwd ?? (size.x > size.z ? [1, 0, 0] : [0, 0, 1]);
    const map = this.wBasis(F), len = Math.max(size.x, size.z);
    const f = new Vector3(...F), front = c.clone().addScaledVector(f, (Math.abs(F[0]) ? size.x : size.z) / 2);
    const top = b.max.y, w: Weapon3 = { ...(root.weapon ?? defaultWeapon('custom')), fwd: F, parts: [] };
    w.muzzle = [round(front.x), round(c.y + size.y * 0.25), round(front.z)];
    const ej = new Vector3(...map([-(Math.abs(F[0]) ? size.z : size.x) / 2, 0, -len * 0.08])).add(c);
    w.eject = [round(ej.x), round(top - size.y * 0.15), round(ej.z)];
    w.ejectDir = map([-1, 0.6, -0.2]);
    for (const o of subtree(sc, id)) {
      const role = o.mesh || subtree(sc, o.id).length ? guessRole(o.name) : null;
      if (!role || w.parts.some(p => p.role === role)) continue;
      w.parts.push(this.partFor(o, role, len, map));
    }
    this.edit('Convertir en arma', (_s, sc2) => { const r = objOf(sc2, id); if (r) r.weapon = w; });
    return w.parts.length;
  }
  private partFor(o: Obj3, role: PartRole, len: number, map: (v: [number, number, number]) => [number, number, number]): WPart3 {
    const m = roleMotion(role, len), t = this.localTime(), v = (k: keyof Obj3['tf']) => round(valueAt(o.tf[k], t));
    return { role, id: o.id, move: map(m.move), rot: m.rot, rest: [v('px'), v('py'), v('pz'), v('rx'), v('ry'), v('rz')] };
  }
  /** Asigna (o quita, con null) la pieza de un papel en un arma. */
  setWeaponPart(gunId: string, role: PartRole, objId: string | null) {
    const sc = this.scene, g = objOf(sc, gunId);
    if (!g?.weapon) return;
    const len = (() => { const s = this.localBox(sc, gunId).getSize(new Vector3()); return Math.max(s.x, s.z); })();
    const map = this.wBasis(g.weapon.fwd);
    const o = objId ? objOf(sc, objId) : null;
    const part = o ? this.partFor(o, role, len, map) : null;
    this.edit('Pieza del arma', (_s, sc2) => {
      const w = objOf(sc2, gunId)?.weapon; if (!w) return;
      w.parts = w.parts.filter(p => p.role !== role && (!part || p.id !== part.id));
      if (part) w.parts.push(part);
    });
  }
  /**
   * Pone una pieza del arma en su posición `v` (0 = reposo, 1 = recorrido completo)
   * en el tiempo actual, con keyframe si `key` (o con la clave automática): para
   * animar inspecciones, recargas y cualquier movimiento interno.
   */
  weaponPose(gunId: string, role: PartRole, v: number, key = false, label = 'Pieza del arma') {
    const g = this.obj(gunId), p = g?.weapon?.parts.find(x => x.role === role);
    if (!p) return;
    const t = this.localTime(), k = key || this.prefs.autoKey;
    this.edit(label, (_s, sc) => {
      const o = objOf(sc, p.id); if (!o) return;
      const vals = [p.rest[0] + p.move[0] * v, p.rest[1] + p.move[1] * v, p.rest[2] + p.move[2] * v, p.rest[3] + p.rot[0] * v, p.rest[4] + p.rot[1] * v, p.rest[5] + p.rot[2] * v];
      (['px', 'py', 'pz', 'rx', 'ry', 'rz'] as const).forEach((kk, i) => setValue(o.tf[kk], t, round(vals[i]), k));
    });
  }
  /** Posición actual (0..1) de una pieza según su transformación. */
  weaponPoseOf(gunId: string, role: PartRole): number {
    const g = this.obj(gunId), p = g?.weapon?.parts.find(x => x.role === role), o = p ? this.obj(p.id) : null;
    if (!p || !o) return 0;
    const t = this.localTime(), cur = [valueAt(o.tf.px, t), valueAt(o.tf.py, t), valueAt(o.tf.pz, t), valueAt(o.tf.rx, t), valueAt(o.tf.ry, t), valueAt(o.tf.rz, t)];
    const d = [...p.move, ...p.rot], i = d.reduce((bi, x, j) => (Math.abs(x) > Math.abs(d[bi]) ? j : bi), 0);
    return Math.abs(d[i]) < 1e-9 ? 0 : Math.max(0, Math.min(1.5, (cur[i] - p.rest[i]) / d[i]));
  }
  /**
   * Animación de inspección con keyframes desde el tiempo actual: gira el arma para
   * mirarla, comprueba la recámara (corredera/cerrojo a medias), saca un poco el
   * cargador y lo vuelve a meter, y la deja como estaba. Se edita como cualquier animación.
   */
  weaponInspect(gunId: string, dur = 3) {
    const g = this.obj(gunId), w = g?.weapon;
    if (!g || !w) return;
    const t0 = this.localTime(), has = (r: PartRole) => w.parts.some(p => p.role === r);
    const T = (k: number) => Math.round((t0 + dur * k) * this.fps) / this.fps;
    const back = has('slide') ? 'slide' : has('bolt') ? 'bolt' : has('pump') ? 'pump' : null;
    const r0 = { ry: valueAt(g.tf.ry, t0), rz: valueAt(g.tf.rz, t0), rx: valueAt(g.tf.rx, t0) };
    this.edit('Animación de inspección', (_s, sc) => {
      const gg = objOf(sc, gunId)!;
      if (sc.dur < T(1)) sc.dur = Math.ceil(T(1));
      const key = (k: number, ry: number, rz: number, rx: number) => { setValue(gg.tf.ry, T(k), round(r0.ry + ry), true); setValue(gg.tf.rz, T(k), round(r0.rz + rz), true); setValue(gg.tf.rx, T(k), round(r0.rx + rx), true); };
      key(0, 0, 0, 0); key(0.2, 40, -25, -8); key(0.45, 40, -25, -8); key(0.6, -30, 60, 10); key(0.82, -30, 60, 10); key(1, 0, 0, 0);
      const pose = (role: PartRole, pts: [number, number][]) => {
        const p = w.parts.find(x => x.role === role); const o = p ? objOf(sc, p.id) : null; if (!p || !o) return;
        for (const [k, v] of pts) (['px', 'py', 'pz', 'rx', 'ry', 'rz'] as const).forEach((kk, i) => setValue(o.tf[kk], T(k), round(p.rest[i] + [...p.move, ...p.rot][i] * v), true));
      };
      if (back) pose(back, [[0.22, 0], [0.3, 0.55], [0.4, 0.55], [0.46, 0]]);
      if (back === 'bolt' && has('handle')) pose('handle', [[0.16, 0], [0.22, 1], [0.46, 1], [0.52, 0]]);
      if (has('mag')) pose('mag', [[0.6, 0], [0.68, 0.45], [0.78, 0.45], [0.84, 0]]);
      if (has('cylinder')) pose('cylinder', [[0.6, 0], [0.8, 3]]);
      if (has('cover')) pose('cover', [[0.22, 0], [0.3, 1]]);
    });
    this.seek(T(1));
  }
  /** Guarda una imagen como textura del proyecto y la usa (boca, ojos, variantes de pose). */
  addTexture(src: string, name: string, project: { id: string; rev: number } | null, use: (texId: string, sc: Scene3) => void, label = 'Imagen') {
    const id = sid('tx');
    this.edit(label, (st, sc) => { st.textures.push({ id, name, src, ...(project ? { project } : {}) }); use(id, sc); });
    return id;
  }
  /** Escenario PNGTuber: fondo, cámara de frente, luz de escenario y efectos suaves. */
  tuberStage() {
    this.edit('Escenario PNGTuber', (_st, sc) => {
      sc.env = { ...sc.env, bg: '#1d1830' };
      if (!sc.objects.some(o => o.kind === 'camera' && o.name === 'Cámara PNGTuber')) {
        const cam = cameraObject([0, 1.2, 5.5]); cam.name = 'Cámara PNGTuber'; cam.tf.rx.v = -3; cam.tf.ry.v = 0;
        sc.objects.push(cam); sc.camera = cam.id;
      }
      if (!sc.objects.some(o => o.name === 'Luz de escenario')) {
        const spot = lightObject('spot', [1.5, 5, 3]); spot.name = 'Luz de escenario'; spot.tf.rx.v = -55; spot.tf.ry.v = 25;
        spot.light!.intensity.v = 45; spot.light!.angle.v = 30; spot.light!.dist = 12; spot.light!.color.v = '#ffe8c8';
        const rim = lightObject('point', [-2.5, 2.5, -1.5]); rim.name = 'Luz de contorno'; rim.light!.color.v = '#8a7dff'; rim.light!.intensity.v = 18;
        sc.objects.push(spot, rim);
      }
      sc.fx = { ...defaultFx(), ...(sc.fx ?? {}), bloom: 0.35, vignette: 0.35, cones: 0.5, preview: true };
      sc.audio = { ...defaultAudio(), ...(sc.audio ?? {}) };
    });
  }
  /** Cambia la parte de un personaje (balanceo, punto de giro). */
  setPart(ids: string[], patch: Partial<Part3> | null) {
    this.edit('Parte del personaje', (_s, sc) => { for (const id of ids) { const o = objOf(sc, id); if (!o) continue; if (patch === null) delete o.part; else o.part = { sway: 0.6, ...(o.part ?? {}), ...patch }; } });
  }
  /** Audio de la escena (pistas, micrófono, umbral). */
  setAudio(fn: (a: Audio3) => void, label = 'Audio', live = false) {
    const f = (_s: Studio3, sc: Scene3) => { sc.audio = { ...defaultAudio(), ...(sc.audio ?? {}) }; fn(sc.audio); };
    if (live) this.live(f); else this.edit(label, f);
  }

  // ---------------------------------------------------------------- tiempo y keyframes

  seek(t: number) {
    if (!this.hist) return;
    const sc = this.scene;
    this.s.time = Math.max(0, Math.min(sc.dur, Math.round(t * sc.fps) / sc.fps));
    this.emit('time', this.s.time);
  }
  step(frames: number) { this.pause(); this.seek(this.time + frames / this.fps); }
  play() {
    if (this.playing || !this.hist) return;
    this.playing = true; this.emit('play', true);
    let last = performance.now();
    if (this.time >= this.scene.dur - 1e-6) this.seek(0);
    const tick = (now: number) => {
      if (!this.playing) return;
      const dt = (now - last) / 1000; last = now;
      let t = this.time + dt;
      if (t > this.scene.dur) t = 0;
      this.s.time = t;
      this.emit('time', t);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  pause() { if (!this.playing) return; this.playing = false; cancelAnimationFrame(this.raf); this.seek(this.time); this.emit('play', false); }
  toggle() { if (this.playing) this.pause(); else this.play(); }

  /** Propiedades animables del objeto (y de su primer material). */
  propsOf(o: Obj3): { path: string; p: Prop<unknown>; mat?: string }[] {
    const out: { path: string; p: Prop<unknown>; mat?: string }[] = [];
    forEachProp3(o, (p, path) => out.push({ path, p }));
    const m = o.mats?.[0] ? this.mat(o.mats[0]) : undefined;
    if (m) forEachMatProp(m, (p, path) => out.push({ path: `mat.${path}`, p, mat: m.id }));
    return out;
  }
  /** Keyframe de transformación (posición, rotación y escala) en los elegidos, sin duplicar. */
  keyTransform() {
    const objs = this.selected;
    if (!objs.length) { toast('Elige uno o más objetos.'); return; }
    let n = 0;
    this.edit('Keyframe de transformación', (_s, sc) => {
      for (const o0 of objs) { const o = objOf(sc, o0.id)!; const t = this.localTime(); for (const k of TF_KEYS) if (!keyAt(o.tf[k], t)) { setValue(o.tf[k], t, valueAt(o.tf[k], t), true); n++; } }
      return n > 0;
    });
    toast(n ? `Keyframe en ${objs.length} ${objs.length === 1 ? 'objeto' : 'objetos'}` : 'Ya hay keyframe en este instante.');
  }
  /** Rombo de una propiedad (objeto o material): crea o quita el keyframe del cabezal. */
  toggleKeyPath(objId: string, path: string) {
    const t = this.localTime();
    this.edit('Keyframe', (s, sc) => {
      const o = objOf(sc, objId); if (!o) return false;
      if (path.startsWith('mat.')) { const m = s.materials.find(x => x.id === o.mats?.[0]); let pp: Prop<unknown> | null = null; if (m) forEachMatProp(m, (p, k) => { if (`mat.${k}` === path) pp = p; }); if (!pp) return false; toggleKey(pp, t); return true; }
      let pp: Prop<unknown> | null = null;
      forEachProp3(o, (p, k) => { if (k === path) pp = p; });
      if (!pp) return false;
      toggleKey(pp, t);
      return true;
    });
  }
  /** Todas las propiedades con keyframes de los objetos elegidos, con el clip de keyframes. */
  copyKeys() {
    const o = this.one;
    if (!o) return;
    const items: KeyClip3['items'] = [];
    let t0 = Infinity;
    for (const { p } of this.propsOf(o)) for (const k of p.k ?? []) t0 = Math.min(t0, k.t);
    for (const { path, p } of this.propsOf(o)) if (p.k?.length) items.push({ path, keys: clone(p.k).map(k => ({ ...k, t: k.t - t0 })) });
    if (!items.length) { toast('Este objeto no tiene keyframes.'); return; }
    this.keyClip = { items };
    toast(`Keyframes de «${o.name}» copiados: elige otros objetos y pégalos en el cabezal`, 'ok');
  }
  get hasKeyClip() { return !!this.keyClip; }
  pasteKeys() {
    const kc = this.keyClip;
    if (!kc) { toast('Primero copia keyframes.'); return; }
    const objs = this.selected;
    if (!objs.length) { toast('Elige dónde pegar.'); return; }
    const t0 = this.localTime();
    this.edit('Pegar keyframes', (s, sc) => {
      for (const o0 of objs) {
        const o = objOf(sc, o0.id)!;
        for (const it of kc.items) {
          let pp: Prop<unknown> | null = null;
          if (it.path.startsWith('mat.')) { const m = s.materials.find(x => x.id === o.mats?.[0]); if (m) forEachMatProp(m, (p, k) => { if (`mat.${k}` === it.path) pp = p; }); }
          else forEachProp3(o, (p, k) => { if (k === it.path) pp = p; });
          if (!pp) continue;
          const p: Prop<unknown> = pp;
          p.k ??= [];
          for (const k of it.keys) { const t = Math.min(sc.dur, t0 + k.t); p.k = p.k.filter(x => Math.abs(x.t - t) > 1e-4); p.k.push({ ...clone(k), t }); }
          p.k.sort((a, b) => a.t - b.t);
          p.v = valueAt(p, 0);
        }
      }
    });
  }
  /** Quita los keyframes del cabezal en los elegidos. */
  removeKeysNow() {
    const t = this.localTime();
    let n = 0;
    this.edit('Quitar keyframes', (s, sc) => {
      for (const o0 of this.selected) {
        const o = objOf(sc, o0.id)!;
        forEachProp3(o, p => { if (keyAt(p, t)) { toggleKey(p, t); n++; } });
        const m = s.materials.find(x => x.id === o.mats?.[0]);
        if (m) forEachMatProp(m, p => { if (keyAt(p, t)) { toggleKey(p, t); n++; } });
      }
      return n > 0;
    });
  }
  /** Curva de los keyframes del cabezal (o de todos con `all`) en los elegidos. */
  easeKeys(spec: EaseSpec | 'smooth', all = false) {
    const t = this.localTime();
    this.edit('Curva de keyframes', () => {
      for (const o of this.selected) for (const { p } of this.propsOf(o)) {
        if (spec === 'smooth') { smoothProp(p, all ? null : [t]); continue; }
        for (const k of p.k ?? []) if (all || Math.abs(k.t - t) < 1e-3) setEase(k, spec);
      }
    });
  }
  /** Tiempos con keyframe de los elegidos (para saltar). */
  keyTimes(): number[] {
    const ts = new Set<number>();
    for (const o of this.selected) for (const { p } of this.propsOf(o)) for (const k of p.k ?? []) ts.add(Math.round(k.t * 1000) / 1000);
    return [...ts].sort((a, b) => a - b);
  }
  jumpKey(dir: 1 | -1) { const t = this.time, ts = this.keyTimes(); const x = dir > 0 ? ts.find(v => v > t + 1e-6) : [...ts].reverse().find(v => v < t - 1e-6); if (x !== undefined) this.seek(x); }
  setDuration(d: number) { this.edit('Duración', (_s, sc) => { sc.dur = Math.max(1 / sc.fps, d); }); }
  setFps(f: number) { this.edit('FPS', (_s, sc) => { sc.fps = Math.max(1, Math.min(120, f)); }); }
  get easeTypes(): EaseType[] { return ['linear', 'in', 'out', 'inout', 'bezier', 'hold']; }

  // ---------------------------------------------------------------- rig: huesos, esqueletos y pesos

  /** Valores de transformación (posición, giro en grados, escala) de una matriz local. */
  private tfVals(L: Matrix4): Record<TfKey, number> {
    const p = new Vector3(), q = new Quaternion(), sc = new Vector3();
    L.decompose(p, q, sc);
    const e = new Euler().setFromQuaternion(q);
    return { px: round(p.x), py: round(p.y), pz: round(p.z), rx: round(e.x / D2R), ry: round(e.y / D2R), rz: round(e.z / D2R), sx: round(sc.x), sy: round(sc.y), sz: round(sc.z) };
  }
  /** Huesos de un esqueleto (el grupo, un hueso o una malla enlazada). */
  rigBones(id: string): Obj3[] {
    const o = this.obj(id);
    if (!o) return [];
    if (o.skin) return o.skin.bones.map(b => this.obj(b)).filter((b): b is Obj3 => !!b);
    // Desde un hueso: todo su esqueleto (sube hasta el primer antepasado que no es hueso).
    let root = o;
    while (root.kind === 'bone' && root.parent) { const p = this.obj(root.parent); if (!p) break; root = p; }
    return subtree(this.scene, root.id).filter(x => x.kind === 'bone');
  }
  /** Cabeza y cola de un hueso en el mundo. */
  boneEnds(o: Obj3, t = this.time): { head: Vector3; tail: Vector3 } {
    const W = this.worldMatrix(o, t);
    return { head: new Vector3().setFromMatrixPosition(W), tail: new Vector3(...(o.bone?.tail ?? [0, 0.5, 0])).applyMatrix4(W) };
  }
  /** Hueso nuevo: hijo del hueso elegido (sale de su cola, como «extruir» en Blender) o suelto. */
  addBone() {
    const par = this.one?.kind === 'bone' ? this.one : null;
    const o = boneObject(par ? par.name.replace(/( \d+)?(\.[LR])?$/, '') : 'Hueso', [0, 1, 0], 0.5);
    if (par) {
      const t = par.bone!.tail, L = Math.hypot(...t);
      o.parent = par.id; o.tf.px.v = round(t[0]); o.tf.py.v = round(t[1]); o.tf.pz.v = round(t[2]);
      o.bone!.tail = L > 1e-3 ? [...t] : [0, 0.5, 0];
      const m = /\.([LR])$/.exec(par.name);
      if (m) o.name += `.${m[1]}`;
    }
    return this.place(o, 'Añadir hueso');
  }
  /** Esqueleto listo: humano, cuadrúpedo o cadena, ajustado a la malla elegida (si la hay). */
  addRig(kind: 'human' | 'quad' | 'chain', fitId: string | null = null, links = 6): Obj3 | null {
    const fit = fitId ? this.obj(fitId) : this.one && this.one.kind !== 'bone' ? this.one : null;
    let min: V3, max: V3;
    if (fit) { const b = this.worldBox(fit); if (b.isEmpty()) return null; min = [b.min.x, b.min.y, b.min.z]; max = [b.max.x, b.max.y, b.max.z]; }
    else if (kind === 'quad') { min = [-0.25, 0, -0.6]; max = [0.25, 0.9, 0.6]; }
    else if (kind === 'chain') { min = [-0.1, 0, -0.1]; max = [0.1, 2, 0.1]; }
    else { min = [-0.3, 0, -0.12]; max = [0.3, 1.8, 0.12]; }
    let spec: BoneSpec[];
    if (kind === 'human') spec = humanoidSpec(min, max);
    else if (kind === 'quad') spec = quadrupedSpec(min, max);
    else {
      // Cadena a lo largo del lado más largo de la caja.
      const d = [max[0] - min[0], max[1] - min[1], max[2] - min[2]], ax = d.indexOf(Math.max(...d));
      const c: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      const a: V3 = [...c], b: V3 = [...c];
      a[ax] = min[ax]; b[ax] = max[ax];
      spec = chainSpec(a, b, links);
    }
    const group = newObject('group', kind === 'human' ? 'Esqueleto humano' : kind === 'quad' ? 'Esqueleto cuadrúpedo' : 'Cadena de huesos');
    const objs: Obj3[] = [];
    const world = new Map<string, Matrix4>(), ids = new Map<string, string>();
    for (const b of spec) {
      const W = boneBasis(b.head, b.tail);
      const len = Math.hypot(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]);
      const o = boneObject(b.name, [0, 0, 0], round(len));
      if (b.deform === false) o.bone!.deform = false;
      const P = b.parent ? world.get(b.parent) : null;
      o.parent = b.parent ? ids.get(b.parent)! : group.id;
      const v = this.tfVals(P ? P.clone().invert().multiply(W) : W);
      for (const k of TF_KEYS) o.tf[k].v = v[k];
      world.set(b.name, W); ids.set(b.name, o.id);
      objs.push(o);
    }
    this.edit(`Añadir ${group.name.toLowerCase()}`, (_s, sc) => { group.name = this.uniqueName(sc, group.name); sc.objects.push(group, ...objs); });
    this.sel = [group.id];
    if (this.mode === 'edit') this.exitEdit();
    this.emit('select', undefined);
    return group;
  }
  /**
   * Objetivo de IK para un hueso (un objeto vacío en su cola): mover el objetivo mueve
   * la cadena entera (pierna, brazo, cola). También un polo para doblar hacia delante.
   */
  addIK(boneId: string, chain = 2, pole = true): string | null {
    const b = this.obj(boneId);
    if (!b?.bone) return null;
    const { head, tail } = this.boneEnds(b);
    const tgt = newObject('group', `IK ${b.name}`, [round(tail.x), round(tail.y), round(tail.z)]);
    tgt.castShadow = false;
    let poleObj: Obj3 | null = null;
    if (pole && chain >= 2) {
      // El polo, delante de la articulación del medio (rodilla, codo).
      let mid: Obj3 | undefined = b;
      for (let i = 1; i < chain && mid?.parent; i++) { const p = this.obj(mid.parent); if (p?.kind === 'bone') mid = p; }
      const knee = head.clone(), dir = new Vector3(0, 0, 1);
      const L = tail.distanceTo(head);
      poleObj = newObject('group', `Polo ${b.name}`, [round(knee.x + dir.x * L * 2), round(knee.y), round(knee.z + dir.z * L * 2)]);
      poleObj.castShadow = false;
    }
    // Los objetivos van junto al esqueleto (no dentro de los huesos: si no, se moverían con ellos).
    let rigRoot: Obj3 = b;
    while (rigRoot.kind === 'bone' && rigRoot.parent) { const p = this.obj(rigRoot.parent); if (!p) break; rigRoot = p; }
    const host = rigRoot.kind === 'bone' ? rigRoot.parent : rigRoot.id;
    this.edit('Añadir IK', (_s, sc) => {
      const hostW = host ? this.worldMatrix(objOf(sc, host)!) : null;
      for (const x of [tgt, poleObj]) {
        if (!x) continue;
        x.name = this.uniqueName(sc, x.name);
        if (host && hostW) { x.parent = host; const v = this.tfVals(hostW.clone().invert().multiply(new Matrix4().makeTranslation(x.tf.px.v, x.tf.py.v, x.tf.pz.v))); for (const k of TF_KEYS) x.tf[k].v = v[k]; }
        sc.objects.push(x);
      }
      const y = objOf(sc, boneId)!;
      y.bone!.ik = { target: tgt.id, chain: Math.max(1, Math.min(8, chain)), pole: poleObj?.id ?? null, on: true };
    });
    this.sel = [tgt.id];
    this.emit('select', undefined);
    return tgt.id;
  }
  setBone(ids: string[], fn: (b: NonNullable<Obj3['bone']>, o: Obj3) => void, label = 'Hueso', live = false) {
    const f = (_s: Studio3, sc: Scene3) => { for (const id of ids) { const o = objOf(sc, id); if (o?.bone) fn(o.bone, o); } };
    if (live) this.live(f); else this.edit(label, f);
  }
  /**
   * Enlaza mallas a un esqueleto. `auto`: pesos por cercanía a cada hueso (se doblan
   * suave en las articulaciones); `rigid`: cada vértice sigue sólo a su hueso más
   * cercano (robots, armaduras); `empty`: sin pesos (para pintarlos a mano).
   * Guarda la pose actual como pose de reposo.
   */
  bindSkin(meshIds: string[], rigId: string, how: 'auto' | 'rigid' | 'empty' = 'auto'): number {
    const bones = this.rigBones(rigId);
    if (!bones.length) { toast('El esqueleto no tiene huesos.', 'error'); return 0; }
    const meshes = meshIds.map(id => this.obj(id)).filter((o): o is Obj3 => !!o?.mesh && o.kind === 'mesh');
    if (!meshes.length) { toast('Elige una malla para enlazar.', 'error'); return 0; }
    const ends = bones.map(b => { const e = this.boneEnds(b); return { head: e.head.toArray() as V3, tail: e.tail.toArray() as V3, deform: b.bone!.deform }; });
    const inv = bones.map(b => round16(this.worldMatrix(b).invert().elements));
    // Malla sola y esqueleto suelto: el esqueleto pasa a ser hijo de la malla (se mueve con ella, también con física).
    let rigRoot: Obj3 = bones[0];
    while (rigRoot.parent) { const p = this.obj(rigRoot.parent); if (!p || p.kind === 'mesh') break; rigRoot = p; }
    const reparent = meshes.length === 1 && !rigRoot.parent && !subtree(this.scene, rigRoot.id).some(x => x.id === meshes[0].id) ? rigRoot.id : null;
    this.edit(how === 'empty' ? 'Enlazar al esqueleto' : 'Enlazar con pesos automáticos', (_s, sc) => {
      for (const m0 of meshes) {
        const o = objOf(sc, m0.id)!, W = this.worldMatrix(o), v = o.mesh!.v, n = v.length / 3;
        const wv = new Float32Array(v.length), p = new Vector3();
        for (let i = 0; i < n; i++) { p.set(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]).applyMatrix4(W); wv[i * 3] = p.x; wv[i * 3 + 1] = p.y; wv[i * 3 + 2] = p.z; }
        const w = how === 'empty' ? { idx: new Array<number>(n * 4).fill(0), wt: new Array<number>(n * 4).fill(0) } : autoWeights(wv, ends, how === 'rigid');
        o.skin = { bones: bones.map(b => b.id), idx: w.idx, wt: w.wt, bind: round16(W.elements), inv, n, ver: (o.skin?.ver ?? 0) + 1 };
      }
      for (const b of bones) { const y = objOf(sc, b.id)!; y.bone!.rest = TF_KEYS.map(k => round(valueAt(y.tf[k], this.time))); }
      if (reparent) {
        const r = objOf(sc, reparent)!, Wr = this.worldMatrix(r), Wm = this.worldMatrix(objOf(sc, meshes[0].id)!);
        r.parent = meshes[0].id;
        const vals = this.tfVals(Wm.invert().multiply(Wr));
        for (const k of TF_KEYS) { delete r.tf[k].k; r.tf[k].v = vals[k]; }
      }
    });
    return meshes.length;
  }
  /** Posiciones de los vértices deformados por el esqueleto (en coordenadas de la malla). */
  skinnedVerts(o: Obj3, t = this.time): number[] {
    const m = o.mesh, k = o.skin;
    if (!m || !k) return m ? [...m.v] : [];
    const B = new Matrix4().fromArray(k.bind);
    const mats = k.bones.map((id, i) => { const b = this.obj(id); return b ? this.worldMatrix(b, t).multiply(new Matrix4().fromArray(k.inv[i])).multiply(B) : null; });
    const toLocal = this.worldMatrix(o, t).invert();
    const out = new Array<number>(m.v.length), p = new Vector3(), acc = new Vector3(), q = new Vector3();
    for (let i = 0; i < m.v.length / 3; i++) {
      p.set(m.v[i * 3], m.v[i * 3 + 1], m.v[i * 3 + 2]);
      let sum = 0; acc.set(0, 0, 0);
      for (let j = 0; j < 4; j++) { const w = k.wt[i * 4 + j], M4 = mats[k.idx[i * 4 + j]]; if (w > 0 && M4) { acc.addScaledVector(q.copy(p).applyMatrix4(M4), w); sum += w; } }
      // Sin pesos: el vértice sigue a la malla (no se va al origen).
      if (sum < 1e-4) acc.copy(p);
      else acc.multiplyScalar(1 / sum).applyMatrix4(toLocal);
      out[i * 3] = round(acc.x); out[i * 3 + 1] = round(acc.y); out[i * 3 + 2] = round(acc.z);
    }
    return out;
  }
  /** Quita el esqueleto de las mallas (con `keepPose`, la malla se queda con la pose actual). */
  unbindSkin(meshIds: string[], keepPose = false) {
    this.edit(keepPose ? 'Aplicar pose y quitar esqueleto' : 'Quitar esqueleto', (_s, sc) => {
      for (const id of meshIds) { const o = objOf(sc, id); if (!o?.skin || !o.mesh) continue; if (keepPose) o.mesh.v = this.skinnedVerts(o); delete o.skin; }
    });
  }
  /**
   * La pose actual pasa a ser la de reposo: las mallas se quedan con su forma posada y se
   * vuelven a enlazar con los mismos pesos (para corregir el esqueleto tras enlazar).
   */
  applyRest(rigId: string) {
    const bones = this.rigBones(rigId), ids = new Set(bones.map(b => b.id));
    const meshes = this.scene.objects.filter(o => o.skin?.bones.some(b => ids.has(b)));
    this.edit('Aplicar como pose de reposo', (_s, sc) => {
      const baked = meshes.map(o => ({ id: o.id, v: this.skinnedVerts(o) }));
      for (const { id, v } of baked) {
        const o = objOf(sc, id)!, k = o.skin!;
        o.mesh!.v = v;
        k.bind = round16(this.worldMatrix(o).elements);
        k.inv = k.bones.map(b => { const x = objOf(sc, b); return x ? round16(this.worldMatrix(x).invert().elements) : k.inv[0]; });
        k.ver++;
      }
      for (const b of bones) { const y = objOf(sc, b.id)!; y.bone!.rest = TF_KEYS.map(k => round(valueAt(y.tf[k], this.time))); }
    });
  }
  /** Vuelve los huesos a la pose de reposo (con keyframe si están animados o con Auto Keyframe). */
  resetPose(ids: string[]) {
    const bones = [...new Set(ids.flatMap(id => (this.obj(id)?.kind === 'bone' ? [this.obj(id)!] : this.rigBones(id))))];
    this.edit('Pose de reposo', (_s, sc) => {
      for (const b of bones) { const y = objOf(sc, b.id)!; const r = y.bone?.rest; TF_KEYS.forEach((k, i) => this.setP(y.tf[k], r ? r[i] : k.startsWith('s') ? 1 : k.startsWith('r') ? 0 : valueAt(y.tf[k], this.time))); }
    });
  }
  /**
   * Copia la pose de un lado al otro (Brazo.L → Brazo.R…): cada hueso del otro lado
   * hace el giro reflejado respecto a su reposo.
   */
  mirrorPose(ids: string[]): number {
    const sel = ids.flatMap(id => (this.obj(id)?.kind === 'bone' ? [this.obj(id)!] : this.rigBones(id).filter(b => /([._ -]L|Left|left|Izq)/.test(b.name))));
    if (!sel.length) return 0;
    const all = this.rigBones(sel[0].id), byName = new Map(all.map(b => [b.name, b]));
    const S = new Matrix4().makeScale(-1, 1, 1);
    const restLocal = (b: Obj3) => { const r = b.bone?.rest; if (!r) return this.localMatrix(b); const e = new Euler(r[3] * D2R, r[4] * D2R, r[5] * D2R); return new Matrix4().compose(new Vector3(r[0], r[1], r[2]), new Quaternion().setFromEuler(e), new Vector3(r[6], r[7], r[8])); };
    const restWorld = (b: Obj3): Matrix4 => { const m = restLocal(b); let p = b.parent ? this.obj(b.parent) : undefined; while (p) { m.premultiply(p.kind === 'bone' ? restLocal(p) : this.localMatrix(p)); p = p.parent ? this.obj(p.parent) : undefined; } return m; };
    const pairs = sel.map(a => [a, byName.get(mirrorName(a.name) ?? '')] as const).filter((x): x is readonly [Obj3, Obj3] => !!x[1] && x[1].id !== x[0].id);
    // Primero los padres (setWorld usa la del padre ya cambiada).
    const depth = (o: Obj3) => { let d = 0, p = o.parent; while (p) { d++; p = this.obj(p)?.parent ?? null; } return d; };
    pairs.sort((a, b) => depth(a[1]) - depth(b[1]));
    this.edit('Pose en espejo', (_s, sc) => {
      for (const [a, b] of pairs) {
        const Wa = this.worldMatrix(objOf(sc, a.id)!), Ra = restWorld(a), Rb = restWorld(b);
        const W = S.clone().multiply(Wa).multiply(Ra.invert()).multiply(S).multiply(Rb);
        this.setWorld(objOf(sc, b.id)!, W);
      }
    });
    return pairs.length;
  }
  /** Keyframe de todos los huesos de un esqueleto en el tiempo actual. */
  keyBones(rigId: string): number {
    const bones = this.rigBones(rigId);
    if (!bones.length) return 0;
    this.edit('Keyframe de la pose', (_s, sc) => { const t = this.localTime(); for (const b of bones) { const y = objOf(sc, b.id)!; for (const k of TF_KEYS) setValue(y.tf[k], t, valueAt(y.tf[k], t), true); } });
    return bones.length;
  }
  /** Pinta pesos (arrastrando: en vivo; `commit` al soltar). `changes`: vértice → peso nuevo del hueso. */
  paintWeights(meshId: string, boneId: string, changes: Map<number, number>) {
    this.live((_s, sc) => {
      const o = objOf(sc, meshId), k = o?.skin;
      if (!o || !k) return;
      let bi = k.bones.indexOf(boneId);
      if (bi < 0) { const b = objOf(sc, boneId); if (!b?.bone) return; k.bones.push(boneId); k.inv.push(round16(this.worldMatrix(b).invert().elements)); bi = k.bones.length - 1; }
      for (const [v, w] of changes) setWeight(k.idx, k.wt, v, bi, w);
      k.ver++;
    });
  }
}

export const round = (x: number) => Math.round(x * 10000) / 10000;
/** Matriz redondeada (para guardar). */
const round16 = (e: ArrayLike<number>) => Array.from(e, x => Math.round(x * 1e6) / 1e6);
/** Al duplicar o pegar: los huesos, objetivos y pesos apuntan a las copias. */
function remapRig(o: Obj3, map: Map<string, string>) {
  const r = (id: string | null) => (id ? map.get(id) ?? id : id);
  if (o.skin) o.skin.bones = o.skin.bones.map(b => map.get(b) ?? b);
  if (o.bone?.ik) { o.bone.ik.target = r(o.bone.ik.target); o.bone.ik.pole = r(o.bone.ik.pole); }
  if (o.bone?.look) o.bone.look.target = r(o.bone.look.target);
}
