import * as assert from 'assert';
import { EventEmitter } from 'events';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import json1 from 'ot-json1';
import textUnicode from 'ot-text-unicode';
import { json1Sync } from '../src/index';

const path = ['files', 'a', 'text'];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const make = (canonical, initial = canonical, callback) => {
  const events = [];
  const doc = new EventEmitter();
  doc.version = 1;
  doc.data = { files: { a: { text: canonical } } };
  const submitted = [];
  doc.submitOp = (op, options, done) => {
    submitted.push(op);
    doc.data = json1.type.apply(doc.data, op);
    doc.emit('op', op, options.source);
    done?.();
  };
  const view = new EditorView({ state: EditorState.create({
    doc: initial,
    extensions: [json1Sync({ shareDBDoc: doc, path, json1, textUnicode,
      onSynchronizationEvent: event => { events.push(event); callback?.(event); },
    })],
  }) });
  const remote = (op, snapshot) => {
    doc.data = snapshot ?? json1.type.apply(doc.data, op);
    doc.emit('op', op, false);
  };
  return { view, doc, events, submitted, remote };
};
const kinds = env => env.events.map(event => event.kind);

export const testSynchronizationEvents = () => {
  describe('privacy-safe synchronization diagnostics', () => {
    it('reports stale initialization and successful reconciliation without content', async () => {
      const e = make('canonical secret', 'stale secret');
      try {
        await tick();
        assert.deepStrictEqual(kinds(e), ['initialization_mismatch', 'recovery_succeeded']);
        assert.strictEqual(e.view.state.doc.toString(), 'canonical secret');
        assert.deepStrictEqual(e.events[0], { kind: 'initialization_mismatch', documentLength: 12, snapshotLength: 16 });
        assert.ok(!JSON.stringify(e.events).includes('secret'));
        assert.strictEqual(e.submitted.length, 0);
      } finally { e.view.destroy(); }
    });
    it('reports invalid translated ranges once and recovers the 47/1612 case', async () => {
      const e = make('x'.repeat(1612), 'y'.repeat(47));
      try {
        const op = json1.editOp(path, 'text-unicode', textUnicode.remove(0, 1612));
        e.remote(op);
        e.doc.emit('op', op, false);
        await tick();
        assert.strictEqual(kinds(e).filter(k => k === 'invalid_change_range').length, 1);
        assert.ok(kinds(e).includes('recovery_succeeded'));
        assert.strictEqual(e.view.state.doc.toString(), '');
        assert.strictEqual(e.submitted.length, 0);
        e.view.dispatch({ changes: { from: 0, insert: 'later' } });
        assert.strictEqual(e.doc.data.files.a.text, 'later');
      } finally { e.view.destroy(); }
    });
    it('does not emit on ordinary edits; reports a silent in-range mismatch', async () => {
      const e = make('abc');
      try {
        await tick();
        e.remote(json1.editOp(path, 'text-unicode', textUnicode.insert(3, '!')));
        assert.deepStrictEqual(e.events, []);
        e.remote(json1.editOp(path, 'text-unicode', textUnicode.insert(0, 'X')), { files: { a: { text: 'different' } } });
        assert.deepStrictEqual(kinds(e), ['snapshot_mismatch', 'recovery_succeeded']);
        assert.strictEqual(e.view.state.doc.toString(), 'different');
        assert.strictEqual(e.submitted.length, 0);
      } finally { e.view.destroy(); }
    });
    it('notifies each declined stale local edit and preserves canonical data', async () => {
      const e = make('canonical', 'stale');
      try {
        e.view.dispatch({ changes: { from: 0, insert: 'first' } });
        e.view.dispatch({ changes: { from: 0, insert: 'second' } });
        assert.strictEqual(kinds(e).filter(k => k === 'stale_local_edit').length, 2);
        await tick();
        assert.strictEqual(e.view.state.doc.toString(), 'canonical');
        assert.strictEqual(e.submitted.length, 0);
      } finally { e.view.destroy(); }
    });
    it('reports rejected submissions without raw error and isolates a throwing observer', async () => {
      const e = make('abc', 'abc', () => { throw Error('observer secret'); });
      try {
        await tick();
        e.doc.submitOp = (_op, _options, done) => done(Error('submission secret'));
        e.view.dispatch({ changes: { from: 0, insert: 'X' } });
        await tick();
        assert.deepStrictEqual(kinds(e), ['submission_rejected', 'recovery_succeeded']);
        assert.strictEqual(e.view.state.doc.toString(), 'abc');
        assert.ok(!JSON.stringify(e.events).includes('secret'));
      } finally { e.view.destroy(); }
    });
    it('reports a missing bound path, not an editable empty file recovery', async () => {
      const e = make('abc');
      try {
        await tick();
        e.doc.data = { files: {} };
        e.doc.emit('del');
        await tick();
        assert.deepStrictEqual(kinds(e), ['missing_text_path', 'recovery_failed']);
        assert.strictEqual(e.events[0].snapshotLength, null);
        e.view.dispatch({ changes: { from: 0, insert: 'do not resurrect' } });
        await tick();
        assert.strictEqual(e.submitted.length, 0);
        assert.deepStrictEqual(e.doc.data, { files: {} });
      } finally { e.view.destroy(); }
    });
    it('reports malformed snapshots and permits recovery on later valid load', async () => {
      const e = make('abc');
      try {
        await tick();
        e.doc.data.files.a.text = 'bad\r\n';
        e.doc.emit('load');
        await tick();
        assert.ok(kinds(e).includes('recovery_failed'));
        e.doc.data.files.a.text = 'good';
        e.doc.emit('load');
        await tick();
        assert.strictEqual(e.view.state.doc.toString(), 'good');
      } finally { e.view.destroy(); }
    });
    it('cancels queued reporting after destruction and removes listeners', async () => {
      const e = make('abc', 'stale');
      e.view.destroy();
      const length = e.events.length;
      e.doc.emit('load');
      await tick();
      assert.strictEqual(e.events.length, length);
      for (const event of ['op', 'load', 'create', 'del']) assert.strictEqual(e.doc.listenerCount(event), 0);
    });
  });
};
