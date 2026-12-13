import { testTranslation } from './testTranslation';
import { testUnicodeTranslation } from './testUnicodeTranslation';
import { testTranslationFuzz } from './testTranslationFuzz';
import { testIntegration } from './testIntegration';

describe('Translation (changesToOp, opToChanges) X (JSON0, JSON1)', () => {
  testTranslation();
  testUnicodeTranslation();
  testTranslationFuzz();
});

describe('Integration (CodeMirror Extension + ShareDB)', () => {
  testIntegration();
});
