ALTER TABLE work_orders
  ADD COLUMN IF NOT EXISTS before_photo_url   TEXT,
  ADD COLUMN IF NOT EXISTS after_photo_url    TEXT,
  ADD COLUMN IF NOT EXISTS verified_root_cause VARCHAR(60),
  ADD COLUMN IF NOT EXISTS photo_uploaded_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS photo_uploaded_by  INT REFERENCES users(user_id) ON DELETE SET NULL;
