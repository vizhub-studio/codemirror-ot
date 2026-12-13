import { ViewPlugin } from '@codemirror/view';
import { ChangeSet, Transaction } from '@codemirror/state';
import { changesToOpJSON1, opToChangesJSON1 } from './translation';
import { canOpAffectPath } from './canOpAffectPath';
import { assertEditorText } from './unicodePositions';

// A replacement restricted to the changed middle, at Unicode boundaries.
const snapshotChanges = (before, after) => {
  const a = Array.from(before),
    b = Array.from(after);
  let start = 0,
    end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - end - 1] === b[b.length - end - 1]
  )
    end++;
  const from = a.slice(0, start).join('').length;
  const to = before.length - a.slice(a.length - end).join('').length;
  return { from, to, insert: b.slice(start, b.length - end).join('') };
};

const remoteAnnotations = () => [
  Transaction.remote.of(true),
  Transaction.addToHistory.of(false),
];

export const json1Sync = ({
  shareDBDoc,
  path = [],
  json1,
  textUnicode,
  debug = false,
}) =>
  ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.view = view;
        this.source = {};
        this.applying = false;
        this.destroyed = false;
        this.queued = false;
        // Real ShareDB docs expose their registered type and version; legacy
        // lightweight adapters may only implement on/off/submitOp.
        this.hasSnapshot =
          typeof shareDBDoc.version === 'number' || !!shareDBDoc.type;
        this.snapshot = () => {
          const value = path.reduce((obj, key) => obj?.[key], shareDBDoc.data);
          return typeof value === 'string' ? value : null;
        };
        this.report = (error) => {
          if (debug) console.warn('codemirror-ot synchronization:', error);
        };
        this.dispatchRemote = (changes) => {
          this.applying = true;
          try {
            view.dispatch({
              changes,
              filter: false,
              annotations: remoteAnnotations(),
            });
          } finally {
            this.applying = false;
          }
        };
        this.reconcile = () => {
          if (this.destroyed || !this.hasSnapshot) return;
          const snapshot = this.snapshot() ?? '';
          assertEditorText(snapshot);
          const before = view.state.doc.toString();
          if (before !== snapshot)
            this.dispatchRemote(snapshotChanges(before, snapshot));
        };
        this.scheduleReconcile = () => {
          if (this.queued || this.destroyed) return;
          this.queued = true;
          queueMicrotask(() => {
            this.queued = false;
            if (this.destroyed) return;
            try {
              this.reconcile();
            } catch (error) {
              this.report(error);
            }
          });
        };
        this.handleOp = (op, source) => {
          if (this.destroyed || source === this.source) return;
          if (this.applying) {
            this.scheduleReconcile();
            return;
          }
          if (!Array.isArray(op)) return;
          try {
            const components = Array.isArray(op[0]) ? op : [op];
            // JSON1 batches can change several files. Translate the bound
            // path, checking the result against the post-operation snapshot.
            let doc = view.state.doc;
            let changes = ChangeSet.empty(doc.length);
            for (const component of components) {
              if (!canOpAffectPath(component, path)) continue;
              const next = ChangeSet.of(
                opToChangesJSON1(component, path, doc.toString()),
                doc.length,
              );
              changes = changes.compose(next);
              doc = next.apply(doc);
            }
            if (this.hasSnapshot) {
              const snapshot = this.snapshot() ?? '';
              assertEditorText(snapshot);
              if (doc.toString() !== snapshot) {
                this.reconcile();
                return;
              }
            }
            if (!changes.empty) {
              this.dispatchRemote(changes);
            }
          } catch (error) {
            this.report(error);
            this.scheduleReconcile();
          }
        };
        this.handleLoad = () => this.scheduleReconcile();
        shareDBDoc.on('op', this.handleOp);
        if (this.hasSnapshot) {
          for (const event of ['load', 'create', 'del'])
            shareDBDoc.on(event, this.handleLoad);
          this.scheduleReconcile();
        }
      }
      update(update) {
        if (this.destroyed || this.applying || !update.docChanged) return;
        try {
          if (
            this.hasSnapshot &&
            this.snapshot() !== update.startState.doc.toString()
          ) {
            // Do not manufacture an operation against a stale or removed path.
            // A host should prevent editing until the binding is initialized.
            this.report(new Error('Edit against stale or missing text path'));
            this.scheduleReconcile();
            return;
          }
          const op = changesToOpJSON1(
            path,
            update.changes,
            update.startState.doc,
            json1,
            textUnicode,
          );
          if (op)
            shareDBDoc.submitOp(op, { source: this.source }, (error) => {
              if (error && !this.destroyed) {
                this.report(error);
                this.scheduleReconcile();
              }
            });
        } catch (error) {
          this.report(error);
          this.scheduleReconcile();
        }
      }
      destroy() {
        this.destroyed = true;
        shareDBDoc.off('op', this.handleOp);
        if (this.hasSnapshot) {
          for (const event of ['load', 'create', 'del'])
            shareDBDoc.off(event, this.handleLoad);
        }
      }
    },
  );
