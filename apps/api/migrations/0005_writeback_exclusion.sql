-- Phase 2f: Kontakte von der Rückübertragung nach Photovate ausschließen (manuell im Admin, umkehrbar)
ALTER TABLE contacts ADD COLUMN writeback_excluded_at TEXT;
ALTER TABLE contacts ADD COLUMN writeback_excluded_by TEXT;
