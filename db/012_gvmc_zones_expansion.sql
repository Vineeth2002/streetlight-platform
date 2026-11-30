INSERT INTO zones (zone_name, zonal_commissioner) VALUES
  ('Madhurawada Zone', 'GVMC Zonal Commissioner (Madhurawada)'),
  ('Pendurthi Zone',   'GVMC Zonal Commissioner (Pendurthi)'),
  ('Aganampudi Zone',  'GVMC Zonal Commissioner (Aganampudi)'),
  ('Anakapalli Zone',  'GVMC Zonal Commissioner (Anakapalli)')
ON CONFLICT (zone_name) DO NOTHING;
