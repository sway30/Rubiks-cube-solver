// Two-phase Rubik's Cube solver for make.fun's rubiks-cube-solver-01.
//
// The cube model is derived from geometry at startup: every sticker slot has a 3D position and an outward
// normal, a face turn is a -90 degree rotation of the layer whose position dots the face normal with 1, and
// the 18 move permutations follow from that. Two-phase coordinates (corner/edge orientation, UD-slice
// combination, corner and edge permutation, slice permutation) are read off the sticker state; their move
// tables and the pruning tables used by the iterative-deepening searches are built once, before solving.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

// ---------------------------------------------------------------- cube geometry

const SLOT_POS = [];
const SLOT_NRM = [];
for (let f = 0; f < 6; f++) {
  const n = NORMALS[f];
  for (let k = 0; k < 9; k++) {
    const r = (k / 3) | 0;
    const c = k % 3;
    let p;
    if (f === 0) p = [c - 1, 1, r - 1]; // U: back row first
    else if (f === 1) p = [1, 1 - r, 1 - c]; // R
    else if (f === 2) p = [c - 1, 1 - r, 1]; // F
    else if (f === 3) p = [c - 1, -1, 1 - r]; // D
    else if (f === 4) p = [-1, 1 - r, c - 1]; // L
    else p = [1 - c, 1 - r, -1]; // B
    SLOT_POS.push(p);
    SLOT_NRM.push(n);
  }
}

// -90 degrees about the (unit, axis aligned) normal n, by the right-hand rule: clockwise as seen from outside.
function rotVec(v, n) {
  const d = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  const cx = n[1] * v[2] - n[2] * v[1];
  const cy = n[2] * v[0] - n[0] * v[2];
  const cz = n[0] * v[1] - n[1] * v[0];
  return [n[0] * d - cx, n[1] * d - cy, n[2] * d - cz];
}

const pKey = (p, q) =>
  (((p[0] + 1) * 9 + (p[1] + 1) * 3 + (p[2] + 1)) * 27) + ((q[0] + 1) * 9 + (q[1] + 1) * 3 + (q[2] + 1));

const slotLookup = new Map();
for (let i = 0; i < 54; i++) slotLookup.set(pKey(SLOT_POS[i], SLOT_NRM[i]), i);

const MOVE_PERMS = []; // 18 permutations: perm[i] is where slot i goes, U U2 U' R R2 R' ...
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) {
  const n = NORMALS[f];
  for (let t = 1; t <= 3; t++) {
    const perm = new Uint8Array(54);
    for (let i = 0; i < 54; i++) perm[i] = i;
    for (let i = 0; i < 54; i++) {
      const p = SLOT_POS[i];
      if (p[0] * n[0] + p[1] * n[1] + p[2] * n[2] !== 1) continue;
      let pp = p;
      let qq = SLOT_NRM[i];
      for (let k = 0; k < t; k++) {
        pp = rotVec(pp, n);
        qq = rotVec(qq, n);
      }
      perm[i] = slotLookup.get(pKey(pp, qq));
    }
    MOVE_PERMS.push(perm);
    MOVE_NAMES.push(FACES[f] + ['', '2', "'"][t - 1]);
  }
}

const SOLVED = new Uint8Array(54);
for (let i = 0; i < 54; i++) SOLVED[i] = (i / 9) | 0;

// ---------------------------------------------------------------- coordinates

const axisOfSlot = (i) => {
  const n = SLOT_NRM[i];
  return n[0] !== 0 ? 0 : n[1] !== 0 ? 1 : 2;
};

const CORNER_POS = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EDGE_POS = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

const slotsAt = (p) => {
  const list = [];
  for (let i = 0; i < 54; i++) {
    const q = SLOT_POS[i];
    if (q[0] === p[0] && q[1] === p[1] && q[2] === p[2]) list.push(i);
  }
  return list;
};

