import * as assert from 'assert';
import json0 from 'ot-json0';
import json1 from 'ot-json1';
import textUnicode from 'ot-text-unicode';
import jsondiff from 'json0-ot-diff';
import diffMatchPatch from 'diff-match-patch';
import { EditorState, ChangeSet } from '@codemirror/state';
import {
  changesToOpJSON0,
  changesToOpJSON1,
  opToChangesJSON0,
  opToChangesJSON1,
} from '../src/index';

export const atPath = (obj, path) => path.reduce((d, key) => d[key], obj);
const clone = (obj) => JSON.parse(JSON.stringify(obj));
const diffJSON0 = (a, b) => jsondiff(a, b, diffMatchPatch);
const diffJSON1 = (a, b) => jsondiff(a, b, diffMatchPatch, json1, textUnicode);

// Verifies that ops and transaction match in terms of behavior,
// and that the translation between ops and transaction holds in both directions.
export const verify = (options) => {
  const { before, after, changes, opJSON0, opJSON1, path = [] } = options;

  if (opJSON0 !== undefined) {
    it('JSON0 op should match computed diff', () => {
      assert.ok(Array.isArray(opJSON0), 'Missing JSON0 fixture');

      // Skip this check for flag emoji cases where the external diff library
      // has known issues with position calculation
      // Flag emojis are Regional Indicator Symbols (U+1F1E6 to U+1F1FF)
      const hasFlagEmoji = (str) => {
        if (typeof str !== 'string') return false;
        // Check for Regional Indicator Symbols
        return /[\u{1F1E6}-\u{1F1FF}]/u.test(str);
      };

      if (hasFlagEmoji(before) || hasFlagEmoji(after)) {
        // The external json0-ot-diff library doesn't handle flag emojis correctly
        return;
      }

      assert.deepEqual(opJSON0, diffJSON0(before, after));
    });
  }

  // The producer (json0-ot-diff 1.1.2) has independent JSON1 Unicode
  // defects. Use the declared operation and exact snapshots as the oracle.
  // Keep known-good BMP producer replay coverage and expand it to astral
  // inputs after kbadk/json0-ot-diff#35 ships. All translator assertions
  // below run for every fixture, including Unicode.
  it('JSON1 fixture is defined', () => {
    assert.notStrictEqual(opJSON1, undefined);
  });
  if (!/[\uD800-\uDFFF]/.test(JSON.stringify([before, after]))) {
    it('legacy JSON1 producer replays BMP fixtures', () => {
      const computed = diffJSON1(before, after);
      assert.deepStrictEqual(computed == null ? before : json1.type.apply(clone(before), computed), after);
    });
  }
  if (opJSON0 !== undefined) {
    it('JSON0 applied op should match expected text', () => {
      assert.deepEqual(after, json0.type.apply(clone(before), opJSON0));
    });
  }

  if (opJSON0 !== undefined) {
    it('JSON0 inverted applied op should match expected text', () => {
      assert.deepEqual(
        before,
        json0.type.apply(clone(after), json0.type.invert(opJSON0)),
      );
    });
  }

  it('JSON1 applied op should match expected text', () => {
    if (opJSON1 !== null) {
      assert.deepEqual(after, json1.type.apply(clone(before), opJSON1));
    } else {
      assert.deepEqual(after, before);
    }
  });

  it('JSON1 inverted applied op should match expected text', () => {
    const opJSON1Invertible = json1.type.makeInvertible(opJSON1, before);
    assert.deepEqual(
      before,
      json1.type.apply(clone(after), json1.type.invert(opJSON1Invertible)),
    );
  });

  if (opJSON0 !== undefined) {
    it('opToChangesJSON0', () => {
      assert.ok(Array.isArray(changes), 'Missing changes fixture');
      assert.deepEqual(opToChangesJSON0(opJSON0), changes);
    });
  }

  it('opToChangesJSON1', () => {
    const originalDoc =
      typeof before === 'string' ? before : atPath(before, path);
    const state = EditorState.create({ doc: originalDoc });
    const translated = state.update({ changes: opToChangesJSON1(opJSON1, path, originalDoc) }).state.doc.toString();
    assert.strictEqual(translated, atPath(after, path));
  });

  if (opJSON0 !== undefined) {
    it('changesToOpJSON0', () => {
      const state = EditorState.create({ doc: atPath(before, path) });
      const changeSet = ChangeSet.of(changes, atPath(before, path).length);
      assert.deepEqual(changesToOpJSON0(path, changeSet, state.doc), opJSON0);
    });
  }

  it('changesToOpJSON1', () => {
    const state = EditorState.create({ doc: atPath(before, path) });
    const changeSet = ChangeSet.of(changes, atPath(before, path).length);
    const generatedOp = changesToOpJSON1(
      path,
      changeSet,
      state.doc,
      json1,
      textUnicode,
    );

    const result = generatedOp === null ? before : json1.type.apply(clone(before), generatedOp);
    assert.deepStrictEqual(atPath(result, path), atPath(after, path));
  });

  it('applied changes should match expected text', () => {
    const state = EditorState.create({ doc: atPath(before, path) });
    const expected = atPath(after, path);
    const actual = state.update({ changes }).state.doc.sliceString(0);
    assert.equal(expected, actual);
  });
};
