# مزامنة ERP مع MPBF (قراءة فقط)

تقرأ `dbo.vw_AllAccountsStatement_Unified` و`dbo.DimAccount` من `MPBF-WS\MPBF / AllYearsData` بأوامر `SELECT` فقط، وترسلها عبر HTTPS إلى MPBF. لا تكتب في SQL Server، ولا تحذف شيئاً في MPBF.

**الحالة:** مرحلة تطوير. لم تُجرَّب على SQL Server الحقيقي، ولم تُنشر، ولم تُفعَّل جدولتها.

## كيف تعمل

- **مفتاح الحركة:** `SourceDatabase + EntryItemGuid`. لا يُستخدم `Year-DocNo` لأنه غير فريد.
- **أول تشغيل:** مزامنة كاملة.
- **بعدها:** تقرأ الأداة كل الصفوف وتقارن بصمة كل صف بآخر ما اعتُمد، فتُرسل الجديد والمعدّل بأي تاريخ كان.
- **مطابقة كاملة** كل 7 أيام، أو عند `--full`، أو إذا تغيرت حالة الخادم.
- **الصف المختفي** من المصدر يُعلَّم `missing_since` ولا يُحذف، ويُزال التعليم إذا عاد.
- **كل شيء أو لا شيء:** تدخل الدفعات جداول staging، ثم تُطبَّق على جداول التقارير في معاملة واحدة. صف واحد مرفوض أو عدد أو مجموع مدين/دائن غير مطابق يُفشل العملية كلها. ونتيجة فارغة من المصدر تُرفض.

## 1. متطلبات Windows

- Python 3.10 أو أحدث، و`ODBC Driver 17 for SQL Server` (أو 18 مع ضبط `MPBF_SQL_DRIVER`).
- `py -m pip install -r requirements.txt`

## 2. حساب SQL للقراءة فقط (ينفذه مدير القاعدة)

```sql
USE [master];
CREATE LOGIN [MPBF-WS\mpbf_sync] FROM WINDOWS;          -- أو حساب SQL بكلمة مرور
USE [AllYearsData];
CREATE USER [MPBF-WS\mpbf_sync] FOR LOGIN [MPBF-WS\mpbf_sync];
GRANT SELECT ON dbo.vw_AllAccountsStatement_Unified TO [MPBF-WS\mpbf_sync];
GRANT SELECT ON dbo.DimAccount TO [MPBF-WS\mpbf_sync];
```

- ترفض الأداة أي حساب يستطيع الكتابة (`sysadmin` أو `db_owner` أو `db_datawriter` أو صلاحية تعديل على الكائنين).
- إن كان الـView يقرأ من قواعد سنوية أخرى، فامنح الحساب `SELECT` فيها أيضاً.

### عمود EntryItemGuid

يجب أن يُظهر الـView العمود `EntryItemGuid` ولو لم يظهر في تقاريركم. **لم يمكن التحقق من ذلك من Replit.** إن لم يكن موجوداً، يضيفه مدير القاعدة إلى `SELECT` كل فرع في تعريف الـView من جدول بنود القيد. وأرصدة الافتتاح يجب أن تحمل أيضاً GUID ثابتاً؛ صف بلا مفتاح يوقف المزامنة قبل إرسال أي شيء.

تحقق قبل أي تشغيل:

```sql
SELECT SourceDatabase, EntryItemGuid, COUNT(*) AS n
FROM dbo.vw_AllAccountsStatement_Unified
GROUP BY SourceDatabase, EntryItemGuid
HAVING COUNT(*) > 1 OR EntryItemGuid IS NULL OR SourceDatabase IS NULL;   -- المطلوب: لا نتائج
```

## 3. الإعدادات (متغيرات بيئة المستخدم الذي يشغّل الأداة)

| المتغير | المعنى | الافتراضي |
|---|---|---|
| `MPBF_API_URL` | رابط MPBF ويبدأ بـ `https://` | إلزامي |
| `MPBF_SYNC_API_KEY` | مفتاح المزامنة (سرّ) | إلزامي |
| `MPBF_SQL_SERVER` / `MPBF_SQL_DATABASE` | | `MPBF-WS\MPBF` / `AllYearsData` |
| `MPBF_SQL_DRIVER` | | `ODBC Driver 17 for SQL Server` |
| `MPBF_SQL_USER` / `MPBF_SQL_PASSWORD` | اتركهما لاستخدام Windows Authentication | — |
| `MPBF_SQL_ENCRYPT` / `MPBF_SQL_TRUST_CERT` | `TRUST_CERT=yes` فقط لشهادة ذاتية داخل الشبكة المحلية | `yes` / `no` |
| `MPBF_SYNC_BATCH_SIZE` | من 1 إلى 500 | `500` |
| `MPBF_SYNC_FULL_EVERY_DAYS` | دورية المطابقة الكاملة | `7` |
| `MPBF_SYNC_STATE_DIR` | مكان checkpoint والسجل | `%LOCALAPPDATA%\MPBF-Sync` |

