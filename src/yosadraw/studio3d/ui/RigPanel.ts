import { h, toast } from '../../ui/dom';
import { subtree, type Obj3 } from '../model';
import { mirrorName } from '../rig';
import type { Studio3D } from '../Studio3D';
import type { View3D } from '../View3D';
import type { Rows } from './Panels';

/** Raíz del esqueleto de un hueso (su grupo, o el primer hueso si está suelto). */
export function rigRootOf(s: Studio3D, o: Obj3): Obj3 {
  let x = o, g = 0;
  while (x.kind === 'bone' && x.parent && g++ < 200) { const p = s.obj(x.parent); if (!p || p.kind === 'mesh') break; x = p; }
  return x;
}
/** Esqueletos de la escena (grupos con huesos dentro, o huesos sueltos). */
export function rigsOf(s: Studio3D): Obj3[] {
  const out = new Map<string, Obj3>();
  for (const b of s.scene.objects) if (b.kind === 'bone') { const r = rigRootOf(s, b); out.set(r.id, r); }
  return [...out.values()];
}
const hasBones = (s: Studio3D, o: Obj3) => subtree(s.scene, o.id).some(x => x.kind === 'bone' && x.id !== o.id);

/** Elegir un archivo (sin pasar por el menú de importar). */
function pickFile(accept: string, run: (f: File) => void) {
  const i = h('input', { type: 'file', accept, style: { display: 'none' } }) as HTMLInputElement;
  i.addEventListener('change', () => { const f = i.files?.[0]; i.remove(); if (f) run(f); });
  document.body.append(i); i.click();
}

/**
 * Panel del rig: huesos (largo, deformar, IK, apuntar), esqueletos (pose de reposo,
 * espejo, keyframe de la pose, enlazar mallas, importar animaciones) y mallas
 * enlazadas (pesos automáticos, pintar pesos, quitar el esqueleto).
 */
export function rigSection(r: Rows, s: Studio3D, o: Obj3, view: View3D) {
  if (o.kind === 'bone' && o.bone) boneRows(r, s, o);
  if ((o.kind === 'group' && hasBones(s, o)) || (o.kind === 'bone' && !o.parent)) rigRows(r, s, o, view);
  else if (o.kind === 'bone') r.sec('Esqueleto', r.btns(['Elegir el esqueleto entero', () => s.select([rigRootOf(s, o).id])], ['Pose de reposo (todo)', () => s.resetPose([rigRootOf(s, o).id])], ['Keyframe de la pose', () => keyPose(s, rigRootOf(s, o).id)], ['Ver / ocultar huesos', () => { view.showBones = !view.showBones; view.sync(); }]));
  if (o.kind === 'mesh') meshRows(r, s, o);
}

function keyPose(s: Studio3D, rigId: string) {
  const n = s.keyBones(rigId);
  toast(n ? `Keyframe de la pose: ${n} huesos` : 'No hay huesos', n ? 'ok' : 'error');
}

function boneRows(r: Rows, s: Studio3D, o: Obj3) {
  const b = o.bone!, id = o.id, len = Math.hypot(...b.tail);
  const twin = mirrorName(o.name);
  const targets: [string, string][] = [['', '— ninguno —'], ...s.scene.objects.filter(x => x.id !== id && x.kind !== 'bone').map(x => [x.id, x.name] as [string, string])];
  r.sec('Hueso',
    h('p', { class: 'ctl-help' }, 'Gíralo con el gizmo (tecla R) para posar el personaje y pulsa I (o ◆) para guardar un keyframe: los huesos se animan como cualquier objeto en la línea de tiempo.'),
    r.plainNum('Largo', Math.round(len * 1000) / 1000, v => s.setBone([id], x => { const k = Math.max(0.001, v) / (Math.hypot(...x.tail) || 1); x.tail = [x.tail[0] * k, x.tail[1] * k, x.tail[2] * k]; }, 'Largo del hueso'), { min: 0.001, step: 0.05, unit: 'm' }),
    r.check('Deforma la malla', b.deform, v => s.setBone([id], x => { x.deform = v; }, 'Hueso que deforma')),
    r.btns(['Hueso hijo (extruir)', () => s.addBone(), 'Un hueso nuevo que sale de la punta de este'], ['Pose de reposo', () => s.resetPose([id])], twin ? ['Copiar pose al otro lado', () => { const n = s.mirrorPose([id]); toast(n ? `Pose copiada a ${twin}` : `No hay un hueso llamado «${twin}»`, n ? 'ok' : 'error'); }, `Refleja la pose de este hueso en «${twin}»`] : null));
  if (!b.ik) r.sec('Cinemática inversa (IK)',
    h('p', { class: 'ctl-help' }, 'Con IK mueves la mano o el pie (un objetivo) y el brazo o la pierna se doblan solos. Elige el hueso del final (mano, pie, punta de la cola).'),
    r.btns(['IK de 2 huesos (brazo, pierna)', () => s.addIK(id, 2)], ['De 3 huesos', () => s.addIK(id, 3)], ['Cadena larga (cola)', () => s.addIK(id, 6, false)]));
  else {
    const ik = b.ik;
    r.sec('Cinemática inversa (IK)',
      r.check('Activa', ik.on, v => s.setBone([id], x => { if (x.ik) x.ik.on = v; }, 'IK')),
      r.plainNum('Huesos de la cadena', ik.chain, v => s.setBone([id], x => { if (x.ik) x.ik.chain = Math.max(1, Math.min(8, Math.round(v))); }, 'Cadena de IK'), { min: 1, max: 8, step: 1 }),
      r.select('Objetivo', ik.target ?? '', targets, v => s.setBone([id], x => { if (x.ik) x.ik.target = v || null; }, 'Objetivo de IK')),
      r.select('Polo (hacia dónde dobla)', ik.pole ?? '', targets, v => s.setBone([id], x => { if (x.ik) x.ik.pole = v || null; }, 'Polo de IK')),
      r.btns(ik.target ? ['Elegir el objetivo', () => s.select([ik.target!])] : null, ['Quitar IK', () => s.setBone([id], x => { delete x.ik; }, 'Quitar IK')]),
      h('p', { class: 'ctl-help' }, 'Mueve el objetivo (rombo amarillo) y anímalo con keyframes; el polo (rombo naranja) decide hacia dónde se doblan la rodilla o el codo. En vivo también funciona: si el objetivo tiene física o lo mueve una regla, la cadena lo sigue.'));
  }
  r.sec('Apuntar a',
    h('p', { class: 'ctl-help' }, 'La punta del hueso mira siempre a un objeto: cabeza que sigue algo, ojos, torretas, cañones.'),
    r.select('Objeto', b.look?.target ?? '', targets, v => s.setBone([id], x => { if (v) x.look = { target: v, on: true }; else delete x.look; }, 'Apuntar a')),
    b.look ? r.check('Activo', b.look.on, v => s.setBone([id], x => { if (x.look) x.look.on = v; }, 'Apuntar a')) : null);
}

