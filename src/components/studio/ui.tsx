import { cloneElement, useEffect, useId, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactElement, ReactNode, VideoHTMLAttributes } from "react";
import { useFileUrl } from "./media";
import type { MediaAsset } from "./types";
import s from "./studio.module.css";

const marks = {
  plus: "+", close: "×", up: "↑", down: "↓", arrow: "→", back: "←",
  settings: "⚙", edit: "✎", main: "★", film: "▷", check: "✓", upload: "↑",
  chat: "◇", image: "▧", project: "▱", scenes: "▤", export: "⇥", send: "↑",
  attach: "+", media: "▧", more: "⋯",
} as const;

export function Mark({ name }: { name: keyof typeof marks }) {
  return <span className={s.mark} aria-hidden="true">{marks[name]}</span>;
}

export function Button({ children, variant = "secondary", className = "", ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger" }) {
  return <button type="button" className={`${s.button} ${s[variant]} ${className}`} {...props}>{children}</button>;
}

export function IconButton({ icon, label, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { icon: keyof typeof marks; label: string }) {
  return (
    <Button {...props} variant="ghost" className={s.iconButton} aria-label={label} title={label}>
      <Mark name={icon} />
    </Button>
  );
}

export function Field({ label, children, className = "" }:
  { label: string; children: ReactElement<{ id?: string }>; className?: string }) {
  const generatedId = useId();
  const inputId = children.props.id ?? generatedId;
  return <div className={`${s.field} ${className}`}><label htmlFor={inputId}>{label}</label>{cloneElement(children, { id: inputId })}</div>;
}

export function Dialog({ title, children, onClose, wide = false }:
  { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog ref={dialog} aria-labelledby={titleId} className={`${s.dialog} ${wide ? s.dialogWide : ""}`}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={s.dialogBody}>
        <div className={s.dialogHeader}>
          <h2 id={titleId}>{title}</h2>
          <IconButton icon="close" label="Đóng" onClick={onClose} />
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function DemoBadge() {
  return <span className={s.demoBadge}>DEMO</span>;
}

export function Empty({ icon, title, children }: { icon: keyof typeof marks; title: string; children?: ReactNode }) {
  return (
    <div className={s.empty}>
      <span className={s.emptyIcon}><Mark name={icon} /></span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  );
}

export function MediaThumbnail({ asset }: { asset: MediaAsset }) {
  const result = useFileUrl(asset.kind === "image" ? asset.id : undefined);
  return (
    <span className={s.thumbnail} aria-hidden="true">
      {result?.url ? (
        // eslint-disable-next-line @next/next/no-img-element -- Browser-local Blob URLs need no optimizer.
        <img src={result.url} alt="" />
      ) : <Mark name={asset.kind === "video" ? "film" : "image"} />}
    </span>
  );
}

export function MediaViewer({ asset, video, imageStyle }:
  { asset: MediaAsset; video?: VideoHTMLAttributes<HTMLVideoElement>; imageStyle?: "contain" | "cover" }) {
  const result = useFileUrl(asset.id);
  const [failed, setFailed] = useState(false);
  if (!result) return <Empty icon="media" title="Đang mở tệp…" />;
  if (result.error) return <Empty icon="media" title={result.error} />;
  if (!result.url || failed) {
    return <Empty icon="media" title="Không xem trước được tệp">Trình duyệt có thể không hỗ trợ định dạng hoặc codec của tệp này.</Empty>;
  }
  if (asset.kind === "video") {
    return <video src={result.url} controls playsInline preload="metadata" {...video} onError={() => setFailed(true)} aria-label={asset.name} />;
  }
  // eslint-disable-next-line @next/next/no-img-element -- Browser-local Blob URLs need no optimizer.
  return <img src={result.url} alt={asset.name} style={imageStyle ? { objectFit: imageStyle } : undefined} onError={() => setFailed(true)} />;
}
