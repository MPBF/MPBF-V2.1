import { describe, expect, it, jest } from "@jest/globals";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ATTENDANCE_REASON_COPY, type AttendanceReadinessRow, type AttendanceReason } from "../shared/attendance-notifications";
import { AttendanceReadinessResults } from "../client/src/pages/notifications/AttendanceReadiness";

jest.mock("../client/src/lib/app-api", () => ({api:jest.fn()}));
const row: AttendanceReadinessRow = {user_id:2,name:"Worker",name_ar:"موظف",assignment_id:1,
  shift_date:"2026-11-12",kind:"end",event_at:"2026-11-13T00:00:00Z",reasons:[],message_status:null};
describe("attendance readiness presentation in both languages",() => {
  const render = (en: boolean, rows: AttendanceReadinessRow[]) => renderToStaticMarkup(createElement(AttendanceReadinessResults,
    {en,rows,statusCopy:()=>en ? "Queued" : "في قائمة الانتظار"}));
  it.each([true,false])("renders every reason and message state in the selected language: English=%s",en => {
    const reasons = Object.keys(ATTENDANCE_REASON_COPY) as AttendanceReason[];
    const html = render(en,[{...row,reasons,message_status:"queued"}]);
    for (const reason of reasons) expect(html).toContain(ATTENDANCE_REASON_COPY[reason][en ? 1 : 0]);
    expect(html).toContain(en ? "Worker" : "موظف");
    expect(html).toContain(en ? "Queued" : "في قائمة الانتظار");
    expect(html).toContain(en ? "03:00" : "3:00");
    if (en) expect(html).not.toMatch(/[\u0600-\u06ff]/);
    expect(html).not.toMatch(/<button|<form/);
  });
  it.each([true,false])("does not equate eligibility with delivery and handles empty results: English=%s",en => {
    expect(render(en,[row])).toContain(en ? "Currently eligible — not proof of sending" : "مؤهل حاليًا — لا يثبت الإرسال");
    expect(render(en,[row])).toContain(en ? "No message created" : "لم تُنشأ رسالة");
    expect(render(en,[])).toContain(en ? "No matching employees." : "لا يوجد موظفون مطابقون.");
  });
});
