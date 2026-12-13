import { testSynchronizationEvents } from './testSynchronizationEvents';
import { testTranslation } from './testTranslation';
import { testUnicodeTranslation } from './testUnicodeTranslation';
import { testTranslationFuzz } from './testTranslationFuzz';
import { testCollaboration } from './testCollaboration';
import { testIntegration } from './testIntegration';

describe('Translation (changesToOp, opToChanges) X (JSON0, JSON1)', () => {
  testTranslation();
  testUnicodeTranslation();
  testTranslationFuzz();
});

describe('Integration (CodeMirror Extension + ShareDB)', () => {
  testIntegration();
  testCollaboration();
});

describe('Synchronization events', () => testSynchronizationEvents());
