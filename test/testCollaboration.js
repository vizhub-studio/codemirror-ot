import * as assert from 'assert';
import ShareDB from 'sharedb';
import json1 from 'ot-json1';
import textUnicode from 'ot-text-unicode';
import { EditorState, EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo, redo, isolateHistory } from '@codemirror/commands';
import { json1Sync } from '../src/index';

const path = ['files', 'a', 'text'];
const call = (obj, method, ...args) =>
  new Promise((resolve, reject) =>
    obj[method](...args, (error) => (error ? reject(error) : resolve())),
  );
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const text = (doc) => doc.data.files.a.text;
const edit = (view, changes) =>
  view.dispatch({ changes, annotations: isolateHistory.of('full') });
const makeView = (doc, extra = []) =>
  new EditorView({
    state: EditorState.create({
      doc: text(doc),
      extensions: [
        history(),
        EditorState.allowMultipleSelections.of(true),
        json1Sync({ shareDBDoc: doc, path, json1, textUnicode }),
        ...extra,
      ],
    }),
  });
const withClients = async (count, run, initial = 'Hello 😀 World') => {
  const backend = new ShareDB();
  const connections = Array.from({ length: count + 1 }, () =>
    backend.connect(),
  );
  const docs = connections.map((c) => c.get('test', 'collab'));
  const views = [];
  try {
    await call(
      docs[0],
      'create',
      { files: { a: { text: initial }, b: { text: 'untouched' } } },
      json1.type.uri,
    );
    await Promise.all(docs.map((d) => call(d, 'subscribe')));
    for (const doc of docs.slice(1)) views.push(makeView(doc));
    const settle = async () => {
      await Promise.all(docs.map((d) => call(d, 'whenNothingPending')));
      // Wait for subscriber delivery, not merely submit acknowledgement.
      const snapshot = await new Promise((resolve, reject) =>
        backend.db.getSnapshot('test', 'collab', null, {}, (err, data) =>
          err ? reject(err) : resolve(data),
        ),
      );
      for (
        let attempt = 0;
        attempt < 100 && docs.some((d) => d.version !== snapshot.v);
        attempt++
      )
        await tick();
      for (const [i, doc] of docs.entries()) {
        assert.strictEqual(doc.version, snapshot.v);
        assert.deepStrictEqual(doc.data, snapshot.data);
        assert.strictEqual(doc.data.files.b.text, 'untouched');
        if (i) {
          assert.strictEqual(views[i - 1].state.doc.toString(), text(doc));
          for (const range of views[i - 1].state.selection.ranges) {
            assert.ok(range.from >= 0 && range.to <= text(doc).length);
          }
        }
      }
    };
    await run({ views, docs: docs.slice(1), settle, backend });
  } finally {
    for (const view of views) view.destroy();
    for (const connection of connections) connection.close();
    await call(backend, 'close');
  }
};