function rigRows(r: Rows, s: Studio3D, o: Obj3, view: View3D) {
  const id = o.id, bones = s.rigBones(id);
  const meshes = s.scene.objects.filter(x => x.kind === 'mesh' && x.mesh);
  const pickMesh = h('select', { class: 'mo-sel', 'aria-label': 'Malla que se enlaza' }, ...meshes.map(m => h('option', { value: m.id, selected: m.skin?.bones.some(b => bones.some(x => x.id === b)) }, `${m.name}${m.skin ? ' (enlazada)' : ''}`))) as HTMLSelectElement;
  const bind = (how: 'auto' | 'rigid' | 'empty') => { const m = pickMesh.value; if (!m) { toast('Añade o importa primero la malla del personaje.', 'error'); return; } const n = s.bindSkin([m], id, how); if (n) toast(how === 'empty' ? 'Enlazada sin pesos: píntalos en «Objeto → Pintar pesos».' : 'Malla enlazada: gira los huesos para posarla.', 'ok'); };
  r.sec('Esqueleto',
    h('p', { class: 'ctl-help' }, `${bones.length} ${bones.length === 1 ? 'hueso' : 'huesos'}. 1) Coloca los huesos dentro del personaje (muévelos y gíralos). 2) Enlaza la malla. 3) Gira los huesos para posar y guarda keyframes.`),
    h('div', { class: 'mo-prop' }, h('label', { class: 'mo-lab' }, 'Malla'), pickMesh),
    r.btns(['Enlazar con pesos automáticos', () => bind('auto'), 'Cada vértice sigue a los huesos más cercanos (se dobla suave en las articulaciones)'], ['Rígido (por piezas)', () => bind('rigid'), 'Cada vértice sigue sólo a su hueso más cercano (robots, armaduras)'], ['Sin pesos (pintarlos)', () => bind('empty')]),
    r.btns(['Pose de reposo', () => s.resetPose([id])], ['Copiar pose L → R', () => { const n = s.mirrorPose([id]); toast(n ? `Pose reflejada en ${n} huesos` : 'No hay huesos .L con gemelo .R', n ? 'ok' : 'error'); }], ['Keyframe de la pose', () => keyPose(s, id), 'Guarda un keyframe de todos los huesos en el tiempo actual']),
    r.btns(['Aplicar como pose de reposo', () => s.applyRest(id), 'La pose actual pasa a ser la de reposo (las mallas se quedan así y se vuelven a enlazar con sus pesos)'], [view.showBones ? 'Ocultar huesos' : 'Ver huesos', () => { view.showBones = !view.showBones; view.sync(); s.keysChanged(); }]),
    r.btns(['Importar animación (Mixamo, FBX, GLB)…', () => pickFile('.fbx,.glb,.gltf,.dae,.bvh', f => void importAnim(s, f, id)), 'Pone la animación del archivo en estos huesos (por nombre: Hips, Spine, LeftArm… o Cadera, Columna, Brazo.L…)']));
}
async function importAnim(s: Studio3D, f: File, rigId: string) {
  try {
    const { importAnimation } = await import('../io');
    const r = await importAnimation(s, f, rigId);
    toast(`Animación «${r.name}» importada: ${r.bones} huesos, ${r.dur.toFixed(1)} s${r.more ? ` (el archivo trae ${r.more + 1} animaciones; se usó la primera)` : ''}`, 'ok');
  } catch (e) { toast(e instanceof Error ? e.message : String(e), 'error'); }
}

