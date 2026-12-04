-- Not secrets: ids, hashes and public config.
INSERT INTO clinics (id, name) VALUES ('5d8e2f14-9a3b-4c71-b0e6-2f4a8d9c1e37', 'North');
INSERT INTO clinics (id, name) VALUES ('a07c3e91-6f2d-48b5-9e1a-c4d7b2f0835e', 'South');
-- schema checksum 3a7bd3e2360a3d29eea436fcfb7e44c735d117c42d1c1835420b6b9942dd4f1b
UPDATE settings SET value = 'https://api.example.com/v2' WHERE key = 'api_base_url';
UPDATE settings SET value = 'Asia/Kolkata' WHERE key = 'timezone';
