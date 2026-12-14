-- ============================================================
-- 056_triage_alert_switch — separate on/off for the HIGH alert template
--
-- `triage_settings.enabled` turns the whole ticket system on/off.
-- `alert_enabled` only controls whether the WhatsApp template alert is
-- sent to the staff number for HIGH tickets (tickets are still created
-- when it is off).
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE triage_settings
  ADD COLUMN IF NOT EXISTS alert_enabled boolean NOT NULL DEFAULT true;
