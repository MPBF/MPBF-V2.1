import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { count, tx } from "./erp-shared";

type Summary = {
  accounts: number; transactions: number; addedAccounts: number; from: string; to: string;
  current?: { accounts: number; transactions: number };
};
const gzip = (file: File) => new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();

export default function ErpImportPanel({ empty, onImported }: { empty: boolean; onImported: () => void }) {
  const [accounts, setAccounts] = useState<File | null>(null);
  const [moves, setMoves] = useState<File | null>(null);
  const [preview, setPreview] = useState<Summary | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const send = async (commit: boolean) => {
    if (!accounts || !moves) return;
    setBusy(true); setMessage(null);
    try {
      const body = new FormData();
      body.append("accounts", await gzip(accounts), "accounts.csv.gz");
      body.append("transactions", await gzip(moves), "transactions.csv.gz");
      const response = await fetch(`/api/erp/import${commit ? "?commit=1" : ""}`, { method: "POST", credentials: "include", body });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(tx(result.message, result.message_en ?? result.message) || tx("تعذر الاستيراد", "Import failed"));
      if (commit) {
        form.current?.reset(); setAccounts(null); setMoves(null); setPreview(null);
        setMessage({ text: tx("تم استيراد بيانات ERP.", "ERP data imported.") });
        onImported();
      } else setPreview(result);
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true });
    } finally { setBusy(false); }
  };
  const pick = (setter: (file: File | null) => void) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setter(event.target.files?.[0] ?? null); setPreview(null); setMessage(null);
  };

  return <details className="erp-import" open={empty || undefined}>
    <summary><Upload size={16} aria-hidden /> {tx("استيراد بيانات ERP", "Import ERP data")}</summary>
    <form ref={form} onSubmit={event => { event.preventDefault(); void send(false); }}>
      <label>{tx("ملف الحسابات (DimAccount)", "Accounts file (DimAccount)")}<input type="file" accept=".csv" disabled={busy} onChange={pick(setAccounts)} /></label>
      <label>{tx("ملف الحركات (AllAccountsStatement)", "Transactions file (AllAccountsStatement)")}<input type="file" accept=".csv" disabled={busy} onChange={pick(setMoves)} /></label>
      <button className="btn btn-muted" disabled={busy || !accounts || !moves}>{tx("معاينة", "Preview")}</button>
    </form>
    {preview && <div className="erp-preview">
      <p>{tx("في الملفين", "In the files")}: {count(preview.accounts)} {tx("حساب", "accounts")} · {count(preview.transactions)} {tx("حركة", "transactions")} · <bdi>{preview.from} → {preview.to}</bdi></p>
      {preview.addedAccounts > 0 && <p>{tx("حسابات لها حركات وغير موجودة في ملف الحسابات", "Accounts with movements but missing from the accounts file")}: {preview.addedAccounts}</p>}
      <p>{tx("سيُستبدل الحالي", "This replaces the current")}: {count(preview.current!.accounts)} {tx("حساب", "accounts")} · {count(preview.current!.transactions)} {tx("حركة", "transactions")}</p>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send(true)}>{tx("تأكيد الاستبدال والاستيراد", "Confirm replace and import")}</button>
    </div>}
    {busy && <p role="status">{tx("جارٍ المعالجة… قد تستغرق دقيقة.", "Processing… this can take a minute.")}</p>}
    {message && <p role={message.error ? "alert" : "status"} className={message.error ? "erp-error" : ""}>{message.text}</p>}
  </details>;
}
