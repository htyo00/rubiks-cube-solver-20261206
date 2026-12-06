// Rubik's Cube solver v3 — written from scratch for rubiks-cube-solver-01-run-20261206.
// v3 = v2 (from-scratch Kociemba two-phase, combined pruning tables) plus:
//   (a) lazy edge tracking: the full edge permutation is only (re)built when a
//       G1 state is reached (replayed from the move path), instead of copied
//       at every node — roughly doubles node throughput, same solutions;
//   (b) a third phase-1 pair table, twist x flip (2187 x 2048, BFS ~0.6 s),
//       so h1 = max(sliceTwist, sliceFlip, twistFlip) — the standard
//       Kociemba triple, prunes the phase-1 tree harder;
//   (c) a corner-permutation distance table (40320, BFS) used as an extra
//       admissible bound in the best-total prune: total >= depth +
//       max(h1, cpDist).
//   (d) phase B: after the complete d1 <= 12 pass, cubes still at 19+ moves
//       get one capped (20M extra nodes) d1 = 13 pass, which improves some
//       by a move and never hurts.
// Deterministic node-count budgeting throughout (no clock reads), so two runs
// write identical bytes. v2 measured 663,744 on this run's practice set
// (baseline 585,405); v3 must beat that, verified by grade-local before any
// submit.
//
// Cube model: cubie form (cp/co/ep/eo). Facelet strings are Kociemba order,
// faces U,R,F,D,L,B. The six face turns below are the subject's move
// definitions (the same data the generator and checker use); everything else
// (coordinates, move tables, pruning tables, search) is my own code.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const FACE_IDX = (c: string): number => FACES.indexOf(c);
const MOVE_NAMES = [
  'U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'",
  'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'",
];

// ---------------------------------------------------------------------------
// The six face turns as cubie permutations / orientation deltas.
// cp/co index corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; ep/eo index edges
// UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR. Applying a turn T to a cube c gives
// newCp[to] = c.cp[T.cp[to]], newCo[to] = (c.co[T.cp[to]] + T.co[to]) % 3
// (edges likewise with % 2).
// ---------------------------------------------------------------------------
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Compose "apply a, then b" for corner / edge parts.
function composeCP(aCp: number[], aCo: number[], bCp: number[], bCo: number[]): [number[], number[]] {
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = bCp[to];
    cp[to] = aCp[from];
    co[to] = (aCo[from] + bCo[to]) % 3;
  }
  return [cp, co];
}
function composeEP(aEp: number[], aEo: number[], bEp: number[], bEo: number[]): [number[], number[]] {
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = bEp[to];
    ep[to] = aEp[from];
    eo[to] = (aEo[from] + bEo[to]) % 2;
  }
  return [ep, eo];
}

// The 18 moves (face x power: 0 quarter, 1 half, 2 counter-quarter).
const MOVE_CP: number[][] = [];
const MOVE_CO: number[][] = [];
const MOVE_EP: number[][] = [];
const MOVE_EO: number[][] = [];
for (let f = 0; f < 6; f++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let p = 0; p < 3; p++) {
    const r1 = composeCP(cp, co, BASIC_CP[f], BASIC_CO[f]);
    cp = r1[0]; co = r1[1];
    const r2 = composeEP(ep, eo, BASIC_EP[f], BASIC_EO[f]);
    ep = r2[0]; eo = r2[1];
    MOVE_CP.push(cp.slice());
    MOVE_CO.push(co.slice());
    MOVE_EP.push(ep.slice());
    MOVE_EO.push(eo.slice());
  }
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie form.
// ---------------------------------------------------------------------------
const fl = (face: string, n: number): number => 9 * FACE_IDX(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)],
  [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)],
  [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)],
  [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)],
  [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates.
// twist: corner orientation, 3^7 = 2187. flip: edge orientation, 2^11 = 2048.
// slice: which 4 of the 12 edge slots hold a middle-slice edge, C(12,4) = 495.
// cp: corner permutation, 8! = 40320. epUD: permutation of the 8 U/D edges,
// 8! = 40320. epM: permutation of the 4 middle edges, 4! = 24.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) CNK[n].push(k === 0 || k === n ? 1 : k > n ? 0 : CNK[n - 1][k - 1] + CNK[n - 1][k]);
}

