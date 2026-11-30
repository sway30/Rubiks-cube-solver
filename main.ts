// Entry point: reads /input/<id>/cube.txt and writes /output/<id>/solution.txt for i001..i010.
// Placeholder until the solver lands.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  readFileSync(join(I, id, 'cube.txt'), 'utf8');
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), '\n');
}
