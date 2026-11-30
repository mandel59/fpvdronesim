import * as THREE from 'three';

export interface DroneModel {
  group: THREE.Group;
  props: THREE.Object3D[];
  discs: THREE.Mesh[];
}

/** A simple 5" freestyle quad (body frame: -Z forward). */
export function createDroneModel(arm = 0.08): DroneModel {
  const group = new THREE.Group();
  const carbon = new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.45, metalness: 0.3 });
  const motorMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.3, metalness: 0.8 });
  const accent = new THREE.MeshStandardMaterial({ color: 0xff3366, roughness: 0.5 });
  const propMat = new THREE.MeshStandardMaterial({ color: 0x33ccff, roughness: 0.4, transparent: true, opacity: 0.9 });
  const discMat = new THREE.MeshBasicMaterial({ color: 0x66ddff, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide });

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = group) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };

  // frame
  add(new THREE.BoxGeometry(0.045, 0.006, 0.15), carbon, 0, -0.012, 0);
  add(new THREE.BoxGeometry(0.045, 0.004, 0.12), carbon, 0, 0.022, 0);
  const diag = Math.hypot(arm, arm) * 2 + 0.02;
  for (const s of [1, -1]) {
    const a = add(new THREE.BoxGeometry(0.018, 0.005, diag), carbon, 0, -0.008, 0);
    a.rotation.y = (s * Math.PI) / 4;
  }
  // stack, canopy, battery
  add(new THREE.BoxGeometry(0.035, 0.028, 0.035), new THREE.MeshStandardMaterial({ color: 0x2a6a3a, roughness: 0.6 }), 0, 0.006, 0.01);
  add(new THREE.BoxGeometry(0.036, 0.03, 0.075), new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: 0.6 }), 0, 0.04, 0.005);
  add(new THREE.BoxGeometry(0.03, 0.03, 0.02), accent, 0, 0.008, -0.07);
  add(new THREE.CylinderGeometry(0.007, 0.007, 0.01, 12).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x111111 }), 0, 0.01, -0.082);
  // antenna
  const ant = add(new THREE.CylinderGeometry(0.003, 0.003, 0.06, 6), accent, 0, 0.035, 0.08);
  ant.rotation.x = 0.6;

  const props: THREE.Object3D[] = [];
  const discs: THREE.Mesh[] = [];
  const blade = new THREE.BoxGeometry(0.127, 0.002, 0.012);
  for (const [x, z] of [[arm, arm], [-arm, arm], [arm, -arm], [-arm, -arm]]) {
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.016, 14), motorMat, x, 0.0, z);
    const hub = new THREE.Group();
    hub.position.set(x, 0.012, z);
    const b1 = add(blade, propMat, 0, 0, 0, hub);
    const b2 = add(blade, propMat, 0, 0, 0, hub);
    b2.rotation.y = (Math.PI * 2) / 3;
    const b3 = add(blade, propMat, 0, 0, 0, hub);
    b3.rotation.y = (-Math.PI * 2) / 3;
    b1.castShadow = b2.castShadow = b3.castShadow = false;
    group.add(hub);
    props.push(hub);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.064, 24), discMat.clone());
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(x, 0.012, z);
    group.add(disc);
    discs.push(disc);
  }
  return { group, props, discs };
}