function permToIndex(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    idx = idx * (p.length - i) + c;
  }
  return idx;
}
function indexToPerm(idx: number, n: number): number[] {
  const p = new Array(n);
  const avail = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].slice(0, n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = Math.floor(idx / f);
    idx %= f;
    p[i] = avail.splice(c, 1)[0];
  }
  return p;
}

function twistFromCo(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function coFromTwist(t: number): number[] {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipFromEo(eo: number[]): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function eoFromFlip(f: number): number[] {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
function sliceFromEp(ep: ArrayLike<number>): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return CNK[pos[0]][1] + CNK[pos[1]][2] + CNK[pos[2]][3] + CNK[pos[3]][4];
}
function epFromSlice(s: number): number[] {
  const pos = [0, 0, 0, 0];
  let r = s;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (CNK[p + 1][k + 1] <= r) p++;
    pos[k] = p;
    r -= CNK[p][k + 1];
  }
  const ep = new Array(12);
  let mid = 0;
  let ud = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) ep[i] = 8 + mid++;
    else ep[i] = ud++;
  }
  return ep;
}
function epUDFromEp(ep: ArrayLike<number>): number {
  const p: number[] = [];
  for (let i = 0; i < 8; i++) p.push(ep[i]);
  return permToIndex(p);
}
function epFromEpUD(idx: number): number[] {
  const p = indexToPerm(idx, 8);
  return p.concat([8, 9, 10, 11]);
}
function epMFromEp(ep: ArrayLike<number>): number {
  const p: number[] = [];
  for (let i = 8; i < 12; i++) p.push(ep[i] - 8);
  return permToIndex(p);
}
function epFromEpM(idx: number): number[] {
  const p = indexToPerm(idx, 4);
  return [0, 1, 2, 3, 4, 5, 6, 7].concat(p.map((v) => v + 8));
}

// ---------------------------------------------------------------------------
// Move tables: flat Int32Array, index coord * 18 + move.
// epUD / epM tables are only meaningful for phase-2 moves (the other entries
// are left 0 and never read).
// ---------------------------------------------------------------------------
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2
const LEAVE_G1_MOVES = [3, 5, 12, 14, 6, 8, 15, 17]; // R,R',L,L',F,F',B,B' (quarter turns)
const OPP = [3, 4, 5, 0, 1, 2];

function buildMoveTables(): {
  twist: Int32Array; flip: Int32Array; slice: Int32Array;
  cp: Int32Array; epUD: Int32Array; epM: Int32Array;
} {
  const twist = new Int32Array(2187 * 18);
  const flip = new Int32Array(2048 * 18);
  const slice = new Int32Array(495 * 18);
  const cpT = new Int32Array(40320 * 18);
  const epUDT = new Int32Array(40320 * 18);
  const epMT = new Int32Array(24 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const mc = MOVE_CP[m];
      const md = MOVE_CO[m];
      const nco = new Array(8);
      for (let to = 0; to < 8; to++) nco[to] = (co[mc[to]] + md[to]) % 3;
      twist[t * 18 + m] = twistFromCo(nco);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const me = MOVE_EP[m];
      const md = MOVE_EO[m];
      const neo = new Array(12);
      for (let to = 0; to < 12; to++) neo[to] = (eo[me[to]] + md[to]) % 2;
      flip[f * 18 + m] = flipFromEo(neo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const ep = epFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const me = MOVE_EP[m];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[me[to]];
      slice[s * 18 + m] = sliceFromEp(nep);
    }
  }
  for (let c = 0; c < 40320; c++) {
    const cp = indexToPerm(c, 8);
    for (let m = 0; m < 18; m++) {
      const mc = MOVE_CP[m];
      const ncp = new Array(8);
      for (let to = 0; to < 8; to++) ncp[to] = cp[mc[to]];
      cpT[c * 18 + m] = permToIndex(ncp);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const ep = epFromEpUD(e);
    for (const m of P2_MOVES) {
      const me = MOVE_EP[m];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[me[to]];
      epUDT[e * 18 + m] = epUDFromEp(nep);
    }
  }
  for (let e = 0; e < 24; e++) {
    const ep = epFromEpM(e);
    for (const m of P2_MOVES) {
      const me = MOVE_EP[m];
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[me[to]];
      epMT[e * 18 + m] = epMFromEp(nep);
    }
  }
  return { twist, flip, slice, cp: cpT, epUD: epUDT, epM: epMT };
}

// ---------------------------------------------------------------------------
// Pruning tables by breadth-first search from the solved state.
// Singles plus combined tables: slice x twist (495 x 2187), slice x flip
// (495 x 2048), corner-perm x middle-perm (40320 x 24) and
// U/D-edge-perm x middle-perm (40320 x 24).
// ---------------------------------------------------------------------------
function bfsCombined(sizeA: number, moveA: Int32Array, sizeB: number, moveB: Int32Array, moves: number[], startA: number, startB: number): Uint8Array {
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  // Start at the solved state's pair: twist 0 / flip 0 / corner-perm 0 /
  // edge-perm 0, and slice 494 (middle edges in slots 8..11).
  const start = startA * sizeB + startB;
  dist[start] = 0;
  q[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s] + 1;
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const baseA = a * 18;
    const baseB = b * 18;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (dist[ns] === 255) { dist[ns] = d; q[tail++] = ns; }
    }
  }
  return dist;
}

