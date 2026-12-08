export function legacyShiftOccurrence(day: string, shift: {
  assignedAt: Date; unassignedAt: Date | null; startTime: string; endTime: string; grace: number;
}) {
  const start = +new Date(day + "T" + shift.startTime + ":00+03:00");
  const sameDayEnd = +new Date(day + "T" + shift.endTime + ":00+03:00");
  if (!Number.isFinite(start) || !Number.isFinite(sameDayEnd) ||
    +shift.assignedAt > start || (shift.unassignedAt && +shift.unassignedAt <= start)) return null;
  const end = sameDayEnd + (sameDayEnd <= start ? 86_400_000 : 0);
  return { endWithGrace: end + shift.grace * 60_000, durationMinutes: (end - start) / 60_000 };
}
