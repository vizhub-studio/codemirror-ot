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
  onSynchronizationEvent,
}) =>
  ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.view = view;
        this.source = {};
        this.applying = false;
        this.destroyed = false;
        this.queued = false;
        this.pendingReasons = new Set();
        // Real ShareDB docs expose their registered type and version; legacy
        // lightweight adapters may only implement on/off/submitOp.
        this.hasSnapshot =
          typeof shareDBDoc.version === 'number' || !!shareDBDoc.type;
        this.snapshot = () => {
          const value = path.reduce((obj, key) => obj?.[key], shareDBDoc.data);
          return typeof value === 'string' ? value : null;
        };
        // Never expose raw errors, paths, document contents or operations.
        // A host callback is observational: it must not break collaboration.
        this.emit = (kind, reason) => {
          if (this.destroyed) return;
          const snapshot = this.snapshot();
          const event = Object.freeze({
            kind,
            ...(reason ? { reason } : {}),
            documentLength: view.state.doc.length,
            snapshotLength: snapshot === null ? null : snapshot.length,
          });
          if (debug) console.warn('codemirror-ot synchronization:', event);
          try {
            onSynchronizationEvent?.(event);
          } catch {
            // Diagnostics must not interrupt OT or recursively report errors.
          }
        };
        this.note = (reason) => {
          if (this.destroyed || this.pendingReasons.has(reason)) return;
          this.pendingReasons.add(reason);
          this.emit(reason);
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
          const value = this.snapshot();
          if (value === null) this.note('missing_text_path');
          const snapshot = value ?? '';
          assertEditorText(snapshot);
          const before = view.state.doc.toString();
          if (before !== snapshot)
            this.dispatchRemote(snapshotChanges(before, snapshot));
          const reasons = [...this.pendingReasons];
          this.pendingReasons.clear();
          if (view.state.doc.toString() !== snapshot) {
            this.emit('recovery_failed', reasons[0] || 'snapshot_mismatch');
          } else if (reasons.length) {
            // Missing text is not an editable empty file. Report failure to
            // establish a live binding even if the stale display was cleared.
            this.emit(value === null ? 'recovery_failed' : 'recovery_succeeded', reasons[0]);
          }
        };
        this.scheduleReconcile = () => {
          if (this.queued || this.destroyed) return;
          this.queued = true;
          queueMicrotask(() => {
            this.queued = false;
            if (this.destroyed) return;
            try {
              this.reconcile();
            } catch {
              const reason = [...this.pendingReasons][0] || 'snapshot_mismatch';
              this.pendingReasons.clear();
              this.emit('recovery_failed', reason);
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
              const value = this.snapshot();
              const snapshot = value ?? '';
              if (value === null) this.note('missing_text_path');
              assertEditorText(snapshot);
              if (doc.toString() !== snapshot || value === null) {
                if (value !== null) this.note('snapshot_mismatch');
                this.reconcile();
                return;
              }
            }
            if (!changes.empty) {
              this.dispatchRemote(changes);
            }
          } catch (error) {
            this.note(error instanceof RangeError ? 'invalid_change_range' : 'snapshot_mismatch');
            this.scheduleReconcile();
          }
        };
        this.handleLoad = () => this.scheduleReconcile();
        shareDBDoc.on('op', this.handleOp);
        if (this.hasSnapshot) {
          for (const event of ['load', 'create', 'del'])
            shareDBDoc.on(event, this.handleLoad);
          const initial = this.snapshot();
          if (initial === null) this.note('missing_text_path');
          else if (initial !== view.state.doc.toString()) this.note('initialization_mismatch');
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
            // Report every declined local update; do not deduplicate distinct
            // user actions even if reconciliation is already queued.
            this.emit('stale_local_edit');
            this.pendingReasons.add('stale_local_edit');
            if (this.snapshot() === null) this.note('missing_text_path');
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
                this.note('submission_rejected');
                this.scheduleReconcile();
              }
            });
        } catch {
          this.note('submission_rejected');
          this.scheduleReconcile();
        }
      }
      destroy() {
        this.destroyed = true;
        this.pendingReasons.clear();
        shareDBDoc.off('op', this.handleOp);
        if (this.hasSnapshot) {
          for (const event of ['load', 'create', 'del'])
            shareDBDoc.off(event, this.handleLoad);
        }
      }
    },
  );
