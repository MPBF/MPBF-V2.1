import { Download, Printer, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { tx } from "./erp-shared";

export default function ErpStatementPreview({ html, pages, onDownload, onClose }: {
  html: string; pages: number; onDownload: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  const fit = async () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    await doc.fonts.ready;
    const zoom = Math.min(1, (frame.current!.clientWidth - 40) / 718);
    const style = doc.createElement("style");
    style.textContent = `@media screen{html{background:#5d6b66;zoom:${zoom}}body{padding:12px 0}.page{margin:0 auto 12px;background:#fff;box-shadow:0 0 0 14px #fff;margin-bottom:40px}}`;
    doc.head.appendChild(style);
    setReady(true);
  };
  return <dialog ref={dialog} className="erp-preview-dialog" aria-label={tx("معاينة كشف الحساب", "Statement preview")} onCancel={e => { e.preventDefault(); onClose(); }}>
    <div className="erp-toolbar">
      <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => { frame.current!.contentWindow!.focus(); frame.current!.contentWindow!.print(); }}>
        <Printer size={16} aria-hidden /> {tx("طباعة", "Print")}</button>
      <button type="button" className="btn btn-muted" disabled={!ready} onClick={onDownload}><Download size={16} aria-hidden /> PDF</button>
      <span>{pages} {tx("صفحة", "pages")}</span>
      <button type="button" className="btn btn-muted erp-preview-close" onClick={onClose} title={tx("إغلاق", "Close")} aria-label={tx("إغلاق", "Close")}><X size={16} aria-hidden /></button>
    </div>
    <iframe ref={frame} title={tx("معاينة كشف الحساب", "Statement preview")} srcDoc={html} onLoad={() => void fit()} />
  </dialog>;
}