export const testCollaboration = () => {
  describe('native history and real ShareDB clients', () => {
    it('undoes and redoes local edits without removing remote edits', async () => {
      await withClients(
        2,
        async ({ views: [a, b], settle }) => {
          edit(a, { from: 5, insert: ' World' });
          await settle();
          edit(b, { from: 0, insert: 'Say ' });
          await settle();
          assert.strictEqual(a.state.doc.toString(), 'Say Hello World');
          assert.ok(undo(a));
          await settle();
          assert.strictEqual(b.state.doc.toString(), 'Say Hello');
          edit(b, { from: 0, insert: '!' });
          await settle();
          assert.ok(redo(a));
          await settle();
          assert.strictEqual(b.state.doc.toString(), '!Say Hello World');
        },
        'Hello',
      );
    });
    it('remote-only edits do not enter history, and selections map', async () => {
      await withClients(
        2,
        async ({ views: [a, b], settle }) => {
          a.dispatch({
            selection: EditorSelection.create(
              [EditorSelection.range(5, 2), EditorSelection.cursor(8)],
              0,
            ),
          });
          edit(b, { from: 0, insert: '😀' });
          await settle();
          assert.strictEqual(a.state.selection.main.anchor, 7);
          assert.strictEqual(a.state.selection.main.head, 4);
          assert.strictEqual(a.state.selection.ranges[1].head, 10);
          assert.strictEqual(undo(a), false);
          edit(b, { from: 2, to: 6 });
          await settle();
          assert.strictEqual(a.state.selection.main.head, 2);
        },
        '0123456789',
      );
    });
    it('separate views of one ShareDB doc receive each other’s operations', async () => {
      await withClients(
        2,
        async ({ views: [a, b], docs, settle }) => {
          const twin = makeView(docs[0]);
          try {
            edit(a, { from: 0, insert: 'x' });
            await settle();
            assert.strictEqual(
              twin.state.doc.toString(),
              a.state.doc.toString(),
            );
            edit(twin, { from: 0, insert: 'x' });
            await settle();
            assert.strictEqual(b.state.doc.toString(), 'xxHello');
            assert.ok(undo(a));
            await settle();
            assert.strictEqual(twin.state.doc.toString(), 'xHello');
          } finally {
            twin.destroy();
          }
        },
        'Hello',
      );
    });
    it('rebases concurrent same-position inserts and preserves remote text on undo', async () => {
      await withClients(
        2,
        async ({ views: [a, b], settle }) => {
          edit(a, { from: 1, insert: 'A' });
          edit(b, { from: 1, insert: 'B' });
          await settle();
          assert.match(a.state.doc.toString(), /^x(AB|BA)y$/);
          assert.ok(undo(a));
          await settle();
          assert.strictEqual(b.state.doc.toString(), 'xBy');
        },
        'xy',
      );
    });
    it('preserves remote insertions inside locally inserted text when undoing', async () => {
      await withClients(
        2,
        async ({ views: [a, b], settle }) => {
          edit(a, { from: 1, insert: 'abcd' });
          await settle();
          edit(b, { from: 3, insert: 'REMOTE' });
          await settle();
          assert.strictEqual(a.state.doc.toString(), 'xabREMOTEcdy');
          assert.ok(undo(a));
          await settle();
          assert.strictEqual(b.state.doc.toString(), 'xREMOTEy');
        },
        'xy',
      );
    });
    it('transforms pending edits while the originating client is paused', async () => {
      await withClients(
        2,
        async ({ views: [a, b], docs, settle }) => {
          docs[0].pause();
          try {
            edit(a, { from: 1, insert: '😀' });
            edit(a, { from: 3, insert: 'A' });
            edit(b, { from: 0, insert: 'B' });
            await call(docs[1], 'whenNothingPending');
            for (
              let i = 0;
              i < 100 && !a.state.doc.toString().startsWith('B');
              i++
            )
              await tick();
            assert.strictEqual(a.state.doc.toString(), 'Bx😀Ay');
          } finally {
            docs[0].resume();
          }
          await settle();
          assert.strictEqual(b.state.doc.toString(), 'Bx😀Ay');
          assert.ok(undo(a));
          await settle();
          assert.strictEqual(b.state.doc.toString(), 'Bx😀y');
        },
        'xy',
      );
    });
    it('keeps queued offline edits when reconnecting to the backend', async () => {
      await withClients(
        2,
        async ({ views: [a, b], docs, backend, settle }) => {
          const connection = docs[0].connection;
          connection.close();
          for (let i = 0; i < 100 && connection.canSend; i++) await tick();
          assert.strictEqual(connection.canSend, false);
          edit(a, { from: 1, insert: '😀' });
          edit(b, { from: 0, insert: 'B' });
          await call(docs[1], 'whenNothingPending');
          backend.connect(connection);
          for (let i = 0; i < 100 && !connection.canSend; i++) await tick();
          assert.strictEqual(connection.canSend, true);
          await settle();
          assert.strictEqual(a.state.doc.toString(), 'Bx😀y');
          assert.ok(undo(a));
          await settle();
          assert.strictEqual(b.state.doc.toString(), 'Bxy');
        },
        'xy',
      );
    });
    it('remote transactions are not blocked by local change filters', async () => {
      await withClients(
        2,
        async ({ views: [a, b], docs, settle }) => {
          const readonly = makeView(docs[0], [
            EditorState.changeFilter.of(() => false),
          ]);
          try {
            edit(b, { from: 0, insert: '!' });
            await settle();
            assert.strictEqual(readonly.state.doc.toString(), '!Hello');
            edit(readonly, { from: 0, insert: 'blocked' });
            assert.strictEqual(readonly.state.doc.toString(), '!Hello');
            assert.strictEqual(a.state.doc.toString(), '!Hello');
          } finally {
            readonly.destroy();
          }
        },
        'Hello',
      );
    });
    it('recovers from synchronous submission failure and accepts subsequent edits', async () => {
      await withClients(
        2,
        async ({ views: [a, b], docs, settle }) => {
          const submit = docs[0].submitOp;
          docs[0].submitOp = () => {
            throw Error('injected submission failure');
          };
          try {
            edit(a, { from: 0, insert: 'rejected' });
            await tick();
            assert.strictEqual(a.state.doc.toString(), 'Hello');
            assert.strictEqual(b.state.doc.toString(), 'Hello');
          } finally {
            docs[0].submitOp = submit;
          }
          edit(a, { from: 0, insert: '!' });
          await settle();
          assert.strictEqual(b.state.doc.toString(), '!Hello');
          assert.ok(undo(a));
          await settle();
          assert.strictEqual(b.state.doc.toString(), 'Hello');
        },
        'Hello',
      );
    });
    it('recovers from a server-rejected operation without poisoning later changes', async () => {
      await withClients(
        2,
        async ({ views: [a, b], docs, backend, settle }) => {
          let reject = true;
          backend.use('submit', (_request, next) => {
            if (reject) {
              reject = false;
              next(new Error('injected rejection'));
            } else next();
          });
          edit(a, { from: 0, insert: 'rejected' });
          await call(docs[0], 'whenNothingPending');
          await settle();
          assert.strictEqual(a.state.doc.toString(), 'Hello');
          edit(b, { from: 0, insert: '!' });
          await settle();
          edit(a, { from: 6, insert: '?' });
          await settle();
          assert.strictEqual(b.state.doc.toString(), '!Hello?');
        },
        'Hello',
      );
    });
    it('reconciles a stale editor without submitting stale text', async () => {
      await withClients(
        2,
        async ({ views: [a, b], docs }) => {
          // Force a stale snapshot using a synthetic incoming transaction that
          // bypasses the binding; a subsequent remote op must reconcile.
          a.destroy();
          const stale = new EditorView({
            state: EditorState.create({
              doc: 'stale',
              extensions: [
                json1Sync({ shareDBDoc: docs[0], path, json1, textUnicode }),
              ],
            }),
          });
          try {
            await tick();
            assert.strictEqual(stale.state.doc.toString(), text(docs[0]));
            edit(b, { from: 0, insert: '!' });
            await call(docs[1], 'whenNothingPending');
            for (
              let i = 0;
              i < 100 && stale.state.doc.toString() !== '!Hello';
              i++
            )
              await tick();
            assert.strictEqual(stale.state.doc.toString(), '!Hello');
          } finally {
            stale.destroy();
          }
        },
        'Hello',
      );
    });
  });
  describe('seeded concurrent collaboration', () => {
    const seeds = Number(process.env.CMOT_CONCURRENT_SEEDS || 20);
    const steps = Number(process.env.CMOT_CONCURRENT_STEPS || 100);
    if (
      !Number.isSafeInteger(seeds) ||
      seeds < 1 ||
      seeds > 1000 ||
      !Number.isSafeInteger(steps) ||
      steps < 1 ||
      steps > 10000
    )
      throw Error('Invalid concurrency fuzz configuration');
    for (let seed = 1; seed <= seeds; seed++) {
      it('seed ' + seed, async function () {
        this.timeout(60000);
        let rng = seed;
        const next = (max) => {
          rng ^= rng << 13;
          rng ^= rng >>> 17;
          rng ^= rng << 5;
          return (rng >>> 0) % max;
        };
        const trace = [];
        try {
          await withClients(2 + next(3), async ({ views, docs, settle }) => {
            for (let i = 0; i < steps; i++) {
              const client = next(views.length),
                view = views[client];
              const before = view.state.doc.toString();
              const boundaries = [0];
              for (const cp of before)
                boundaries.push(boundaries.at(-1) + cp.length);
              const p = next(boundaries.length),
                q = p + next(boundaries.length - p);
              const kind = next(9);
              const insert = ['a', '😀', '\n', 'é', '中', ''][next(6)];
              trace.push({ client, kind, before, p, q, insert });
              if (kind === 0) undo(view);
              else if (kind === 1) redo(view);
              else if (kind === 2)
                view.dispatch({
                  selection: { anchor: boundaries[p], head: boundaries[q] },
                });
              else if (kind === 7 && p < q)
                edit(view, [
                  { from: boundaries[p], insert: 'L' },
                  { from: boundaries[q], insert: 'R' },
                ]);
              else
                edit(view, {
                  from: boundaries[p],
                  to: kind === 3 ? boundaries[p] : boundaries[q],
                  insert: kind === 4 ? '' : insert,
                });
              assert.strictEqual(view.state.doc.toString(), text(docs[client]));
              // Multiple clients submit before acknowledgments are delivered.
              if (i % 5 === 4) await settle();
            }
            await settle();
          });
        } catch (error) {
          throw new Error('seed=' + seed + ' trace=' + JSON.stringify(trace), {
            cause: error,
          });
        }
      });
    }
  });
};