// Corner slots in the order y-slot, x-slot, z-slot: corner orientation is the index of the slot holding the
// U or D colour, so 0 means the corner is oriented.
const AXIS_RANK = [1, 0, 2];
const CORNER_SLOTS = CORNER_POS.map((p) => slotsAt(p).sort((a, b) => AXIS_RANK[axisOfSlot(a)] - AXIS_RANK[axisOfSlot(b)]));
const EDGE_SLOTS = EDGE_POS.map(slotsAt);

// Edge orientation: the reference slot of an edge position is its U/D slot in the U/D layer and its F/B slot
// in the middle layer; the edge is oriented when that slot holds a U/D (resp. F/B) colour.
const EDGE_REF = [];
const EDGE_REF_UD = [];
for (let i = 0; i < 12; i++) {
  const slots = EDGE_SLOTS[i];
  if (EDGE_POS[i][1] !== 0) {
    EDGE_REF.push(slots[axisOfSlot(slots[0]) === 1 ? 0 : 1]);
    EDGE_REF_UD.push(1);
  } else {
    EDGE_REF.push(slots[axisOfSlot(slots[0]) === 2 ? 0 : 1]);
    EDGE_REF_UD.push(0);
  }
}

const code3 = (a, b, c) => {
  let x = a, y = b, z = c, t;
  if (x > y) { t = x; x = y; y = t; }
  if (y > z) { t = y; y = z; z = t; }
  if (x > y) { t = x; x = y; y = t; }
  return x * 36 + y * 6 + z;
};
const code2 = (a, b) => (a < b ? a * 6 + b : b * 6 + a);

const CORNER_CODE = new Int8Array(216).fill(-1);
const EDGE_CODE = new Int8Array(36).fill(-1);
for (let i = 0; i < 8; i++) {
  const s = CORNER_SLOTS[i];
  CORNER_CODE[code3(SOLVED[s[0]], SOLVED[s[1]], SOLVED[s[2]])] = i;
}
for (let i = 0; i < 12; i++) {
  const s = EDGE_SLOTS[i];
  EDGE_CODE[code2(SOLVED[s[0]], SOLVED[s[1]])] = i;
}

// Seven corner twists index the 2187 corner-orientation states (the eighth is pinned by the twist sum; the
// representatives build asserts the map is a bijection). Edge flips are indexed on all twelve stickers: two
// flipped edges are only determined up to an even sum, so eleven digits collide and the full pattern is used.
function coCoord(st) {
  let v = 0;
  for (let i = 0; i < 7; i++) {
    const s = CORNER_SLOTS[i];
    const c0 = st[s[0]];
    const c1 = st[s[1]];
    v = v * 3 + ((c0 === 0 || c0 === 3) ? 0 : (c1 === 0 || c1 === 3) ? 1 : 2);
  }
  return v;
}

// An edge is oriented when the cubie's own reference colour - its U or D colour if it has one, else its F or B
// colour - sits on the position's reference facelet (the U/D facelet in the U/D layer, the F/B one in the middle
// layer). Reading it cubie-wise is what makes the twelve digits a closed coordinate: asking only whether the
// reference facelet carries a U/D colour would forget the flip of a U/D edge standing in the middle layer, and
// the tracked flips would drift away from the cube.
function eoDigit(st, i) {
  const slots = EDGE_SLOTS[i];
  const r = EDGE_REF[i];
  const c1 = st[r];
  const c2 = st[slots[0] === r ? slots[1] : slots[0]];
  let ref;
  if (c1 === 0 || c1 === 3) ref = c1;
  else if (c2 === 0 || c2 === 3) ref = c2;
  else ref = (c1 === 2 || c1 === 5) ? c1 : c2;
  return c1 === ref ? 0 : 1;
}

function eoCoord(st) {
  let v = 0;
  for (let i = 0; i < 12; i++) v = v * 2 + eoDigit(st, i);
  return v;
}

