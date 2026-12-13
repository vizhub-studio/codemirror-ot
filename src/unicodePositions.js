// CodeMirror uses UTF-16 offsets; text-unicode uses Unicode code points.
// LF is the shared coordinate space: CodeMirror's default Text representation
// normalizes CRLF and lone CR. Reject raw CR rather than silently changing it.
export const assertEditorText = (text) => {
  if (typeof text !== 'string') throw new TypeError('Expected text string');
  if (text.includes('\r')) {
    throw new RangeError('JSON1 translation requires LF-normalized text');
  }
  // Reject unpaired surrogates, which cannot be safely round-tripped through
  // the Unicode OT subtype / transport.
  if (/[\uD800-\uDFFF]/u.test(text)) {
    throw new RangeError('Unpaired UTF-16 surrogate');
  }
};

export const assertOffset = (offset, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > max) {
    throw new RangeError('Invalid text offset: ' + offset);
  }
};

// Build one index per translation. BMP-only text needs no index. For text
// with astral characters, retain only their positions, not one entry per
// character. Binary searches map either coordinate system in O(log n).
export const unicodePositions = (text) => {
  assertEditorText(text);
  const astral = [];
  const pairs = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;
  let match;
  while ((match = pairs.exec(text)) !== null) astral.push(match.index);
  const countBefore = (offset, codePoints) => {
    let lo = 0;
    let hi = astral.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      const position = astral[mid] - (codePoints ? mid : 0);
      if (position < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const length = text.length - astral.length;
  return {
    length,
    utf16ToCodePoint(offset) {
      assertOffset(offset, text.length);
      const count = countBefore(offset, false);
      if (count && astral[count - 1] + 1 === offset) {
        throw new RangeError(
          'UTF-16 offset splits a surrogate pair: ' + offset,
        );
      }
      return offset - count;
    },
    codePointToUtf16(offset) {
      assertOffset(offset, length);
      return offset + countBefore(offset, true);
    },
  };
};