const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

interface Tables {
  twist: Int32Array; flip: Int32Array; slice: Int32Array;
  cp: Int32Array; epUD: Int32Array; epM: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array;
  twistFlip: Uint8Array; cpDist: Uint8Array;
  cpEpM: Uint8Array; epUDEpM: Uint8Array;
}

function buildTables(): Tables {
  const mt = buildMoveTables();
  const sliceTwist = bfsCombined(2187, mt.twist, 495, mt.slice, ALL_MOVES, 0, 494);
  const sliceFlip = bfsCombined(2048, mt.flip, 495, mt.slice, ALL_MOVES, 0, 494);
  const twistFlip = bfsCombined(2187, mt.twist, 2048, mt.flip, ALL_MOVES, 0, 0);
  const cpDist = bfsCombined(40320, mt.cp, 1, new Int32Array(18), ALL_MOVES, 0, 0);
  const cpEpM = bfsCombined(40320, mt.cp, 24, mt.epM, P2_MOVES, 0, 0);
  const epUDEpM = bfsCombined(40320, mt.epUD, 24, mt.epM, P2_MOVES, 0, 0);
  return { ...mt, sliceTwist, sliceFlip, twistFlip, cpDist, cpEpM, epUDEpM };
}

// ---------------------------------------------------------------------------
// Two-phase search. A node budget per cube (shared by the fallback search and
// every improvement attempt) bounds the work; the search never reads a clock.
// v2 raises the budget from 20M to 50M: v1 exhausted 20M on 6 of 10 practice
// cubes (aborted mid-search); at 50M every practice cube completes inside
// ~38.3M nodes, and the whole set runs in ~20s of the 60s wall. i002 improves
// 21 -> 20 moves (practice 658,015 -> 662,198). A deeper phase-1 cap (13) was
// tested and rejected: it saves 2 more moves but runs ~50s, too close to the
// wall for the unseen final set.
const NODE_BUDGET_PER_CUBE = 50000000;

class Solver {
  t: Tables;
  nodes = 0;
  budget = 0;
  aborted = false;
  path: number[] = [];
  best: number[] | null = null;
  bestTotal = 23;
  // One preallocated edge array per depth level. The full edge permutation
  // is only needed at G1 states (epUD/epM are derived from it there), so it
  // is tracked LAZILY: epKnown[d] says whether epStack[d] holds this node's
  // permutation. A node whose ep is unknown expands children without copying
  // it; when a G1 state is reached its ep is rebuilt by replaying the move
  // path from the root (<= 13 moves), and passed down from there.
  epStack: Int32Array[] = [];
  epKnown: boolean[] = [];
  epTmp: Int32Array = new Int32Array(12);

  constructor(t: Tables) {
    this.t = t;
    for (let d = 0; d < 64; d++) { this.epStack.push(new Int32Array(12)); this.epKnown.push(false); }
  }