const SLICE_IDX = new Int16Array(4096).fill(-1);
{
  const masks = [];
  for (let m = 0; m < 4096; m++) {
    let b = m, c = 0;
    while (b) { c += b & 1; b >>= 1; }
    if (c === 4) masks.push(m);
  }
  const solvedRank = masks.indexOf(0xf00);
  for (let i = 0; i < masks.length; i++) SLICE_IDX[masks[i]] = (i - solvedRank + 495) % 495;
}

function sliceCoord(st) {
  let m = 0;
  for (let i = 0; i < 12; i++) {
    const s = EDGE_SLOTS[i];
    if (EDGE_CODE[code2(st[s[0]], st[s[1]])] >= 8) m |= 1 << i;
  }
  return SLICE_IDX[m];
}

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const tmpP = new Int8Array(8);

function permRankOf(p, n) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}

function cpCoord(st) {
  for (let i = 0; i < 8; i++) {
    const s = CORNER_SLOTS[i];
    tmpP[i] = CORNER_CODE[code3(st[s[0]], st[s[1]], st[s[2]])];
  }
  return permRankOf(tmpP, 8);
}

function epCoord(st) {
  for (let i = 0; i < 8; i++) {
    const s = EDGE_SLOTS[i];
    tmpP[i] = EDGE_CODE[code2(st[s[0]], st[s[1]])];
  }
  return permRankOf(tmpP, 8);
}

function spCoord(st) {
  for (let i = 0; i < 4; i++) {
    const s = EDGE_SLOTS[8 + i];
    tmpP[i] = EDGE_CODE[code2(st[s[0]], st[s[1]])] - 8;
  }
  return permRankOf(tmpP, 4);
}

// ---------------------------------------------------------------- tables

const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2
const P2PERMS = P2MOVES.map((m) => MOVE_PERMS[m]);
const P2FACES = P2MOVES.map((m) => (m / 3) | 0);

function representatives(count, coordFn, perms) {
  const reps = new Uint8Array(count * 54);
  const seen = new Uint8Array(count);
  const order = new Int32Array(count);
  reps.set(SOLVED, 0);
  seen[0] = 1;
  order[0] = 0;
  let n = 1;
  const scratch = new Uint8Array(54);
  for (let qi = 0; qi < n; qi++) {
    const base = order[qi] * 54;
    for (let mi = 0; mi < perms.length; mi++) {
      const perm = perms[mi];
      for (let i = 0; i < 54; i++) scratch[perm[i]] = reps[base + i];
      const c = coordFn(scratch);
      if (!seen[c]) {
        seen[c] = 1;
        order[n++] = c;
        reps.set(scratch, c * 54);
      }
    }
  }
  if (n > count) throw new Error('coordinate index out of range: ' + n + '/' + count);
  return reps;
}

function moveTable(count, perms, coordFn, reps) {
  const t = new Uint16Array(count * perms.length);
  const scratch = new Uint8Array(54);
  for (let c = 0; c < count; c++) {
    const base = c * 54;
    for (let mi = 0; mi < perms.length; mi++) {
      const perm = perms[mi];
      for (let i = 0; i < 54; i++) scratch[perm[i]] = reps[base + i];
      t[c * perms.length + mi] = coordFn(scratch);
    }
  }
  return t;
}

function pruneTable(sizeA, sizeB, moveA, moveB, nMoves) {
  const N = sizeA * sizeB;
  const dist = new Int8Array(N).fill(-1);
  const queue = new Int32Array(N);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const idx = queue[head++];
    const a = (idx / sizeB) | 0;
    const b = idx - a * sizeB;
    const d = dist[idx] + 1;
    const ab = a * nMoves;
    const bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ni = moveA[ab + m] * sizeB + moveB[bb + m];
      if (dist[ni] < 0) {
        dist[ni] = d;
        queue[tail++] = ni;
      }
    }
  }
  return dist;
}