أدخل الأسرار من «تعديل متغيرات البيئة لحسابك»، ولا تكتبها في ملف أو في سطر أوامر يُحفظ في السجل. مجلد الحالة لا يحتوي المفتاح ولا قيم الصفوف (بصمات ومعرّفات فقط).

## 4. التشغيل التجريبي (بعد موافقة المالك)

**على Replit (بيئة التطوير فقط):**
1. طبّق `migrations/0050_erp_sync.sql` على قاعدة التطوير.
2. أضف متغير بيئة للتطوير: `ERP_SYNC_ENABLED=true` ثم أعد تشغيل التطبيق.
3. من «الإدارة ← مفاتيح الربط API» أنشئ مفتاحاً بنطاق `erp:sync` **وحده**، بمدة قصيرة، ويُفضّل حصر عنوان IP للمصنع. يظهر المفتاح مرة واحدة.

**على جهاز Windows:**
1. `py mpbf_sync.py check` — قراءة محلية فقط، لا يُرسل شيئاً.
2. `py mpbf_sync.py preview` — **يرسل البيانات الفعلية** إلى جداول staging في بيئة التطوير، ويعرض ما سيُضاف أو يتغير، دون تعديل جداول التقارير.
3. راجع الأعداد وقارنها بـ `SELECT COUNT(*)` في المصدر.
4. `py mpbf_sync.py sync` ثم شغّله مرة ثانية؛ المتوقع «No changes».
5. عدّل قيداً قديماً في بيئة اختبارية للمصدر، ثم `sync` وتأكد أنه يظهر كتحديث.

قارن المجاميع بعد ذلك:

```sql
SELECT source_database, count(*), sum(debit), sum(credit)
FROM erp_sync_movements WHERE missing_since IS NULL GROUP BY 1 ORDER BY 1;
```

## 5. خطة التفعيل (كل خطوة بموافقة صريحة)

1. نجاح التجربة على التطوير ومطابقة المجاميع.
2. **النشر:** نشر Replit قد يقترح إضافة جداول `erp_sync_*` وتعديل قيد نطاقات المفاتيح في قاعدة الإنتاج؛ راجع التغييرات المعروضة ووافق عليها، وتأكد أنها إضافية فقط.
3. ضبط `ERP_SYNC_ENABLED=true` في الإنتاج، وإنشاء **مفتاح إنتاج جديد**، وتغيير `MPBF_API_URL`. تغير الرابط يبدأ مزامنة كاملة تلقائياً.
4. `preview` ثم `sync` يدوياً ومطابقة المجاميع.
5. `powershell -ExecutionPolicy Bypass -File register-task.ps1` يسجّل المهمة **معطّلة**. بعد الموافقة: `Enable-ScheduledTask -TaskName "MPBF ERP Sync"`.

المهمة تعمل أثناء تسجيل دخول ذلك المستخدم. للعمل دون تسجيل دخول غيّر من Task Scheduler إلى «Run whether user is logged on or not».

**الإيقاف:** `Disable-ScheduledTask`، أو `ERP_SYNC_ENABLED=false`، أو إلغاء المفتاح.

## تشخيص

| الرمز | المعنى |
|---|---|
| `sync_disabled` / `schema_missing` | لم تُفعَّل البيئة أو لم يُطبَّق الـmigration |
| `dedicated_key_required` | المفتاح يحمل نطاقات أخرى |
| `bad_source_keys` | مفاتيح فارغة أو مكررة في المصدر |
| `rows_rejected` | قيم غير صالحة؛ تظهر معرّفاتها في السجل |
| `full_required` | تغيرت حالة الخادم؛ التشغيل التالي كامل تلقائياً |

رمز الخروج: `0` نجاح، `1` خطأ معروف، `2` خطأ غير متوقع.

## حدود معروفة

- القراءة ليست لقطة واحدة إن كان المحاسبون يعدّلون أثناءها؛ يلتقط التشغيل التالي الفرق.
- المبالغ تُقرَّب إلى 4 منازل عشرية.
- صفحة العملاء وأداة «مزامنة ERP» أداة واحدة: قبل أول مزامنة فعلية تعرض صفحة العملاء استيراد CSV، وبعدها تعرض بيانات المزامنة تلقائياً ويتوقف استيراد CSV (بيانات CSV تبقى محفوظة). «الإدارة ← مزامنة ERP» للتشغيل فقط: الحالة والمعاينة والمطابقة. الحركات بلا رقم حساب أو تاريخ لا تظهر في الكشوف، ويظهر عددها في المطابقة.
- جداول `erp_sync_*` مستثناة من النسخ الاحتياطي داخل التطبيق؛ المصدر هو النسخة الأصلية، ويمكن إعادة بنائها بمزامنة كاملة.