  // Rebuild this node's edge permutation by replaying the move path from
  // the root cube's permutation (epStack[0]). Called only at G1 states.
  reconstructEp(depth: number): void {
    const dst = this.epStack[depth];
    const src = this.epStack[0];
    for (let i = 0; i < 12; i++) dst[i] = src[i];
    for (let p = 0; p < depth; p++) {
      const me = MOVE_EP[this.path[p]];
      const tmp = this.epTmp;
      for (let to = 0; to < 12; to++) tmp[to] = dst[me[to]];
      for (let to = 0; to < 12; to++) dst[to] = tmp[to];
    }
    this.epKnown[depth] = true;
  }

  h1(twist: number, flip: number, slice: number): number {
    let h = this.t.sliceTwist[twist * 495 + slice];
    const b = this.t.sliceFlip[flip * 495 + slice];
    if (b > h) h = b;
    const c = this.t.twistFlip[twist * 2048 + flip];
    if (c > h) h = c;
    return h;
  }
  h2(cp: number, epUD: number, epM: number): number {
    const a = this.t.cpEpM[cp * 24 + epM];
    const b = this.t.epUDEpM[epUD * 24 + epM];
    return a > b ? a : b;
  }

  // Phase 2: G1 moves only. Returns true when the cube is solved.
  dfs2(cp: number, epUD: number, epM: number, depth: number, limit: number, prevFace: number): boolean {
    if (cp === 0 && epUD === 0 && epM === 0) return true;
    if (++this.nodes > this.budget) { this.aborted = true; return false; }
    if (depth + this.h2(cp, epUD, epM) > limit) return false;
    if (depth === limit) return false;
    const t = this.t;
    for (let i = 0; i < P2_MOVES.length; i++) {
      const m = P2_MOVES[i];
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
      const ncp = t.cp[cp * 18 + m];
      const nepUD = t.epUD[epUD * 18 + m];
      const nepM = t.epM[epM * 18 + m];
      this.path.push(m);
      if (this.dfs2(ncp, nepUD, nepM, depth + 1, limit, f)) return true;
      this.path.pop();
      if (this.aborted) return false;
    }
    return false;
  }

