ALTER TABLE group_signals
  ADD COLUMN IF NOT EXISTS suggested_category_id TEXT REFERENCES issue_categories(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS group_signals_suggested_category_id_idx ON group_signals(suggested_category_id);
