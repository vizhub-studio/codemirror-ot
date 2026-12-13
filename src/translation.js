// This module is able to translate from CodeMirror ChangeSet to OT ops
// and back, for both json0 and json1 OT types.
//
// Inspired by https://github.com/yjs/y-codemirror.next/blob/main/src/y-sync.js

import {
  assertEditorText,
  assertOffset,
  unicodePositions,
} from './unicodePositions';

// Converts a CodeMirror ChangeSet to a json0 OT op.
export const changesToOpJSON0 = (path, changeSet, doc) => {
  const op = [];
  let offset = 0; // Used to track the position offset based on previous operations
  changeSet.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const deletedText = doc.sliceString(fromA, toA, '\n');
    const insertedText = inserted.sliceString(0, inserted.length, '\n');
    const p = path.concat([fromA + offset]);

    if (deletedText) {
      op.push({ p, sd: deletedText });
    }

    if (insertedText) {
      op.push({ p, si: insertedText });
    }

    offset += insertedText.length;
    offset -= deletedText.length;
  });

  return op;
};

// Converts a CodeMirror ChangeSet to a json1 OT op.
// Iterate over all changes in the ChangeSet.
// See https://codemirror.net/docs/ref/#state.ChangeSet.iterChanges
// See https://codemirror.net/docs/ref/#state.Text.sliceString
// This was also the approach taken in the YJS CodeMirror integration.
// See https://github.com/yjs/y-codemirror.next/blob/main/src/y-sync.js#L141
export const changesToOpJSON1 = (path, changeSet, doc, json1, textUnicode) => {
  const op = [];
  let lastPos = 0;
  const fullDoc = doc.sliceString(0, doc.length, '\n');

  const positions = unicodePositions(fullDoc);
  if (changeSet.length !== doc.length) {
    throw new RangeError('ChangeSet length does not match original document');
  }
  if (changeSet.empty) return null;

  changeSet.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const codePointFrom = positions.utf16ToCodePoint(fromA);
    const deletedText = doc.sliceString(fromA, toA, '\n');
    const insertedText = inserted.sliceString(0, inserted.length, '\n');

    if (codePointFrom > lastPos) {
      op.push(codePointFrom - lastPos);
    }

    assertEditorText(insertedText);
    if (insertedText.length > 0) {
      op.push(insertedText);
    }
    if (deletedText.length > 0) {
      op.push({ d: deletedText });
    }
    lastPos = positions.utf16ToCodePoint(toA);
  });

  const docCodePointLength = positions.length;
  if (docCodePointLength > lastPos) {
    op.push(docCodePointLength - lastPos);
  }

  if (op.length === 0) {
    return null;
  }

  const normalized = textUnicode.type.normalize(op);
  return normalized.length
    ? json1.editOp(path, 'text-unicode', normalized)
    : null;
};

export const opToChangesJSON0 = (op) => {
  const changes = [];
  let offset = 0; // Used to track the position offset based on previous operations

  for (let i = 0; i < op.length; i++) {
    const component = op[i];
    const originalPosition = component.p[component.p.length - 1];
    const adjustedPosition = originalPosition + offset;

    // String insert
    if (component.si !== undefined) {
      // String replacement
      if (
        i > 0 &&
        op[i - 1].sd !== undefined &&
        JSON.stringify(op[i - 1].p) === JSON.stringify(component.p)
      ) {
        // Modify the previous change to be a replacement instead of an insertion
        if (changes[i - 1]) {
          changes[i - 1].insert = component.si;
        }

        // Undo the offset added by the previous change
        offset -= op[i - 1].sd.length;

        // Adjust the offset based on the length of the inserted string
        // offset += component.si.length;
      } else {
        changes.push({
          from: adjustedPosition,
          to: adjustedPosition,
          insert: component.si,
        });
        // offset += component.si.length; // Adjust offset for inserted string
      }
    }

    // String deletion (not part of a replacement)
    if (
      component.sd !== undefined &&
      (i === 0 || JSON.stringify(op[i - 1].p) !== JSON.stringify(component.p))
    ) {
      changes.push({
        from: adjustedPosition,
        to: adjustedPosition + component.sd.length,
      });
      offset += component.sd.length; // Adjust offset for deleted string
    }
  }
  return changes;
};

