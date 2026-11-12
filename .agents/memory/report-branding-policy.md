---
name: Factory report branding
description: Standing user requirement for factory branding on future report designs in this project.
---
أي تقرير يُصمَّم مستقبلًا في هذا المشروع يجب أن يحتوي على شعار المصنع
واسم المصنع.

**Why:** طلب المستخدم: «اريدك دائما اي تقرير تقوم بتصميمية بالمستقبل ان يحتوي على الشعار واسم المصنع».

**How to apply:** ضمّن الشعار واسم المصنع عند تصميم تقارير جديدة أو
تنسيق طباعة وتصدير التقارير؛ استخدم بيانات هوية المصنع المعتمدة.

كشف الحضور الشهري معتمد بمقاس A4 أفقي للطباعة وPDF وإعدادات طباعة
Excel، مع عنوان التقرير والشهر والفلاتر.

**Why:** اختار المستخدم «أفقي (موصى به)» بعد عرض تنسيق الكشف.

**How to apply:** حافظ على هذا الاتجاه للكشف الشهري ما لم يطلب
المستخدم تغييره؛ ليس هذا اعتمادًا لاتجاه كل أنواع التقارير الأخرى.

In fixture-based export checks, a missing download can be the intended
fail-closed result of missing factory identity, not an export-engine failure.

**Why:** report fixtures can lag behind the approved branding requirement and
mistakenly make valid production safeguards look broken.

**How to apply:** supply synthetic factory names and a decodable synthetic logo;
assert branding in the exported file. Do not bypass branding or extend download
timeouts to conceal missing fixture assets.