let CO_MOVE, EO_MOVE, SL_MOVE, P1A, P1B, CP_MOVE, EP_MOVE, SP_MOVE, P2A, P2B;

// Phase-one heuristic: the larger of the corner-orientation x slice and edge-orientation x slice distances.
// Both are lower bounds on the moves phase one still needs.
function h1(co, eo, sl) {
  const a = P1A[co * 495 + sl];
  const b = P1B[eo * 495 + sl];
  return a > b ? a : b;
}

function buildTables() {
  let reps = representatives(2187, coCoord, MOVE_PERMS);
  CO_MOVE = moveTable(2187, MOVE_PERMS, coCoord, reps);
  reps = representatives(4096, eoCoord, MOVE_PERMS);
  EO_MOVE = moveTable(4096, MOVE_PERMS, eoCoord, reps);
  reps = representatives(495, sliceCoord, MOVE_PERMS);
  SL_MOVE = moveTable(495, MOVE_PERMS, sliceCoord, reps);
  P1A = pruneTable(2187, 495, CO_MOVE, SL_MOVE, 18);
  P1B = pruneTable(4096, 495, EO_MOVE, SL_MOVE, 18);

  reps = representatives(40320, cpCoord, P2PERMS);
  CP_MOVE = moveTable(40320, P2PERMS, cpCoord, reps);
  reps = representatives(40320, epCoord, P2PERMS);
  EP_MOVE = moveTable(40320, P2PERMS, epCoord, reps);
  reps = representatives(24, spCoord, P2PERMS);
  SP_MOVE = moveTable(24, P2PERMS, spCoord, reps);
  P2A = pruneTable(40320, 24, CP_MOVE, SP_MOVE, 10);
  P2B = pruneTable(40320, 24, EP_MOVE, SP_MOVE, 10);
}

// ---------------------------------------------------------------- search

const P1MAX = 12;
let p1Offset = 0;
const path = new Int32Array(40);
let solution = null;
let nodeCap = Infinity;
let nodes = 0;
let aborted = false;
const STACK = [];
for (let i = 0; i < 40; i++) STACK.push(new Uint8Array(54));

// The wall is budgeted by work, never by the clock: two executions must answer byte for byte the same.
function outOfBudget() {
  if (++nodes > nodeCap) aborted = true;
  return aborted;
}

function dfs2(cp, ep, sp, depth, limit, lastFace) {
  if (outOfBudget()) return false;
  if (cp === 0 && ep === 0 && sp === 0) {
    solution = Array.from(path.subarray(0, depth));
    return true;
  }
  if (depth >= limit) return false;
  if (Math.max(P2A[cp * 24 + sp], P2B[ep * 24 + sp]) > limit - depth) return false;
  for (let k = 0; k < 10; k++) {
    const f = P2FACES[k];
    if (f === lastFace) continue;
    const ncp = CP_MOVE[cp * 10 + k];
    const nep = EP_MOVE[ep * 10 + k];
    const nsp = SP_MOVE[sp * 10 + k];
    if (Math.max(P2A[ncp * 24 + nsp], P2B[nep * 24 + nsp]) > limit - depth - 1) continue;
    path[depth] = P2MOVES[k];
    if (dfs2(ncp, nep, nsp, depth + 1, limit, f)) return true;
    if (aborted) return false;
  }
  return false;
}

