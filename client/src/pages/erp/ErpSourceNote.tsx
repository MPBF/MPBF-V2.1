import { useEffect, useState } from "react";

import { api } from "../../lib/app-api";
import { tx } from "./erp-shared";

export type ErpSourceInfo = { source: "csv" | "sync"; synced_at: string | null };

export function useErpSource(refreshToken: number) {
  const [info, setInfo] = useState<ErpSourceInfo | null>(null);
  useEffect(() => {
    let active = true;
    api("/erp/source").then(result => { if (active) setInfo(result); }).catch(() => { if (active) setInfo(null); });
    return () => { active = false; };
  }, [refreshToken]);
  return info;
}

export default function ErpSourceNote({ info }: { info: ErpSourceInfo | null }) {
  if (!info) return null;
  const when = info.synced_at && new Intl.DateTimeFormat("ar-SA-u-nu-latn", { calendar: "gregory", dateStyle: "short", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(info.synced_at));
  return <p><small>{info.source === "sync" ? <>{tx("المصدر: المزامنة · آخر تحديث", "Source: sync · last update")} <bdi>{when}</bdi></> : tx("المصدر: استيراد CSV", "Source: CSV import")}</small></p>;
}
