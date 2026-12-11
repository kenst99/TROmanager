-- =====================================================================
-- TRỌ MANAGER — KHỞI TẠO CƠ SỞ DỮ LIỆU SUPABASE (ĐỒNG BỘ TỨC THỜI)
-- =====================================================================
-- Hướng dẫn:
--   1. Mở Supabase Dashboard → SQL Editor → New Query.
--   2. Dán TOÀN BỘ nội dung file này và bấm RUN.
--   3. Vào Project Settings → Data API để copy "Project URL"
--      và Project Settings → API Keys để copy "Publishable key" (sb_publishable_...).
--   4. Dán vào Trọ Manager → Cài đặt → Đồng bộ tức thời Supabase.
-- Script này an toàn khi chạy lại nhiều lần (idempotent).
-- =====================================================================

-- 1. Bảng Phòng
CREATE TABLE IF NOT EXISTS public.tro_rooms (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL DEFAULT '',
  floor       INTEGER NOT NULL DEFAULT 1,
  status      TEXT NOT NULL DEFAULT 'Trống',
  customer_id TEXT DEFAULT '',
  price       TEXT DEFAULT '0',
  deposit     TEXT DEFAULT '0',
  start_date  TEXT DEFAULT '',
  end_date    TEXT DEFAULT '',
  assets      JSONB NOT NULL DEFAULT '[]'::jsonb,
  other_fees  JSONB NOT NULL DEFAULT '[]'::jsonb,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Bảng Khách hàng
CREATE TABLE IF NOT EXISTS public.tro_customers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL DEFAULT '',
  phone       TEXT DEFAULT '',
  cccd        TEXT DEFAULT '',
  dob         TEXT DEFAULT '',
  gender      TEXT DEFAULT 'Nam',
  issue_date  TEXT DEFAULT '',
  issue_place TEXT DEFAULT '',
  school      TEXT DEFAULT '',
  address     TEXT DEFAULT '',
  note        TEXT DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Bảng Lịch thuê / Booking
CREATE TABLE IF NOT EXISTS public.tro_bookings (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL DEFAULT '',
  customer_id   TEXT DEFAULT '',
  guest_name    TEXT DEFAULT '',
  start_date    TEXT NOT NULL DEFAULT '',
  end_date      TEXT DEFAULT '',
  monthly_price TEXT DEFAULT '0',
  deposit       TEXT DEFAULT '0',
  status        TEXT NOT NULL DEFAULT 'staying',
  note          TEXT DEFAULT '',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tro_bookings_room ON public.tro_bookings (room_id);
CREATE INDEX IF NOT EXISTS idx_tro_bookings_dates ON public.tro_bookings (start_date, end_date);

-- 4. Bảng Chỉ số Điện Nước (theo phòng + năm + tháng)
CREATE TABLE IF NOT EXISTS public.tro_utilities (
  id         TEXT PRIMARY KEY,
  room_id    TEXT NOT NULL,
  year       INTEGER NOT NULL DEFAULT 2026,
  month      INTEGER NOT NULL,
  electric   TEXT DEFAULT '',
  water      TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tro_utilities_room ON public.tro_utilities (room_id, year, month);

-- 5. Bảng Thanh toán Hóa đơn
CREATE TABLE IF NOT EXISTS public.tro_payments (
  id         TEXT PRIMARY KEY,
  room_id    TEXT NOT NULL,
  month      INTEGER NOT NULL,
  year       INTEGER NOT NULL,
  amount     NUMERIC NOT NULL DEFAULT 0,
  paid_at    TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tro_payments_period ON public.tro_payments (year, month);

-- 6. Bảng Dữ liệu mở rộng (Cài đặt, Tài chính, Công việc, Mẫu HĐ/Hóa đơn...)
CREATE TABLE IF NOT EXISTS public.tro_kv (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Tự động cập nhật updated_at khi sửa dòng
CREATE OR REPLACE FUNCTION public.tro_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'tro_rooms', 'tro_customers', 'tro_bookings',
    'tro_utilities', 'tro_payments', 'tro_kv'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.tro_set_updated_at();',
      tbl, tbl
    );
  END LOOP;
END $$;

-- 8. Cấp quyền truy cập bảng cho role anon / authenticated (bắt buộc với khóa Publishable mới)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.tro_rooms,
  public.tro_customers,
  public.tro_bookings,
  public.tro_utilities,
  public.tro_payments,
  public.tro_kv
TO anon, authenticated;

-- 9. Row Level Security (cho phép ứng dụng PWA nội bộ dùng Publishable key đọc/ghi)
-- Lưu ý: Nếu triển khai công khai cho nhiều người dùng, hãy bật Supabase Auth
-- và giới hạn policy theo auth.uid().
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'tro_rooms', 'tro_customers', 'tro_bookings',
    'tro_utilities', 'tro_payments', 'tro_kv'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "tro_allow_all" ON public.%I;', tbl);
    EXECUTE format(
      'CREATE POLICY "tro_allow_all" ON public.%I FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);',
      tbl
    );
  END LOOP;
END $$;

-- 10. Bật Supabase Realtime cho cả 6 bảng để đồng bộ tức thời giữa nhiều thiết bị
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'tro_rooms', 'tro_customers', 'tro_bookings',
    'tro_utilities', 'tro_payments', 'tro_kv'
  ] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;
