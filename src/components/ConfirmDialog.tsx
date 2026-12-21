import { useEffect, useRef, type ReactNode } from "react";
import { Dialog } from "./Dialog";

/** Asks before something that can't be taken back. */
export function ConfirmDialog({
  title,
  body,
  confirm,
  cancel: cancelLabel = "Cancel",
  danger = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  also,
}: {
  title: string;
  body: ReactNode;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** A third choice, between Cancel and the main one. */
  also?: { label: string; title?: string; onSelect: () => void };
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <Dialog className="dialog confirm-dialog" role="alertdialog" aria-label={title} onClose={onCancel}>
      <h2>{title}</h2>
      {typeof body === "string" ? <p className="muted">{body}</p> : body}
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="btn btn-quiet" onClick={onCancel}>
          {cancelLabel}
        </button>
        {also && (
          <button type="button" className="btn btn-quiet" title={also.title} onClick={also.onSelect}>
            {also.label}
          </button>
        )}
        <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={confirmDisabled} onClick={onConfirm}>
          {confirm}
        </button>
      </div>
    </Dialog>
  );
}
