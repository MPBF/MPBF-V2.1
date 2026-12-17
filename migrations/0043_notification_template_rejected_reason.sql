-- Additive migration: store Meta WhatsApp template rejection reason
-- Applied to development DB only.

ALTER TABLE notification_templates
  ADD COLUMN IF NOT EXISTS rejected_reason text;
