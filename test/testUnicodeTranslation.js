import * as assert from 'assert';
import json1 from 'ot-json1';
import textUnicode from 'ot-text-unicode';
import { EditorState, ChangeSet } from '@codemirror/state';
import { opToChangesJSON1, changesToOpJSON1 } from '../src/index';
import { unicodePositions } from '../src/unicodePositions';

const path = ['files', 'a', 'text'];
const snapshot = (text) => ({
  files: { a: { text }, b: { text: 'untouched 😀' } },
});
const textAt = (doc) => doc.files.a.text;
const opAt = (parts) =>
  json1.editOp(path, 'text-unicode', textUnicode.type.normalize(parts));
const stateOf = (doc) => EditorState.create({ doc });
const replay = (before, op) => textAt(json1.type.apply(snapshot(before), op));
const cmApply = (before, changes) =>
  stateOf(before).update({ changes }).state.doc.toString();

export const testUnicodeTranslation = () => {
  describe('strict Unicode coordinate translation', () => {
    it('maps every boundary and rejects surrogate interiors', () => {
      for (const text of [
        '',
        'abc',
        'a😀bc',
        '😀😃𐐷',
        '👩🏽‍💻🇺🇳e\u0301',
        'a\n中文',
      ]) {
        const points = Array.from(text);
        const index = unicodePositions(text);
        let utf16 = 0;
        assert.strictEqual(index.length, points.length);
        for (let i = 0; i <= points.length; i++) {
          assert.strictEqual(index.codePointToUtf16(i), utf16);
          assert.strictEqual(index.utf16ToCodePoint(utf16), i);
          if (points[i]?.length === 2) {
            assert.throws(() => index.utf16ToCodePoint(utf16 + 1), RangeError);
          }
          utf16 += points[i]?.length ?? 0;
        }
        for (const bad of [
          -1,
          0.5,
          NaN,
          Infinity,
          Number.MAX_SAFE_INTEGER + 1,
        ]) {
          assert.throws(() => index.utf16ToCodePoint(bad), RangeError);
          assert.throws(() => index.codePointToUtf16(bad), RangeError);
        }
        assert.throws(
          () => index.codePointToUtf16(points.length + 1),
          RangeError,
        );
        assert.throws(
          () => index.utf16ToCodePoint(text.length + 1),
          RangeError,
        );
      }
    });
    it('deletes after an astral character with string and numeric deletes', () => {
      for (const d of ['a', 1]) {
        const op = opAt([1, { d }]);
        assert.deepStrictEqual(opToChangesJSON1(op, path, '😀abc'), [
          { from: 2, to: 3 },
        ]);
        assert.strictEqual(
          cmApply('😀abc', opToChangesJSON1(op, path, '😀abc')),
          '😀bc',
        );
      }
      assert.deepStrictEqual(
        opToChangesJSON1(opAt([{ d: 1 }]), path, '😀abc'),
        [{ from: 0, to: 2 }],
      );
    });
    it('rejects the reported 1612-character deletion against a stale 47-character editor', () => {
      const op = opAt([{ d: 1612 }]);
      assert.strictEqual(replay('x'.repeat(1612), op), '');
      assert.throws(
        () => opToChangesJSON1(op, path, 'y'.repeat(47)),
        RangeError,
      );
    });
    it('rejects out-of-range retains and deletions, including an empty original', () => {
      for (const parts of [
        [4, '!'],
        [2, { d: 2 }],
        ['X', { d: 4 }],
        [{ d: 'z' }],
        [-1, 'x'],
        [0.5, 'x'],
        [{ d: -1 }],
        [{ d: 0.5 }],
        [{ d: true }],
        [Infinity, 'x'],
      ]) {
        assert.throws(
          () => opToChangesJSON1([...path, { es: parts }], path, '😀ab'),
          RangeError,
        );
      }
      for (const parts of [[1, '!'], [{ d: 1 }], ['X', { d: 'x' }]]) {
        assert.throws(
          () => opToChangesJSON1([...path, { es: parts }], path, ''),
          RangeError,
        );
      }
      assert.deepStrictEqual(opToChangesJSON1(opAt(['😀']), path, ''), [
        { from: 0, to: 0, insert: '😀' },
      ]);
      assert.throws(
        () => opToChangesJSON1([...path, { es: [null] }], path, ''),
        TypeError,
      );
    });
    it('retains the legacy ASCII-only omitted-document and two-argument root forms', () => {
      const op = [{ es: [1, { d: 2 }] }];
      assert.deepStrictEqual(opToChangesJSON1(op, []), [{ from: 1, to: 3 }]);
      assert.deepStrictEqual(opToChangesJSON1(op, '😀ab'), [
        { from: 2, to: 4 },
      ]);
    });
    it('rejects unpaired surrogates and raw CR/CRLF rather than silently normalizing', () => {
      for (const text of ['\uD800', '\uDC00', 'a\r\nb', 'a\rb']) {
        assert.throws(() => unicodePositions(text), RangeError);
        assert.throws(
          () => opToChangesJSON1([...path, { es: [text] }], path, ''),
          RangeError,
        );
        assert.throws(
          () => opToChangesJSON1(opAt(['!']), path, text),
          RangeError,
        );
      }
      const state = stateOf('😀abc');
      for (const change of [
        { from: 1, to: 2 },
        { from: 1, insert: 'x' },
        { from: 0, insert: '\uD800' },
      ]) {
        assert.throws(
          () =>
            changesToOpJSON1(
              path,
              ChangeSet.of(change, state.doc.length),
              state.doc,
              json1,
              textUnicode,
            ),
          RangeError,
        );
      }
      assert.throws(
        () =>
          changesToOpJSON1(
            path,
            ChangeSet.of([], 1),
            state.doc,
            json1,
            textUnicode,
          ),
        RangeError,
      );
    });
    it('returns null for a nonempty document no-op', () => {
      const state = stateOf('😀abc');
      assert.strictEqual(
        changesToOpJSON1(
          path,
          ChangeSet.of([], state.doc.length),
          state.doc,
          json1,
          textUnicode,
        ),
        null,
      );
    });
    it('coalesces adjacent inserts and deletes into an original-coordinate replacement', () => {
      const changes = opToChangesJSON1(
        [...path, { es: [1, 'X', { d: '😀' }, 'Y', { d: 'b' }, 1, '!'] }],
        path,
        'a😀bc',
      );
      assert.deepStrictEqual(changes, [
        { from: 1, to: 4, insert: 'XY' },
        { from: 5, to: 5, insert: '!' },
      ]);
      assert.strictEqual(cmApply('a😀bc', changes), 'aXYc!');
    });
    // Synthetic fixtures exercise the same character classes as the
    // producer regression corpus in kbadk/json0-ot-diff#35, but do not use it
    // to generate the operation. Enumerate code-point-aligned edits.
    for (const before of [
      '',
      'abcdef',
      '😀abc',
      'a😀b😃c',
      '👩🏽‍💻 code',
      '🇺🇳 / 🇺🇸',
      'e\u0301 café',
      '中文 العربية 𐐷',
      'a\n😀\nb\n',
      '∑∞',
      '👨‍👩‍👧‍👦',
      'a\tb',
    ]) {
      it('round-trips every range in ' + JSON.stringify(before), () => {
        const points = Array.from(before);
        for (let start = 0; start <= points.length; start++) {
          for (let end = start; end <= points.length; end++) {
            for (const inserted of ['', 'Z', '😃', '🇬🇧', '\n']) {
              const deleted = points.slice(start, end).join('');
              const expected =
                points.slice(0, start).join('') +
                inserted +
                points.slice(end).join('');
              const from = points.slice(0, start).join('').length;
              const to = from + deleted.length;
              const state = stateOf(before);
              const changes = ChangeSet.of(
                { from, to, insert: inserted },
                state.doc.length,
              );
              const generated = changesToOpJSON1(
                path,
                changes,
                state.doc,
                json1,
                textUnicode,
              );
              assert.strictEqual(replay(before, generated), expected);
              if (!deleted && !inserted) continue;
              for (const d of [deleted, end - start]) {
                const parts = [];
                if (start) parts.push(start);
                if (inserted) parts.push(inserted);
                if (deleted) parts.push({ d });
                const op = opAt(parts);
                assert.strictEqual(replay(before, op), expected);
                assert.strictEqual(
                  cmApply(before, opToChangesJSON1(op, path, before)),
                  expected,
                );
              }
            }
          }
        }
      });
    }
    it('preserves both independent concurrent edits around a supplementary character', () => {
      const before = 'left😀right';
      const a = opAt([4, '😃', { d: '😀' }]);
      const b = opAt([7, '!']);
      const aAfterB = json1.type.transform(a, b, 'left');
      const bAfterA = json1.type.transform(b, a, 'right');
      const left = replay(before, a);
      const right = replay(before, b);
      const expected = 'left😃ri!ght';
      assert.strictEqual(replay(left, bAfterA), expected);
      assert.strictEqual(replay(right, aAfterB), expected);
      assert.strictEqual(
        cmApply(left, opToChangesJSON1(bAfterA, path, left)),
        expected,
      );
      assert.strictEqual(
        cmApply(right, opToChangesJSON1(aAfterB, path, right)),
        expected,
      );
    });
    it('handles distant edits after long Unicode prefixes and a large ASCII document', () => {
      for (const before of [
        '😀'.repeat(10000) + 'abcd',
        'x'.repeat(1000000) + 'abcd',
      ]) {
        const points = Array.from(before);
        const op = opAt([points.length - 4, 'X', { d: 'a' }, 2, { d: 1 }]);
        const expected = before.slice(0, -4) + 'Xbc';
        assert.strictEqual(
          cmApply(before, opToChangesJSON1(op, path, before)),
          expected,
        );
        assert.strictEqual(replay(before, op), expected);
      }
    });
  });
};
