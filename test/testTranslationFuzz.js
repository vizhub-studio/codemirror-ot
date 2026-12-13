import * as assert from 'assert';
import json1 from 'ot-json1';
import textUnicode from 'ot-text-unicode';
import { EditorState, ChangeSet } from '@codemirror/state';
import { changesToOpJSON1, opToChangesJSON1 } from '../src/index';

const tokens = [
  'a',
  'b',
  ' ',
  '\n',
  '\t',
  '😀',
  '😃',
  '𐐷',
  '👩🏽‍💻',
  '🇺🇳',
  'e\u0301',
  'é',
  '中文',
  'العربية',
  '\u200d',
  '\ufe0f',
];
const path = ['files', 'a', 'text'];
const snapshot = (text) => ({
  files: { a: { text }, b: { text: 'untouched 😀' } },
});
const replay = (before, op) => json1.type.apply(snapshot(before), op);
const wire = (op) => JSON.parse(JSON.stringify(op));
const seeds = [0x12345678, 0x73ad42ef, 1779033703, 0xc0ffee];

const runSample = (next) => {
  const token = () => tokens[next(tokens.length)];
  const before = Array.from({ length: next(35) }, token).join('');
  const points = Array.from(before);
  const parts = [],
    cm = [],
    expected = [];
  let cursor = 0;
  // Independent code-point edit generator. Non-overlapping changes refer to
  // the original document. Use string and numeric deletion variants.
  for (let n = next(6); n > 0; n--) {
    const start = cursor + next(points.length - cursor + 1);
    const end = start + next(Math.min(points.length - start, 5) + 1);
    const inserted = next(3) ? token() : '';
    const deleted = points.slice(start, end).join('');
    if (!inserted && !deleted) continue;
    const retain = start - cursor;
    if (retain) parts.push(retain);
    if (inserted) parts.push(inserted);
    if (deleted) parts.push({ d: next(2) ? deleted : end - start });
    expected.push(points.slice(cursor, start).join(''), inserted);
    cm.push({
      from: points.slice(0, start).join('').length,
      to: points.slice(0, end).join('').length,
      insert: inserted,
    });
    cursor = end;
  }
  expected.push(points.slice(cursor).join(''));
  const after = expected.join('');
  try {
    // Adjacent components can have mixed numeric and string deletes. Compose
    // the independently generated edits in evolving coordinates instead of
    // relying on normalization of an arbitrary, noncanonical raw operation.
    let op = null;
    let evolvingOffset = 0;
    for (const part of parts) {
      if (typeof part === 'number') {
        evolvingOffset += part;
      } else if (typeof part === 'string') {
        op = json1.type.compose(
          op,
          json1.editOp(
            path,
            'text-unicode',
            textUnicode.insert(evolvingOffset, part),
          ),
        );
        evolvingOffset += Array.from(part).length;
      } else {
        op = json1.type.compose(
          op,
          json1.editOp(
            path,
            'text-unicode',
            textUnicode.remove(evolvingOffset, part.d),
          ),
        );
      }
    }
    const state = EditorState.create({ doc: before });
    const changes = opToChangesJSON1(wire(op), path, before);
    const boundary = new Set([0]);
    let offset = 0;
    for (const point of points) {
      offset += point.length;
      boundary.add(offset);
    }
    let last = 0;
    for (const change of changes) {
      assert.ok(
        change.from >= last &&
          change.to >= change.from &&
          change.to <= before.length,
      );
      assert.ok(boundary.has(change.from) && boundary.has(change.to));
      last = change.to;
    }
    assert.deepStrictEqual(replay(before, wire(op)), snapshot(after));
    assert.strictEqual(state.update({ changes }).state.doc.toString(), after);
    // Use independently generated CodeMirror changes for the reverse oracle.
    const cmSet = ChangeSet.of(cm, state.doc.length);
    assert.strictEqual(cmSet.apply(state.doc).toString(), after);
    const generated = changesToOpJSON1(
      path,
      cmSet,
      state.doc,
      json1,
      textUnicode,
    );
    assert.deepStrictEqual(replay(before, wire(generated)), snapshot(after));
    assert.strictEqual(
      state
        .update({ changes: opToChangesJSON1(wire(generated), path, before) })
        .state.doc.toString(),
      after,
    );
    if (op) {
      const inverse = json1.type.invert(
        json1.type.makeInvertible(op, snapshot(before)),
      );
      assert.deepStrictEqual(replay(after, wire(inverse)), snapshot(before));
      assert.strictEqual(
        EditorState.create({ doc: after })
          .update({ changes: opToChangesJSON1(wire(inverse), path, after) })
          .state.doc.toString(),
        before,
      );
    }
  } catch (error) {
    throw new Error(
      'before=' +
        JSON.stringify(before) +
        ' expected=' +
        JSON.stringify(after) +
        ' rawParts=' +
        JSON.stringify(parts) +
        ' codeMirrorChanges=' +
        JSON.stringify(cm) +
        ' failure=' +
        error.message,
      { cause: error },
    );
  }
};

export const testTranslationFuzz = () => {
  describe('seeded bidirectional translation properties', () => {
    const requested = Number(process.env.CMOT_FUZZ_CASES || 10000);
    if (
      !Number.isSafeInteger(requested) ||
      requested < 4 ||
      requested > 1000000
    ) {
      throw new Error('CMOT_FUZZ_CASES must be an integer from 4 to 1000000');
    }
    for (const [i, initialSeed] of seeds.entries()) {
      const cases =
        Math.floor(requested / seeds.length) +
        (i < requested % seeds.length ? 1 : 0);
      it('seed ' + initialSeed + ': ' + cases + ' cases', function () {
        this.timeout(0);
        let seed = initialSeed >>> 0;
        const next = (limit) => {
          seed ^= seed << 13;
          seed ^= seed >>> 17;
          seed ^= seed << 5;
          return (seed >>> 0) % limit;
        };
        for (let sample = 0; sample < cases; sample++) {
          const sampleSeed = seed >>> 0;
          try {
            runSample(next);
          } catch (error) {
            throw new Error(
              'seed=' +
                initialSeed +
                ' sample=' +
                sample +
                ' sampleSeed=' +
                sampleSeed,
              { cause: error },
            );
          }
        }
      });
    }
  });
};
