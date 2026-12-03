-- 0021 (Dec 3, 2026): preferred driver on the client record.
-- Additive only. NULL = no preferred driver. Holds a users.id of a driver in the same company.
-- The Worker checks the driver is still on the roster every time it reads this, so a stale id is
-- harmless, and deleteDriver also clears it. The Worker tolerates the column being missing
-- (clients list/get/save work, setting a preferred driver answers 409 "database update needed").
ALTER TABLE clients ADD COLUMN preferred_driver_user_id TEXT;
