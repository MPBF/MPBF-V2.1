import type { Queryable } from "../../server/integrations/common";

/** Synthetic data only; call after the isolated attendance schema's base seed. */
export async function seedReadinessLoad(db: Queryable) {
  await db.query(`INSERT INTO users
    SELECT n,'synthetic-'||n,'Synthetic '||n,'موظف تجريبي '||n,'0551234567','active',2
    FROM generate_series(100,5099) n;
    INSERT INTO notification_consents(user_id,consented,phone)
    SELECT id,true,'966551234567' FROM users WHERE id>=100;
    INSERT INTO shift_definitions VALUES('day','07:00','15:00',true);
    INSERT INTO user_shift_assignments
    SELECT n*2+s,n,CASE WHEN s=0 THEN 'night' ELSE 'day' END,'2026-11-01',NULL
    FROM generate_series(100,5099) n CROSS JOIN generate_series(0,1) s;
    INSERT INTO attendance_sessions(user_id,shift_assignment_id,shift_date,shift_start_at,shift_end_at,check_in_at,check_out_at)
    SELECT a.user_id,a.id,'2026-11-12',b.start_at,b.start_at+interval '8 hours',
      b.start_at-interval '10 minutes',CASE WHEN n=0 THEN NULL ELSE b.start_at+interval '8 hours' END
    FROM user_shift_assignments a CROSS JOIN generate_series(0,1) n
    CROSS JOIN LATERAL (SELECT '2026-11-12'::date + CASE WHEN a.shift_id='night'
      THEN '19:00'::time ELSE '07:00'::time END - n*interval '1 hour') t(local_start)
    CROSS JOIN LATERAL (SELECT t.local_start AT TIME ZONE 'Asia/Riyadh' AS start_at) b
    WHERE a.user_id>=100;
    INSERT INTO administrative_requests(user_id,type,status,leave_start_date,leave_end_date)
    SELECT id,'leave',CASE WHEN id%3=0 THEN 'approved' ELSE 'pending' END,'2026-11-12','2026-11-12'
    FROM users WHERE id>=100 AND id%5=0;
    INSERT INTO notification_batches(id,fingerprint,created_by)
    SELECT md5('unrelated-'||n)::uuid,'synthetic',1 FROM generate_series(1,30000) n;
    INSERT INTO notification_messages(batch_id,user_id,recipient_name,phone,template_name,language,parameters,body,category,status)
    SELECT id,100,'Synthetic','966551234567','attendance','ar','[]','fixture','attendance','read'
    FROM notification_batches;
    ANALYZE;`);
}