import { reconstructOp } from './fileOp';

// Converts a json1 OT op to a CodeMirror ChangeSet.
export const opToChangesJSON1 = (op, path, originalDoc = null) => {
  // Support the historically documented two-argument root-text form.
  if (typeof path === 'string') {
    originalDoc = path;
    path = [];
  }
  path = path ?? [];
  op = reconstructOp(op, path);
  if (!op) return [];
  const changes = [];

  // Check if this is a move operation
  // Move ops have form: [prefix..., [dest_key, {d: ...}], [src_key, {p: ...}]]
  if (op.length >= 2) {
    const secondLast = op[op.length - 2]; // destination
    const last = op[op.length - 1]; // source

    if (
      Array.isArray(secondLast) &&
      Array.isArray(last) &&
      secondLast.length === 2 &&
      last.length === 2 &&
      typeof secondLast[1] === 'object' &&
      secondLast[1].d !== undefined &&
      typeof last[1] === 'object' &&
      last[1].p !== undefined
    ) {
      // It's a move operation - the document at this path is being moved away
      // So we need to delete all content from this editor
      changes.push({ from: 0, to: originalDoc ? originalDoc.length : 0 });
      return changes;
    }
  }

  // The op for a text document is of the form [...path, textOp].
  // The textOp is the last element.
  const component = op[op.length - 1];

  if (typeof component === 'object' && component !== null) {
    const { es, r, i, p } = component;
    if (es !== undefined) {
      if (!Array.isArray(es))
        throw new TypeError('Expected text operation array');
      // A supplied empty string is a real document, not the legacy no-text
      // fallback. Without text, only ASCII coordinates can be inferred.
      const positions =
        originalDoc == null ? null : unicodePositions(originalDoc);
      const toUtf16 = (offset) => {
        assertOffset(offset);
        return positions ? positions.codePointToUtf16(offset) : offset;
      };
      let position = 0;
      let groupStart = null;
      let inserted = '';
      const flush = () => {
        if (groupStart === null) return;
        const from = toUtf16(groupStart);
        const to = toUtf16(position);
        if (from !== to || inserted.length) {
          changes.push(
            inserted.length ? { from, to, insert: inserted } : { from, to },
          );
        }
        groupStart = null;
        inserted = '';
      };
      for (const part of es) {
        if (typeof part === 'number') {
          assertOffset(part);
          if (part === 0) continue;
          flush();
          position += part;
          toUtf16(position);
        } else if (typeof part === 'string') {
          assertEditorText(part);
          if (groupStart === null) groupStart = position;
          inserted += part;
        } else if (part && typeof part === 'object' && part.d !== undefined) {
          if (groupStart === null) groupStart = position;
          const deleted = part.d;
          let count;
          if (typeof deleted === 'string') {
            assertEditorText(deleted);
            count = Array.from(deleted).length;
          } else {
            assertOffset(deleted);
            count = deleted;
          }
          const from = toUtf16(position);
          const to = toUtf16(position + count);
          if (
            positions &&
            typeof deleted === 'string' &&
            originalDoc.slice(from, to) !== deleted
          ) {
            throw new RangeError(
              'Deleted text does not match original document',
            );
          }
          position += count;
        } else {
          throw new TypeError('Invalid text operation component');
        }
      }
      flush();
    } else if (r !== undefined && i !== undefined) {
      // Replacement of a text value. Structural operations are handled by
      // the integration layer; preserve the existing replacement behavior.
      if (typeof i === 'string') assertEditorText(i);
      changes.push({
        from: 0,
        to: originalDoc ? originalDoc.length : 0,
        insert: i,
      });
    } else if (r !== undefined) {
      // Deletion
      changes.push({ from: 0, to: originalDoc ? originalDoc.length : 0 });
    } else if (p !== undefined) {
      // Move (path remove)
      changes.push({ from: 0, to: originalDoc ? originalDoc.length : 0 });
    }
  }
  return changes;
};