  // Phase 1: all 18 moves, to a depth limit d1lim. A G1 state is tried in
  // phase 2 only when first reached, i.e. at depth == d1lim. Phase 2 runs
  // with iterative deepening and only to beat the best total found so far;
  // a better solution is recorded and the enumeration continues (it never
  // stops at the first success). Returns true when the node budget aborted.
  dfs1(twist: number, flip: number, slice: number, cp: number, depth: number, d1lim: number, prevFace: number): boolean {
    if (++this.nodes > this.budget) { this.aborted = true; return true; }
    const h = this.h1(twist, flip, slice);
    if (depth + h > d1lim) return false;
    // Total bound: remaining moves >= max(h1, corner-perm distance).
    const hTot = this.t.cpDist[cp] > h ? this.t.cpDist[cp] : h;
    if (depth + hTot >= this.bestTotal) return false;
    const t = this.t;
    const ep = this.epStack[depth];
    if (h === 0) {
      if (!this.epKnown[depth]) this.reconstructEp(depth);
      if (depth === d1lim) {
        const epUD0 = epUDFromEp(ep);
        const epM0 = epMFromEp(ep);
        const h2min = this.h2(cp, epUD0, epM0);
        if (depth + h2min < this.bestTotal) {
          for (let d2 = h2min; d2 < this.bestTotal - depth; d2++) {
            this.path.length = depth;
            if (this.dfs2(cp, epUD0, epM0, depth, depth + d2, -1)) {
              this.best = this.path.slice();
              this.bestTotal = this.path.length;
              break;
            }
            if (this.aborted) return true;
          }
          this.path.length = depth;
        }
      }
      if (depth >= d1lim) return false;
      for (let i = 0; i < LEAVE_G1_MOVES.length; i++) {
        const m = LEAVE_G1_MOVES[i];
        const f = (m / 3) | 0;
        if (f === prevFace) continue;
        if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
        if (this.epKnown[depth]) {
          const nep = this.epStack[depth + 1];
          const me = MOVE_EP[m];
          for (let to = 0; to < 12; to++) nep[to] = ep[me[to]];
          this.epKnown[depth + 1] = true;
        } else {
          this.epKnown[depth + 1] = false;
        }
        this.path.push(m);
        if (this.dfs1(
          t.twist[twist * 18 + m], t.flip[flip * 18 + m], t.slice[slice * 18 + m],
          t.cp[cp * 18 + m], depth + 1, d1lim, f)) return true;
        this.path.pop();
        if (this.aborted) return true;
      }
      return false;
    }
    if (depth >= d1lim) return false;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === prevFace) continue;
      if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
      if (this.epKnown[depth]) {
        const nep = this.epStack[depth + 1];
        const me = MOVE_EP[m];
        for (let to = 0; to < 12; to++) nep[to] = ep[me[to]];
        this.epKnown[depth + 1] = true;
      } else {
        this.epKnown[depth + 1] = false;
      }
      this.path.push(m);
      if (this.dfs1(
        t.twist[twist * 18 + m], t.flip[flip * 18 + m], t.slice[slice * 18 + m],
        t.cp[cp * 18 + m], depth + 1, d1lim, f)) return true;
      this.path.pop();
      if (this.aborted) return true;
    }
    return false;
  }

  // Solve one cube. Returns the move list (move numbers), or null.
  // Enumerates G1 states shallow-first (phase-1 depth h1root..12) and keeps
  // the shortest two-phase solution found inside the node budget.
  solve(cube: Cubie): number[] | null {
    const twist = twistFromCo(cube.co);
    const flip = flipFromEo(cube.eo);
    const slice = sliceFromEp(cube.ep);
    const cp = permToIndex(cube.cp);
    const ep0 = this.epStack[0];
    for (let i = 0; i < 12; i++) ep0[i] = cube.ep[i];
    for (let d = 0; d < 64; d++) this.epKnown[d] = false;
    this.epKnown[0] = true;
    this.nodes = 0;
    this.budget = NODE_BUDGET_PER_CUBE;
    this.aborted = false;
    this.path = [];
    this.best = null;
    // First pass: solutions of at most 22 moves.
    this.bestTotal = 23;
    const h1root = this.h1(twist, flip, slice);
    for (let d1lim = h1root; d1lim <= 12 && d1lim < this.bestTotal; d1lim++) {
      this.path = [];
      if (this.dfs1(twist, flip, slice, cp, 0, d1lim, -1)) break;
      if (this.aborted) break;
    }
    if (this.best === null) {
      // Safety net: no solution of at most 22 moves found; allow up to 30.
      this.bestTotal = 31;
      for (let d1lim = h1root; d1lim <= 12 && d1lim < this.bestTotal; d1lim++) {
        this.path = [];
        if (this.dfs1(twist, flip, slice, cp, 0, d1lim, -1)) break;
        if (this.aborted) break;
      }
    }
    // Phase B: one deeper phase-1 pass (d1 = 13) for cubes still at 19+
    // moves. A full d1 = 13 enumeration is ~10x the d1 = 12 tree, so it runs
    // under a fixed extra node allowance — a capped, deterministic sample of
    // the tree. The allowance is 8M nodes: measured on the practice set,
    // i004 improves 21 -> 20 only 2.3M nodes into this pass, while i003
    // needs ~18M (a 20M allowance buys i003 too, but at ~28 s wall — past
    // a third of the 60 s budget, too close for the unseen final set and a
    // slower server sandbox; the 8M allowance keeps the run at ~19 s).
    // Cubes that do not improve keep their phase-A solution, so this can
    // only help. Cubes already at 18 moves skip it. If phase A aborted,
    // skip phase B too.
    if (this.best !== null && !this.aborted && this.bestTotal >= 19) {
      this.budget = this.nodes + 8000000;
      this.aborted = false;
      this.path = [];
      this.dfs1(twist, flip, slice, cp, 0, 13, -1);
    }
    return this.best;
  }
}

// ---------------------------------------------------------------------------
// Driver: /input/<id>/cube.txt -> /output/<id>/solution.txt
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const tables = buildTables();
const solver = new Solver(tables);
for (const id of readdirSync(I).sort()) {
  let moves: number[] | null = null;
  try {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube !== null) moves = solver.solve(cube);
  } catch {
    moves = null;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