function meshRows(r: Rows, s: Studio3D, o: Obj3) {
  const id = o.id, k = o.skin;
  const rigs = rigsOf(s);
  if (!k) {
    const pick = h('select', { class: 'mo-sel', 'aria-label': 'Esqueleto' }, ...rigs.map(x => h('option', { value: x.id }, x.name))) as HTMLSelectElement;
    r.sec('Esqueleto (rig)',
      h('p', { class: 'ctl-help' }, 'Para animar un personaje con huesos: crea un esqueleto ajustado a esta malla, coloca bien los huesos y enlázalo. Después gira los huesos para posar y guarda keyframes.'),
      r.btns(['Esqueleto humano ajustado', () => s.addRig('human', id)], ['Cuadrúpedo', () => s.addRig('quad', id)], ['Cadena (cola, cuerda)', () => s.addRig('chain', id)]),
      rigs.length ? h('div', { class: 'mo-prop' }, h('label', { class: 'mo-lab' }, 'Enlazar a'), pick) : null,
      rigs.length ? r.btns(['Pesos automáticos', () => s.bindSkin([id], pick.value, 'auto')], ['Rígido', () => s.bindSkin([id], pick.value, 'rigid')], ['Sin pesos', () => s.bindSkin([id], pick.value, 'empty')]) : null);
    return;
  }
  const ok = k.n === (o.mesh?.v.length ?? 0) / 3 && k.bones.every(b => s.obj(b)?.kind === 'bone');
  const rigId = k.bones.map(b => s.obj(b)).find((b): b is Obj3 => !!b);
  const root = rigId ? rigRootOf(s, rigId) : null;
  if (!ok) {
    r.sec('Esqueleto (rig)',
      h('p', { class: 'ctl-help' }, 'La geometría cambió (o falta algún hueso) desde que se enlazó: ahora se ve en reposo. Vuelve a calcular los pesos.'),
      r.btns(root ? ['Recalcular pesos automáticos', () => s.bindSkin([id], root.id, 'auto')] : null, ['Quitar esqueleto', () => s.unbindSkin([id])]));
    return;
  }
  const painting = s.tool === 'weights';
  r.sec('Esqueleto (rig)',
    h('p', { class: 'ctl-help' }, `Enlazada a ${k.bones.length} huesos${root ? ` de «${root.name}»` : ''}. Gira los huesos para posarla. Si una parte no sigue bien a su hueso, pinta sus pesos.`),
    r.btns([painting ? 'Terminar de pintar' : 'Pintar pesos', () => { s.setTool(painting ? 'select' : 'weights'); if (!painting && (!s.weightBone || !k.bones.includes(s.weightBone))) s.setWeightBone(k.bones.find(b => s.obj(b)?.bone?.deform) ?? k.bones[0]); }], root ? ['Elegir el esqueleto', () => s.select([root.id])] : null),
    r.btns(root ? ['Recalcular pesos automáticos', () => s.bindSkin([id], root.id, 'auto'), 'Vuelve a calcular los pesos con la posición actual de los huesos (se pierden los pintados)'] : null, ['Aplicar pose y quitar', () => s.unbindSkin([id], true), 'La malla se queda con la pose actual, sin esqueleto'], ['Quitar esqueleto', () => s.unbindSkin([id])]));
  if (painting) {
    const B = s.wBrush;
    const opts = k.bones.map(b => s.obj(b)).filter((b): b is Obj3 => !!b).map(b => [b.id, b.name] as [string, string]);
    r.sec('Pintar pesos',
      h('p', { class: 'ctl-help' }, 'Pinta sobre la malla cuánto sigue al hueso elegido: rojo = del todo, azul = nada. Clic en un hueso del visor para cambiar de hueso. Los demás huesos ceden su parte (siempre suman 100 %).'),
      r.select('Hueso', s.weightBone ?? '', opts, v => s.setWeightBone(v)),
      r.select('Pincel', B.mode, [['add', 'Sumar'], ['sub', 'Restar'], ['set', 'Fijar a la fuerza'], ['smooth', 'Suavizar']], v => { B.mode = v as typeof B.mode; }),
      r.range('Radio', B.radius, 0.01, 1.5, 0.01, v => { B.radius = v; }, v => `${Math.round(v * 100)} cm`),
      r.range('Fuerza', B.strength, 0, 1, 0.01, v => { B.strength = v; }, v => `${Math.round(v * 100)} %`),
      r.check('Espejo en X (pinta también el hueso gemelo .L/.R)', B.mirror, v => { B.mirror = v; }));
  }
}
