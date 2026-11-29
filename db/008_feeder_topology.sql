ALTER TABLE poles
  ADD COLUMN IF NOT EXISTS feeder_sequence INTEGER;

CREATE INDEX IF NOT EXISTS idx_poles_cabinet_seq
  ON poles (cabinet_id, feeder_sequence);
