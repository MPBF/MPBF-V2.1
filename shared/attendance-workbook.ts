export type AttendanceWorkbookPreviewRow = {
  row: number;
  userId: number;
  name: string;
  date: string;
  before: string[];
  after: string[];
  error?: string;
};
export type AttendanceWorkbookPreview = {
  id: string;
  month: string;
  expiresAt: string;
  changedCount: number;
  errorCount: number;
  unchangedCount: number;
  rows: AttendanceWorkbookPreviewRow[];
};
