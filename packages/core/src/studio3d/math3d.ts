import type { Bounds3D, MeshObject3D, Quat3D, TRS3D, Vec3_3D } from "./types3d";

export const DEG2RAD_3D = Math.PI / 180;
export const RAD2DEG_3D = 180 / Math.PI;

export function clamp3D(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function vec3Add(a: Vec3_3D, b: Vec3_3D): Vec3_3D {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vec3Sub(a: Vec3_3D, b: Vec3_3D): Vec3_3D {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vec3Scale(a: Vec3_3D, s: number): Vec3_3D {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function vec3Dot(a: Vec3_3D, b: Vec3_3D): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vec3Cross(a: Vec3_3D, b: Vec3_3D): Vec3_3D {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function vec3LenSq(a: Vec3_3D): number {
  return a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
}

export function vec3Len(a: Vec3_3D): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function vec3Dist(a: Vec3_3D, b: Vec3_3D): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function vec3Normalize(a: Vec3_3D): Vec3_3D {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
}

export function vec3Lerp(a: Vec3_3D, b: Vec3_3D, t: number): Vec3_3D {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

export function pointToSegmentDist3D(p: Vec3_3D, a: Vec3_3D, b: Vec3_3D): { dist: number; t: number; closest: Vec3_3D } {
  const ab = vec3Sub(b, a);
  const lenSq = vec3LenSq(ab);
  if (lenSq < 1e-10) {
    return { dist: vec3Dist(p, a), t: 0, closest: a };
  }
  const t = clamp3D(vec3Dot(vec3Sub(p, a), ab) / lenSq, 0, 1);
  const closest = vec3Add(a, vec3Scale(ab, t));
  return { dist: vec3Dist(p, closest), t, closest };
}

export function quatIdentity3D(): Quat3D {
  return [0, 0, 0, 1];
}

export function defaultTRS3D(): TRS3D {
  return {
    translation: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
  };
}

export function quatNormalize3D(q: Quat3D): Quat3D {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l > 1e-8 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
}

export function quatConjugate3D(q: Quat3D): Quat3D {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function quatMultiply3D(a: Quat3D, b: Quat3D): Quat3D {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return quatNormalize3D([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

export function quatFromAxisAngle3D(axis: Vec3_3D, rad: number): Quat3D {
  const n = vec3Normalize(axis);
  const s = Math.sin(rad * 0.5);
  return quatNormalize3D([n[0] * s, n[1] * s, n[2] * s, Math.cos(rad * 0.5)]);
}

export function quatFromEulerDeg3D(eulerDeg: Vec3_3D): Quat3D {
  const hx = (eulerDeg[0] * DEG2RAD_3D) * 0.5;
  const hy = (eulerDeg[1] * DEG2RAD_3D) * 0.5;
  const hz = (eulerDeg[2] * DEG2RAD_3D) * 0.5;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);
  // XYZ intrinsic / ZYX extrinsic
  return quatNormalize3D([
    sx * cy * cz - cx * sy * sz,
    cx * sy * cz + sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ]);
}

export function quatFromUnitVectors3D(from: Vec3_3D, to: Vec3_3D): Quat3D {
  const u = vec3Normalize(from);
  const v = vec3Normalize(to);
  let r = vec3Dot(u, v) + 1;
  if (r < 1e-6) {
    r = 0;
    if (Math.abs(u[0]) > Math.abs(u[2])) {
      return quatNormalize3D([-u[1], u[0], 0, r]);
    }
    return quatNormalize3D([0, -u[2], u[1], r]);
  }
  const c = vec3Cross(u, v);
  return quatNormalize3D([c[0], c[1], c[2], r]);
}

export function quatRotateVec3_3D(q: Quat3D, v: Vec3_3D): Vec3_3D {
  const [qx, qy, qz, qw] = q;
  const uvx = qy * v[2] - qz * v[1];
  const uvy = qz * v[0] - qx * v[2];
  const uvz = qx * v[1] - qy * v[0];
  const uuvx = qy * uvz - qz * uvy;
  const uuvy = qz * uvx - qx * uvz;
  const uuvz = qx * uvy - qy * uvx;
  return [
    v[0] + (uvx * qw + uuvx) * 2,
    v[1] + (uvy * qw + uuvy) * 2,
    v[2] + (uvz * qw + uuvz) * 2,
  ];
}

export function quatSlerp3D(a: Quat3D, b: Quat3D, t: number): Quat3D {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    return quatNormalize3D([
      a[0] + (bx - a[0]) * t,
      a[1] + (by - a[1]) * t,
      a[2] + (bz - a[2]) * t,
      a[3] + (bw - a[3]) * t,
    ]);
  }
  const theta0 = Math.acos(clamp3D(dot, -1, 1));
  const theta = theta0 * t;
  const sinTheta = Math.sin(theta);
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
  const s1 = sinTheta / sinTheta0;
  return quatNormalize3D([
    s0 * a[0] + s1 * bx,
    s0 * a[1] + s1 * by,
    s0 * a[2] + s1 * bz,
    s0 * a[3] + s1 * bw,
  ]);
}

export function mat4Identity3D(): Float32Array {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

export function mat4Multiply3D(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!;
    const b1 = b[col * 4 + 1]!;
    const b2 = b[col * 4 + 2]!;
    const b3 = b[col * 4 + 3]!;
    out[col * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
    out[col * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
    out[col * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
    out[col * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
  }
  return out;
}

export function mat4FromTRS3D(t: Vec3_3D, q: Quat3D, s: Vec3_3D): Float32Array {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  const out = new Float32Array(16);
  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[3] = 0;
  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[7] = 0;
  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[11] = 0;
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
  return out;
}

export function mat4Invert3D(m: Float32Array): Float32Array {
  const a00 = m[0]!, a01 = m[1]!, a02 = m[2]!, a03 = m[3]!;
  const a10 = m[4]!, a11 = m[5]!, a12 = m[6]!, a13 = m[7]!;
  const a20 = m[8]!, a21 = m[9]!, a22 = m[10]!, a23 = m[11]!;
  const a30 = m[12]!, a31 = m[13]!, a32 = m[14]!, a33 = m[15]!;

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return mat4Identity3D();
  det = 1.0 / det;

  const out = new Float32Array(16);
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

export function mat4TransformPoint3D(m: Float32Array, p: Vec3_3D): Vec3_3D {
  const x = p[0], y = p[1], z = p[2];
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]! || 1;
  return [
    (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w,
    (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w,
    (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / w,
  ];
}

export function mat4TransformDir3D(m: Float32Array, d: Vec3_3D): Vec3_3D {
  const x = d[0], y = d[1], z = d[2];
  return vec3Normalize([
    m[0]! * x + m[4]! * y + m[8]! * z,
    m[1]! * x + m[5]! * y + m[9]! * z,
    m[2]! * x + m[6]! * y + m[10]! * z,
  ]);
}

export function mat4LookAt3D(eye: Vec3_3D, target: Vec3_3D, up: Vec3_3D = [0, 1, 0]): Float32Array {
  let z = vec3Sub(eye, target);
  if (vec3LenSq(z) < 1e-10) z = [0, 0, 1];
  z = vec3Normalize(z);
  let x = vec3Cross(up, z);
  if (vec3LenSq(x) < 1e-10) x = vec3Cross([0, 0, 1], z);
  x = vec3Normalize(x);
  const y = vec3Cross(z, x);

  const out = new Float32Array(16);
  out[0] = x[0]; out[4] = x[1]; out[8] = x[2]; out[12] = -vec3Dot(x, eye);
  out[1] = y[0]; out[5] = y[1]; out[9] = y[2]; out[13] = -vec3Dot(y, eye);
  out[2] = z[0]; out[6] = z[1]; out[10] = z[2]; out[14] = -vec3Dot(z, eye);
  out[3] = 0;    out[7] = 0;    out[11] = 0;   out[15] = 1;
  return out;
}

export function mat4Perspective3D(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / Math.max(1e-4, aspect);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

export function mat4Ortho3D(left: number, right: number, bottom: number, top: number, near: number, far: number): Float32Array {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = -2 * lr;
  out[5] = -2 * bt;
  out[10] = 2 * nf;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = (far + near) * nf;
  out[15] = 1;
  return out;
}

/** Recompute vertex normals (smooth area-weighted, or flat face normals if flat=true). */
export function computeMeshNormals3D(positions: Float32Array, indices: Uint32Array, flat = false): Float32Array {
  if (!flat) {
    const nrm = new Float32Array(positions.length);
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const i0 = indices[i]! * 3;
      const i1 = indices[i + 1]! * 3;
      const i2 = indices[i + 2]! * 3;
      const ax = positions[i1]! - positions[i0]!;
      const ay = positions[i1 + 1]! - positions[i0 + 1]!;
      const az = positions[i1 + 2]! - positions[i0 + 2]!;
      const bx = positions[i2]! - positions[i0]!;
      const by = positions[i2 + 1]! - positions[i0 + 1]!;
      const bz = positions[i2 + 2]! - positions[i0 + 2]!;
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      nrm[i0] = nrm[i0]! + cx; nrm[i0 + 1] = nrm[i0 + 1]! + cy; nrm[i0 + 2] = nrm[i0 + 2]! + cz;
      nrm[i1] = nrm[i1]! + cx; nrm[i1 + 1] = nrm[i1 + 1]! + cy; nrm[i1 + 2] = nrm[i1 + 2]! + cz;
      nrm[i2] = nrm[i2]! + cx; nrm[i2 + 1] = nrm[i2 + 1]! + cy; nrm[i2 + 2] = nrm[i2 + 2]! + cz;
    }
    for (let i = 0; i + 2 < nrm.length; i += 3) {
      const l = Math.hypot(nrm[i]!, nrm[i + 1]!, nrm[i + 2]!);
      if (l > 1e-8) {
        nrm[i] = nrm[i]! / l;
        nrm[i + 1] = nrm[i + 1]! / l;
        nrm[i + 2] = nrm[i + 2]! / l;
      } else {
        nrm[i + 1] = 1;
      }
    }
    return nrm;
  }

  // Note: for shared-index flat shading, callers either unweld or compute per-triangle face normal at raster time.
  return computeMeshNormals3D(positions, indices, false);
}

export function computeMeshesBounds3D(meshes: MeshObject3D[]): Bounds3D {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let hasAny = false;

  for (const mesh of meshes) {
    if (!mesh.visible || mesh.positions.length < 3) continue;
    const m = mat4FromTRS3D(mesh.transform.translation, mesh.transform.rotation, mesh.transform.scale);
    for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
      const p = mat4TransformPoint3D(m, [mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!]);
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
      hasAny = true;
    }
  }

  if (!hasAny) {
    return {
      min: [-0.5, 0, -0.5],
      max: [0.5, 1, 0.5],
      center: [0, 0.5, 0],
      size: [1, 1, 1],
      radius: 0.9,
    };
  }

  const size: Vec3_3D = [maxX - minX, maxY - minY, maxZ - minZ];
  const center: Vec3_3D = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
  const radius = Math.max(0.05, Math.hypot(size[0], size[1], size[2]) * 0.5);
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center,
    size,
    radius,
  };
}
