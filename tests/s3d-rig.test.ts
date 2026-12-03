import * as T from 'three';
import { describe, expect, it } from 'vitest';
import { autoWeights, bakeKeys, boneKey, chainSpec, humanoidSpec, mirrorName, quadrupedSpec, setWeight, solveIK, unwrapDeg, weightOf } from '../src/yosadraw/studio3d/rig';

describe('Rig', () => {
  it('el esqueleto humano encaja en la caja del personaje y tiene parejas izquierda/derecha', () => {
    const b = humanoidSpec([-0.4, 0, -0.2], [0.4, 1.8, 0.2]);
    expect(b.length).toBe(20);
    const names = new Set(b.map(x => x.name));
    for (const x of b) {
      if (x.parent) expect(names.has(x.parent)).toBe(true);
      for (const p of [x.head, x.tail]) { expect(p[1]).toBeGreaterThanOrEqual(-1e-6); expect(p[1]).toBeLessThanOrEqual(1.8 + 1e-6); }
      const m = mirrorName(x.name);
      if (m) expect(names.has(m)).toBe(true);
    }
    expect(b.filter(x => !x.parent).length).toBe(1);
    expect(chainSpec([0, 0, 0], [0, 3, 0], 3).length).toBe(3);
    expect(quadrupedSpec([-0.3, 0, -1], [0.3, 1, 1]).length).toBeGreaterThan(8);
  });
  it('los pesos automáticos siguen al hueso más cercano y suman 1', () => {
    const bones = [{ head: [0, 0, 0] as [number, number, number], tail: [0, 1, 0] as [number, number, number], deform: true }, { head: [0, 1, 0] as [number, number, number], tail: [0, 2, 0] as [number, number, number], deform: true }, { head: [0, 0, 0] as [number, number, number], tail: [0, 2, 0] as [number, number, number], deform: false }];
    const verts = [0.1, 0.3, 0, 0.1, 1.7, 0, 0.1, 1, 0];
    const { idx, wt } = autoWeights(verts, bones);
    for (let v = 0; v < 3; v++) expect(wt.slice(v * 4, v * 4 + 4).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2);
    expect(weightOf(idx, wt, 0, 0)).toBeGreaterThan(0.9);
    expect(weightOf(idx, wt, 1, 1)).toBeGreaterThan(0.9);
    expect(weightOf(idx, wt, 2, 0)).toBeGreaterThan(0.3); // la articulación se reparte
    expect(weightOf(idx, wt, 2, 2)).toBe(0); // el hueso que no deforma no recibe peso
    const r = autoWeights(verts, bones, true);
    expect(r.wt.filter(w => w > 0).length).toBe(3);
    setWeight(idx, wt, 0, 1, 0.5);
    expect(weightOf(idx, wt, 0, 1)).toBeCloseTo(0.5, 3);
    expect(wt.slice(0, 4).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2);
  });
  it('la IK lleva la punta de la cadena al objetivo y dobla hacia el polo', () => {
    const a = new T.Group(), b = new T.Group();
    a.matrixAutoUpdate = b.matrixAutoUpdate = false;
    b.matrix.makeTranslation(0, 1, 0); a.add(b);
    a.updateMatrixWorld(true);
    const target = new T.Vector3(0.8, 1.2, 0), pole = new T.Vector3(0, 1, 2);
    solveIK([a, b], new T.Vector3(0, 1, 0), target, pole);
    const tip = new T.Vector3(0, 1, 0).applyMatrix4(b.matrixWorld);
    expect(tip.distanceTo(target)).toBeLessThan(0.02);
    expect(new T.Vector3().setFromMatrixPosition(b.matrixWorld).z).toBeGreaterThan(0.2);
  });
  it('nombres de huesos, ángulos y horneado de claves', () => {
    expect(mirrorName('Brazo.L')).toBe('Brazo.R');
    expect(mirrorName('LeftArm')).toBe('RightArm');
    expect(mirrorName('Cabeza')).toBeNull();
    expect(boneKey('mixamorig:LeftUpLeg')).toBe('leftupleg');
    expect(unwrapDeg(179, -179)).toBe(181);
    expect(bakeKeys([0, 1, 2], [5, 5, 5], 0.01)).toBeNull();
    const t = [0, 1, 2, 3, 4], k = bakeKeys(t, [0, 1, 2, 3, 0], 0.001)!;
    expect(k.map(x => x.t)).toEqual([0, 3, 4]);
  });
});
describe('Espejo de nombres', () => {
  it('no confunde sílabas con lados', () => {
    expect(mirrorName('Cadera')).toBeNull();
    expect(mirrorName('Hombro.L')).toBe('Hombro.R');
    expect(mirrorName('mano_izq')).toBe('mano_der');
    expect(mirrorName('BrazoIzquierdo')).toBe('BrazoDerecho');
    expect(mirrorName('mixamorig:RightHand')).toBe('mixamorig:LeftHand');
    expect(mirrorName('Leftover')).toBe('Rightover'); // CamelCase: se acepta
  });
});
