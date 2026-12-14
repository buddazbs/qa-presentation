// В GLB все здания с одним материалом склеены в крупную сетку. Обычная
// проверка Three.js видит её целиком даже из узкой шахты. Оставляем один
// вызов отрисовки на материал, но собираем индексы только видимых кварталов.
import * as THREE from '../3d/vendor/three.module.js';

export function partitionCityMesh(mesh) {
  const geo = mesh.geometry;
  const { index } = geo;
  if (!index || geo.groups.length || mesh.isInstancedMesh || Array.isArray(mesh.material)) return null;
  const isScreen = mesh.material.name.startsWith('M_Video_');
  if (!isScreen && index.count < 6000) return null;

  // Геометрия города статична. getX/Y/Z учитывают нормализацию координат
  // meshopt, а matrixWorld — масштаб и сдвиг узла из Blender.
  const positions = geo.attributes.position;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const cells = new Map();
  const size = isScreen ? 4 : 16;
  const cell = (x, y, z) => Math.floor((x + y + z) / (3 * size));
  for (let i = 0; i < index.count; i += 3) {
    const ia = index.array[i], ib = index.array[i + 1], ic = index.array[i + 2];
    a.fromBufferAttribute(positions, ia).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(positions, ib).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(positions, ic).applyMatrix4(mesh.matrixWorld);
    const key = cell(a.x, b.x, c.x) + 1024 * (cell(a.y, b.y, c.y) + 1024 * cell(a.z, b.z, c.z));
    let block = cells.get(key);
    if (!block) {
      block = { bounds: new THREE.Box3(), data: [], visible: false };
      cells.set(key, block);
    }
    // Границы по всем вершинам, в том числе у длинных мостов между ячейками.
    block.bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c);
    block.data.push(ia, ib, ic);
  }

  const blocks = [...cells.values()];
  for (const block of blocks) block.data = new index.array.constructor(block.data);
  // У GLB буферы могут совместно использоваться несколькими примитивами.
  const output = new THREE.BufferAttribute(new index.array.constructor(index.count), 1);
  geo.setIndex(output.setUsage(THREE.DynamicDrawUsage));
  geo.setDrawRange(0, 0);
  mesh.visible = false;
  return compact(blocks, output, count => {
    mesh.visible = count > 0;
    geo.setDrawRange(0, count);
  });
}

// Статические болты, панели и раскосы вытянуты на всю высоту башни.
// У каждого экземпляра своя рамка, общая матрица группы единичная.
export function partitionColumnMesh(mesh) {
  const output = mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const source = output.array.slice();
  const matrix = new THREE.Matrix4();
  mesh.geometry.computeBoundingBox();
  mesh.frustumCulled = false;
  const blocks = Array.from({ length: mesh.count }, (_, i) => {
    mesh.getMatrixAt(i, matrix);
    const bounds = mesh.geometry.boundingBox.clone().applyMatrix4(matrix);
    return { bounds, data: source.subarray(i * 16, (i + 1) * 16), visible: false };
  });
  mesh.count = 0;
  return compact(blocks, output, count => { mesh.count = count / 16; });
}

// Перезаписываем буфер лишь при изменении набора видимых блоков.
function compact(blocks, output, setCount) {
  return frustum => {
    let changed = false;
    for (const block of blocks) {
      const visible = frustum.intersectsBox(block.bounds);
      if (visible !== block.visible) { block.visible = visible; changed = true; }
    }
    if (!changed) return;
    let count = 0;
    for (const block of blocks) {
      if (!block.visible) continue;
      output.array.set(block.data, count);
      count += block.data.length;
    }
    setCount(count);
    if (!count) return;
    output.clearUpdateRanges();
    output.addUpdateRange(0, count);
    output.needsUpdate = true;
  };
}