// Phase one, to a fixed depth d1Limit: every node whose orientation/slice coordinates are solved hands over to
// phase two, whose bound is the total limit less the moves spent so far.
function dfs1(st, depth, d1Limit, totalLimit, lastFace, co, eo, sl) {
  if (outOfBudget()) return false;
  if (co === 0 && eo === 0 && sl === 0) {
    const prevFace = depth > 0 ? (path[depth - 1] / 3) | 0 : -1;
    const cp = cpCoord(st);
    const ep = epCoord(st);
    const sp = spCoord(st);
    const h2 = Math.max(P2A[cp * 24 + sp], P2B[ep * 24 + sp]);
    // Phase two is deepened from its own lower bound, so this phase-one branch yields its shortest finish
    // rather than the first one the bound allows.
    for (let p2 = h2; p2 <= totalLimit - depth; p2++) {
      if (dfs2(cp, ep, sp, depth, depth + p2, prevFace)) return true;
      if (aborted) return false;
    }
  }
  if (depth >= d1Limit) return false;
  if (h1(co, eo, sl) > d1Limit - depth) return false;
  const next = STACK[depth + 1];
  // The move order is rotated per attempt (see solveCube): same tree, different traversal, still deterministic.
  for (let i = 0; i < 18; i++) {
    const mi = (i + p1Offset) % 18;
    const f = (mi / 3) | 0;
    if (f === lastFace) continue;
    const nco = CO_MOVE[co * 18 + mi];
    const neo = EO_MOVE[eo * 18 + mi];
    const nsl = SL_MOVE[sl * 18 + mi];
    if (h1(nco, neo, nsl) > d1Limit - depth - 1) continue;
    const perm = MOVE_PERMS[mi];
    for (let i = 0; i < 54; i++) next[perm[i]] = st[i];
    path[depth] = mi;
    if (dfs1(next, depth + 1, d1Limit, totalLimit, f, nco, neo, nsl)) return true;
    if (aborted) return false;
  }
  return false;
}

// Any solution of at most `limit` moves: phase one deepens from 0 to 12, so shallow phase-one solutions are
// exhausted before a single deep branch is entered.
function search(st, limit, cap, offset) {
  p1Offset = offset ?? 0;
  aborted = false;
  nodes = 0;
  nodeCap = cap;
  solution = null;
  const co = coCoord(st);
  const eo = eoCoord(st);
  const sl = sliceCoord(st);
  const maxD1 = Math.min(P1MAX, limit);
  for (let d1 = 0; d1 <= maxD1; d1++) {
    if (dfs1(st, 0, d1, limit, -1, co, eo, sl)) return solution;
    if (aborted) break;
  }
  return null;
}

// Nodes are the budget: a fixed count per cube, identical on every machine and every execution, so the two
// runs of an entry answer byte for byte the same. A first pass takes any solution of at most 21 moves, a
// second one of at most 22, then one attempt per shorter length keeps whatever was found.
const NODE_BUDGET = 2000000;
const FIRST_CAP = 400000;
const IMPROVE_CAP = 600000;
const LAST_CAP = 200000000;

function solveCube(st, budget) {
  let best = search(st, 21, Math.min(budget, FIRST_CAP), 0);
  budget -= nodes;
  if (!best && budget > 0) {
    best = search(st, 22, budget, 0);
    budget -= nodes;
  }
  if (!best) return search(st, 22, LAST_CAP, 0);
  // Shorten: one attempt per length below the best so far, each under a rotated move order, until the budget
  // is spent or a length finds nothing in any order.
  while (best.length > 11 && budget > 0) {
    let improved = null;
    for (const offset of [0, 3, 6, 9, 12, 15]) {
      if (budget <= 0) break;
      const r = search(st, best.length - 1, Math.min(budget, IMPROVE_CAP), offset);
      budget -= nodes;
      if (r) { improved = r; break; }
    }
    if (!improved) break;
    best = improved;
  }
  return best;
}

// ---------------------------------------------------------------- main

const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();

const ids = readdirSync(IN).sort();
for (const id of ids) {
  const text = readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim();
  const st = new Uint8Array(54);
  for (let i = 0; i < 54; i++) {
    const c = FACES.indexOf(text[i]);
    if (c < 0) throw new Error(id + ': bad facelet ' + JSON.stringify(text[i]));
    st[i] = c;
  }
  const sol = solveCube(st, NODE_BUDGET);
  if (!sol) throw new Error(id + ': no solution found');
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), sol.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
