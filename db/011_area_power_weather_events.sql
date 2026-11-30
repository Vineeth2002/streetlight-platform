CREATE TABLE IF NOT EXISTS area_daily_power_context (
  context_id        SERIAL PRIMARY KEY,
  zone_id           INT NOT NULL REFERENCES zones(zone_id) ON DELETE CASCADE,
  ward_id           INT REFERENCES wards(ward_id) ON DELETE SET NULL,
  log_date          DATE NOT NULL,
  energy_kwh        NUMERIC(12,2) NOT NULL CHECK (energy_kwh >= 0),
  peak_kw           NUMERIC(12,2) CHECK (peak_kw >= 0),
  avg_glow_pct      NUMERIC(5,2) CHECK (avg_glow_pct >= 0 AND avg_glow_pct <= 100),
  weather_condition VARCHAR(30) NOT NULL DEFAULT 'CLEAR'
                      CHECK (weather_condition IN (
                        'CLEAR','RAIN','HEAVY_RAIN','CYCLONE_WIND','HEATWAVE','FOG'
                      )),
  temperature_c     NUMERIC(5,2),
  rainfall_mm       NUMERIC(7,2) CHECK (rainfall_mm >= 0),
  event_type        VARCHAR(30) NOT NULL DEFAULT 'NONE'
                      CHECK (event_type IN (
                        'NONE','FESTIVAL','VIP_MOVEMENT','CIVIC_DRIVE','MAINTENANCE_SHUTDOWN'
                      )),
  event_notes       TEXT,
  recorded_by       INT REFERENCES users(user_id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_area_daily_context UNIQUE NULLS NOT DISTINCT (zone_id, ward_id, log_date)
);

CREATE INDEX IF NOT EXISTS idx_area_daily_context_zone_date
  ON area_daily_power_context (zone_id, log_date DESC);
