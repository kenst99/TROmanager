// =====================================================================
// TRỌ MANAGER — ĐỒNG BỘ TỨC THỜI SUPABASE + SAO LƯU CUỐI NGÀY GOOGLE SHEET
// =====================================================================
// Kiến trúc 2 tầng:
//   1. Mọi thay đổi trên app → lưu localStorage + đồng bộ TỨC THỜI lên Supabase
//      (chỉ gửi các dòng thay đổi/xóa qua PostgREST; nhận realtime từ thiết bị khác qua WebSocket).
//   2. Google Sheet chạy ở chế độ CUỐI NGÀY (mặc định 22:00) + bù ngày cũ + tùy chọn
//      trigger chạy ngầm trên Google Server để không làm chậm thao tác ban ngày.

(function () {
  var SB_CFG_KEY = 'tro_supabase_cfg_v1';
  var SB_QUEUE_KEY = 'tro_supabase_queue_v1';
  var SB_BASE_KEY = 'tro_supabase_base_v1';
  var SB_SDK_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';

  // Bản SQL dự phòng phòng trường hợp mở file:// trực tiếp không fetch được supabase/schema.sql
  var FALLBACK_SQL = [
    '-- Chạy trong Supabase SQL Editor (an toàn khi chạy nhiều lần)',
    'CREATE TABLE IF NOT EXISTS public.tro_rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT \'\', floor INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT \'Trống\', customer_id TEXT DEFAULT \'\', price TEXT DEFAULT \'0\', deposit TEXT DEFAULT \'0\', start_date TEXT DEFAULT \'\', end_date TEXT DEFAULT \'\', assets JSONB NOT NULL DEFAULT \'[]\'::jsonb, other_fees JSONB NOT NULL DEFAULT \'[]\'::jsonb, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());',
    'CREATE TABLE IF NOT EXISTS public.tro_customers (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT \'\', phone TEXT DEFAULT \'\', cccd TEXT DEFAULT \'\', dob TEXT DEFAULT \'\', gender TEXT DEFAULT \'Nam\', issue_date TEXT DEFAULT \'\', issue_place TEXT DEFAULT \'\', school TEXT DEFAULT \'\', address TEXT DEFAULT \'\', note TEXT DEFAULT \'\', updated_at TIMESTAMPTZ NOT NULL DEFAULT now());',
    'CREATE TABLE IF NOT EXISTS public.tro_bookings (id TEXT PRIMARY KEY, room_id TEXT NOT NULL DEFAULT \'\', customer_id TEXT DEFAULT \'\', guest_name TEXT DEFAULT \'\', start_date TEXT NOT NULL DEFAULT \'\', end_date TEXT DEFAULT \'\', monthly_price TEXT DEFAULT \'0\', deposit TEXT DEFAULT \'0\', status TEXT NOT NULL DEFAULT \'staying\', note TEXT DEFAULT \'\', updated_at TIMESTAMPTZ NOT NULL DEFAULT now());',
    'CREATE TABLE IF NOT EXISTS public.tro_utilities (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, year INTEGER NOT NULL DEFAULT 2026, month INTEGER NOT NULL, electric TEXT DEFAULT \'\', water TEXT DEFAULT \'\', updated_at TIMESTAMPTZ NOT NULL DEFAULT now());',
    'CREATE TABLE IF NOT EXISTS public.tro_payments (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, month INTEGER NOT NULL, year INTEGER NOT NULL, amount NUMERIC NOT NULL DEFAULT 0, paid_at TEXT DEFAULT \'\', updated_at TIMESTAMPTZ NOT NULL DEFAULT now());',
    'CREATE TABLE IF NOT EXISTS public.tro_kv (key TEXT PRIMARY KEY, value JSONB NOT NULL DEFAULT \'{}\'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());',
    'GRANT USAGE ON SCHEMA public TO anon, authenticated;',
    'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tro_rooms, public.tro_customers, public.tro_bookings, public.tro_utilities, public.tro_payments, public.tro_kv TO anon, authenticated;',
    'DO $$ DECLARE tbl TEXT; BEGIN FOREACH tbl IN ARRAY ARRAY[\'tro_rooms\',\'tro_customers\',\'tro_bookings\',\'tro_utilities\',\'tro_payments\',\'tro_kv\'] LOOP EXECUTE format(\'ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;\', tbl); EXECUTE format(\'DROP POLICY IF EXISTS "tro_allow_all" ON public.%I;\', tbl); EXECUTE format(\'CREATE POLICY "tro_allow_all" ON public.%I FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);\', tbl); BEGIN EXECUTE format(\'ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;\', tbl); EXCEPTION WHEN duplicate_object THEN NULL; END; END LOOP; END $$;'
  ].join('\n');

  function loadCfg() {
    var d = {
      url: '',
      anonKey: '',
      enabled: true,
      realtime: true,
      sheetMode: 'eod',       // 'eod' (cuối ngày) | 'instant' (tức thời kiểu cũ)
      eodTime: '22:00',       // HH:MM đồng bộ cuối ngày
      eodAuto: true,          // tự động đồng bộ cuối ngày khi app mở
      eodCatchup: true,       // tự động đồng bộ bù nếu hôm qua chưa đồng bộ
      lastSbSyncAt: 0,
      lastEodDate: '',
      lastEodAt: 0,
      eodDirtyCount: 0,
      serverEodAt: 0,
      serverEodHour: 22
    };
    try {
      var s = JSON.parse(localStorage.getItem(SB_CFG_KEY) || '{}');
      Object.keys(s).forEach(function (k) { if (k in d) d[k] = s[k]; });
    } catch (e) {}
    return d;
  }

  var cfg = loadCfg();
  function saveCfg() {
    try { localStorage.setItem(SB_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function loadQueue() {
    try {
      var q = JSON.parse(localStorage.getItem(SB_QUEUE_KEY) || '{}');
      return { upsert: q.upsert || {}, del: q.del || {} };
    } catch (e) { return { upsert: {}, del: {} }; }
  }
  var queue = loadQueue();
  function saveQueue() {
    try { localStorage.setItem(SB_QUEUE_KEY, JSON.stringify(queue)); } catch (e) {}
  }

  function loadSbBase() {
    try { return JSON.parse(localStorage.getItem(SB_BASE_KEY) || 'null'); } catch (e) { return null; }
  }
  function saveSbBase(f) {
    try { localStorage.setItem(SB_BASE_KEY, JSON.stringify(f)); } catch (e) {}
  }

  var sbState = {
    status: 'idle',        // 'idle' | 'syncing' | 'ok' | 'offline' | 'error' | 'unconfigured'
    message: '',
    realtimeState: 'off',  // 'off' | 'connecting' | 'connected' | 'error'
    pushTimer: null,
    pushing: false,
    again: false,
    client: null,
    channel: null,
    sdkLoading: null,
    recentEcho: {},
    eodBusy: false
  };

  function isConfigured() {
    return !!(cfg.enabled && cfg.url && cfg.anonKey && /^https?:\/\//i.test(cfg.url.trim()));
  }

  function cleanUrl() {
    return String(cfg.url || '').trim().replace(/\/+$/, '');
  }

  function isJwtKey(k) {
    var s = String(k || '').trim();
    return s.indexOf('eyJ') === 0 && s.split('.').length === 3;
  }

  function restHeaders(extra) {
    var key = String(cfg.anonKey || '').trim();
    var h = {
      'apikey': key,
      'Content-Type': 'application/json'
    };
    // Khóa mới sb_publishable_... KHÔNG phải JWT nên chỉ gửi qua header apikey;
    // khóa legacy anon (eyJ...) mới gửi kèm Authorization: Bearer.
    if (isJwtKey(key)) {
      h['Authorization'] = 'Bearer ' + key;
    }
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }

  function fmtHMS(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' +
      String(d.getMinutes()).padStart(2, '0') + ':' +
      String(d.getSeconds()).padStart(2, '0');
  }

  function fmtShortDT(ms) {
    if (!ms) return 'Chưa có';
    var d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') +
      ' ' + d.getDate() + '/' + (d.getMonth() + 1);
  }

  function queueCount() {
    return Object.keys(queue.upsert).length + Object.keys(queue.del).length;
  }

  function updateStatusUI() {
    var badge = document.getElementById('sb-live-pill');
    var sbText = document.getElementById('sb-status-text');
    var eodText = document.getElementById('eod-status-text');
    var topBadge = document.getElementById('topbar-sync-badge');

    var dot = '#94a3b8', label = 'Chưa bật Supabase', sub = '';
    if (!isConfigured()) {
      dot = '#94a3b8';
      label = 'Chưa kết nối Supabase';
      sub = 'Cài đặt → Đồng bộ Supabase';
    } else if (!navigator.onLine) {
      dot = '#f59e0b';
      var qc = queueCount();
      label = 'Offline' + (qc ? ' (' + qc + ' chờ gửi)' : '');
      sub = 'Tự gửi khi có mạng';
    } else if (sbState.status === 'syncing') {
      dot = '#6366f1';
      label = 'Đang đồng bộ Supabase…';
      sub = sbState.message || 'Gửi thay đổi tức thời';
    } else if (sbState.status === 'error') {
      dot = '#ef4444';
      label = 'Lỗi Supabase';
      sub = sbState.message || 'Kiểm tra URL/Key hoặc SQL';
    } else {
      dot = '#10b981';
      var rt = sbState.realtimeState === 'connected' ? ' · Realtime' : '';
      label = 'Supabase tức thời' + rt;
      sub = cfg.lastSbSyncAt ? ('Cập nhật ' + fmtHMS(cfg.lastSbSyncAt)) : 'Sẵn sàng đồng bộ';
    }

    var eodSummary = '';
    if (typeof settings !== 'undefined' && settings.gasUrl) {
      if (cfg.sheetMode === 'eod') {
        eodSummary = 'Sheet cuối ngày ' + (cfg.eodTime || '22:00');
        if (cfg.eodDirtyCount > 0) eodSummary += ' · ' + cfg.eodDirtyCount + ' thay đổi chờ';
        else if (cfg.lastEodAt) eodSummary += ' · Đã sao lưu ' + fmtShortDT(cfg.lastEodAt);
      } else {
        eodSummary = 'Sheet: tức thời';
      }
    } else {
      eodSummary = 'Chưa gắn Google Sheet';
    }

    if (badge) {
      badge.innerHTML =
        '<div style="display:flex;align-items:center;gap:7px">' +
          '<span class="sb-dot' + (sbState.status === 'syncing' ? ' pulse' : '') + '" style="background:' + dot + '"></span>' +
          '<div style="min-width:0;flex:1">' +
            '<div style="font-size:11.5px;font-weight:700;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escH(label) + '</div>' +
            '<div style="font-size:10px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escH(sub || eodSummary) + '</div>' +
          '</div>' +
        '</div>' +
        '<div style="margin-top:5px;padding-top:5px;border-top:1px solid rgba(255,255,255,.08);font-size:10px;color:#cbd5e1;display:flex;align-items:center;justify-content:space-between;gap:4px">' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">&#128202; ' + escH(eodSummary) + '</span>' +
        '</div>';
    }

    if (topBadge) {
      topBadge.innerHTML =
        '<span class="sb-dot' + (sbState.status === 'syncing' ? ' pulse' : '') + '" style="background:' + dot + '"></span>' +
        '<span>' + escH(label) + '</span>';
      topBadge.title = (sub ? sub + ' | ' : '') + eodSummary;
    }

    if (sbText) {
      sbText.innerHTML = '<span class="sb-dot" style="background:' + dot + ';display:inline-block;margin-right:6px"></span><b>' + escH(label) + '</b>' + (sub ? ' — ' + escH(sub) : '');
    }

    if (eodText) {
      var eodInfo = 'Chế độ: <b>' + (cfg.sheetMode === 'eod' ? ('Cuối ngày lúc ' + escH(cfg.eodTime || '22:00')) : 'Tức thời') + '</b>';
      if (cfg.lastEodAt) eodInfo += ' · Lần sao lưu gần nhất: <b>' + fmtShortDT(cfg.lastEodAt) + '</b>';
      if (cfg.eodDirtyCount > 0) eodInfo += ' · <span style="color:#d97706;font-weight:700">Có ' + cfg.eodDirtyCount + ' thay đổi chờ đồng bộ cuối ngày</span>';
      else if (cfg.lastEodDate === todayISO()) eodInfo += ' · <span style="color:#15803d;font-weight:700">✓ Đã sao lưu hôm nay</span>';
      eodText.innerHTML = eodInfo;
    }
  }

  // ---------- Chuyển đổi định dạng App <-> Bảng Supabase ----------
  function roomToRow(r, idx) {
    return {
      id: String(r.id),
      name: String(r.name || r.id),
      floor: Number(r.floor) || 1,
      status: String(r.status || 'Trống'),
      customer_id: String(r.customerId || ''),
      price: String(r.price || '0'),
      deposit: String(r.deposit || '0'),
      start_date: String(r.startDate || ''),
      end_date: String(r.endDate || ''),
      assets: Array.isArray(r.assets) ? r.assets : [],
      other_fees: Array.isArray(r.otherFees) ? r.otherFees : [],
      sort_order: typeof idx === 'number' ? idx : 0,
      updated_at: new Date().toISOString()
    };
  }
  function rowToRoom(r) {
    return {
      id: String(r.id),
      name: String(r.name || r.id),
      floor: Number(r.floor) || 1,
      status: String(r.status || 'Trống'),
      customerId: String(r.customer_id || ''),
      price: String(r.price || '0'),
      deposit: String(r.deposit || '0'),
      startDate: String(r.start_date || ''),
      endDate: String(r.end_date || ''),
      assets: Array.isArray(r.assets) ? r.assets : [],
      otherFees: Array.isArray(r.other_fees) ? r.other_fees : []
    };
  }

  function custToRow(c) {
    return {
      id: String(c.id),
      name: String(c.name || ''),
      phone: String(c.phone || ''),
      cccd: String(c.cccd || ''),
      dob: String(c.dob || ''),
      gender: String(c.gender || 'Nam'),
      issue_date: String(c.issueDate || ''),
      issue_place: String(c.issuePlace || ''),
      school: String(c.school || ''),
      address: String(c.address || ''),
      note: String(c.note || ''),
      updated_at: new Date().toISOString()
    };
  }
  function rowToCust(c) {
    return {
      id: String(c.id),
      name: String(c.name || ''),
      phone: String(c.phone || ''),
      cccd: String(c.cccd || ''),
      dob: String(c.dob || ''),
      gender: String(c.gender || 'Nam'),
      issueDate: String(c.issue_date || ''),
      issuePlace: String(c.issue_place || ''),
      school: String(c.school || ''),
      address: String(c.address || ''),
      note: String(c.note || '')
    };
  }

  function bookingToRow(b) {
    return {
      id: String(b.id),
      room_id: String(b.roomId || ''),
      customer_id: String(b.customerId || ''),
      guest_name: String(b.guestName || ''),
      start_date: String(b.startDate || ''),
      end_date: String(b.endDate || ''),
      monthly_price: String(b.monthlyPrice || '0'),
      deposit: String(b.deposit || '0'),
      status: String(b.status || 'staying'),
      note: String(b.note || ''),
      updated_at: new Date().toISOString()
    };
  }
  function rowToBooking(b) {
    return {
      id: String(b.id),
      roomId: String(b.room_id || ''),
      customerId: String(b.customer_id || ''),
      guestName: String(b.guest_name || ''),
      startDate: String(b.start_date || ''),
      endDate: String(b.end_date || ''),
      monthlyPrice: String(b.monthly_price || '0'),
      deposit: String(b.deposit || '0'),
      status: String(b.status || 'staying'),
      note: String(b.note || '')
    };
  }

  function parseUtilFlatKey(rest) {
    // rest có dạng "roomId:month" (năm hiện tại) hoặc "roomId:2027-1"
    var j = rest.lastIndexOf(':');
    var rid = rest.slice(0, j);
    var mk = rest.slice(j + 1);
    var y = new Date().getFullYear(), m = Number(mk);
    if (mk.indexOf('-') > 0) {
      var p = mk.split('-');
      y = Number(p[0]) || y;
      m = Number(p[1]) || 1;
    }
    return { rid: rid, year: y, month: m, rowId: rid + ':' + y + ':' + m, mk: mk };
  }

  // ---------- Gọi REST PostgREST tới Supabase ----------
  async function sbRest(path, opts) {
    opts = opts || {};
    var res = await fetch(cleanUrl() + '/rest/v1/' + path, {
      method: opts.method || 'GET',
      headers: restHeaders(opts.headers),
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      keepalive: !!opts.keepalive
    });
    if (!res.ok) {
      var txt = '';
      try { txt = await res.text(); } catch (e) {}
      var msg = 'HTTP ' + res.status;
      try {
        var j = JSON.parse(txt);
        if (j && (j.message || j.hint)) msg += ': ' + (j.message || j.hint);
      } catch (e) { if (txt) msg += ': ' + txt.slice(0, 120); }
      throw new Error(msg);
    }
    if (res.status === 204) return null;
    var ct = res.headers.get('content-type') || '';
    if (ct.indexOf('application/json') >= 0) return res.json();
    return null;
  }

  async function sbUpsert(table, rows, keepalive) {
    if (!rows || !rows.length) return;
    var now = Date.now();
    rows.forEach(function (r) {
      var pk = r.id !== undefined ? r.id : r.key;
      if (pk !== undefined) sbState.recentEcho[table + ':' + pk] = now;
    });
    var col = table === 'tro_kv' ? 'key' : 'id';
    await sbRest(table + '?on_conflict=' + encodeURIComponent(col), {
      method: 'POST',
      headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: rows,
      keepalive: !!keepalive && JSON.stringify(rows).length < 55000
    });
  }

  async function sbDeleteIds(table, ids) {
    if (!ids || !ids.length) return;
    var col = table === 'tro_kv' ? 'key' : 'id';
    var now = Date.now();
    ids.forEach(function (id) { sbState.recentEcho[table + ':' + id] = now; });
    // PostgREST hỗ trợ in.("a","b")
    var list = ids.map(function (x) { return '"' + String(x).replace(/"/g, '\\"') + '"'; }).join(',');
    await sbRest(table + '?' + col + '=in.(' + encodeURIComponent(list) + ')', {
      method: 'DELETE',
      headers: { 'Prefer': 'return=minimal' }
    });
  }

  // ---------- Đẩy tức thời các dòng thay đổi (Delta Instant Push) ----------
  function enqueueChanges(changedKeys, deletedKeys) {
    var touched = 0;
    (changedKeys || []).forEach(function (k) {
      delete queue.del[k];
      queue.upsert[k] = 1;
      touched++;
    });
    (deletedKeys || []).forEach(function (k) {
      delete queue.upsert[k];
      queue.del[k] = 1;
      touched++;
    });
    if (!touched) return;
    cfg.eodDirtyCount = (cfg.eodDirtyCount || 0) + touched;
    saveCfg();
    saveQueue();
    updateStatusUI();
    if (isConfigured()) schedulePush(260);
  }

  function schedulePush(ms) {
    clearTimeout(sbState.pushTimer);
    sbState.pushTimer = setTimeout(function () { flushQueue(false); }, ms || 0);
  }

  async function flushQueue(keepalive) {
    if (!isConfigured()) return;
    if (!queueCount()) return;
    if (!navigator.onLine) {
      sbState.status = 'offline';
      updateStatusUI();
      return;
    }
    if (sbState.pushing) { sbState.again = true; return; }
    sbState.pushing = true;
    sbState.status = 'syncing';
    sbState.message = 'Đang gửi ' + queueCount() + ' thay đổi…';
    updateStatusUI();

    var snapUp = Object.keys(queue.upsert);
    var snapDel = Object.keys(queue.del);
    try {
      var data = getFullStateData();
      var roomIdx = {}, roomById = {}, custById = {}, bookById = {};
      (data.rooms || []).forEach(function (r, idx) { roomIdx[r.id] = idx; roomById[r.id] = r; });
      (data.customers || []).forEach(function (c) { custById[c.id] = c; });
      (data.bookings || []).forEach(function (b) { bookById[b.id] = b; });

      var up = { tro_rooms: [], tro_customers: [], tro_bookings: [], tro_utilities: [], tro_payments: [], tro_kv: [] };
      var del = { tro_rooms: [], tro_customers: [], tro_bookings: [], tro_utilities: [], tro_payments: [], tro_kv: [] };
      var kvDone = {};

      snapUp.forEach(function (k) {
        var i = k.indexOf(':'), pre = k.slice(0, i), rest = k.slice(i + 1);
        if (pre === 'room' && roomById[rest]) up.tro_rooms.push(roomToRow(roomById[rest], roomIdx[rest]));
        else if (pre === 'cust' && custById[rest]) up.tro_customers.push(custToRow(custById[rest]));
        else if (pre === 'book' && bookById[rest]) up.tro_bookings.push(bookingToRow(bookById[rest]));
        else if (pre === 'util') {
          var uinfo = parseUtilFlatKey(rest);
          var cell = (data.utilities && data.utilities[uinfo.rid] && data.utilities[uinfo.rid][uinfo.mk]) || { e: '', w: '' };
          up.tro_utilities.push({
            id: uinfo.rowId, room_id: uinfo.rid, year: uinfo.year, month: uinfo.month,
            electric: String(cell.e != null ? cell.e : ''), water: String(cell.w != null ? cell.w : ''),
            updated_at: new Date().toISOString()
          });
        } else if (pre === 'pay' && data.payments && data.payments[rest]) {
          var p = data.payments[rest];
          up.tro_payments.push({
            id: rest, room_id: String(p.roomId || ''), month: Number(p.month) || 0,
            year: Number(p.year) || new Date().getFullYear(), amount: Number(p.amount) || 0,
            paid_at: String(p.paidAt || ''), updated_at: new Date().toISOString()
          });
        } else if (pre === 'state') {
          if (!kvDone.stateBills) {
            kvDone.stateBills = 1;
            up.tro_kv.push({ key: 'stateBills', value: data.stateBills || {}, updated_at: new Date().toISOString() });
          }
        } else if (pre === 'k') {
          if (!kvDone[rest]) {
            kvDone[rest] = 1;
            var val = data[rest];
            if (rest === 'settings') { val = Object.assign({}, val); delete val.gasUrl; }
            up.tro_kv.push({ key: rest, value: val !== undefined ? val : null, updated_at: new Date().toISOString() });
          }
        }
      });

      snapDel.forEach(function (k) {
        var i = k.indexOf(':'), pre = k.slice(0, i), rest = k.slice(i + 1);
        if (pre === 'room') del.tro_rooms.push(rest);
        else if (pre === 'cust') del.tro_customers.push(rest);
        else if (pre === 'book') del.tro_bookings.push(rest);
        else if (pre === 'util') del.tro_utilities.push(parseUtilFlatKey(rest).rowId);
        else if (pre === 'pay') del.tro_payments.push(rest);
        else if (pre === 'state') {
          if (!kvDone.stateBills) {
            kvDone.stateBills = 1;
            up.tro_kv.push({ key: 'stateBills', value: data.stateBills || {}, updated_at: new Date().toISOString() });
          }
        } else if (pre === 'k') del.tro_kv.push(rest);
      });

      var jobs = [];
      Object.keys(up).forEach(function (t) { if (up[t].length) jobs.push(sbUpsert(t, up[t], keepalive)); });
      Object.keys(del).forEach(function (t) { if (del[t].length) jobs.push(sbDeleteIds(t, del[t])); });
      await Promise.all(jobs);

      // Xóa các key đã gửi thành công khỏi hàng đợi
      snapUp.forEach(function (k) { delete queue.upsert[k]; });
      snapDel.forEach(function (k) { delete queue.del[k]; });
      saveQueue();

      saveSbBase(syncFlatten(getFullStateData()));
      cfg.lastSbSyncAt = Date.now();
      saveCfg();
      sbState.status = 'ok';
      sbState.message = '';
    } catch (err) {
      console.error('[Supabase Push]', err);
      sbState.status = 'error';
      sbState.message = err && err.message ? err.message : String(err);
    } finally {
      sbState.pushing = false;
      updateStatusUI();
      if (sbState.again && queueCount()) {
        sbState.again = false;
        schedulePush(400);
      }
    }
  }

  // ---------- Đọc toàn bộ từ Supabase ----------
  async function fetchRemoteState() {
    var results = await Promise.all([
      sbRest('tro_rooms?select=*&order=sort_order.asc,id.asc'),
      sbRest('tro_customers?select=*'),
      sbRest('tro_bookings?select=*'),
      sbRest('tro_utilities?select=*'),
      sbRest('tro_payments?select=*'),
      sbRest('tro_kv?select=*')
    ]);
    var rRows = results[0] || [], cRows = results[1] || [], bRows = results[2] || [],
        uRows = results[3] || [], pRows = results[4] || [], kRows = results[5] || [];

    var empty = !rRows.length && !cRows.length && !bRows.length && !uRows.length && !pRows.length && !kRows.length;
    var times = { rooms: {}, customers: {}, bookings: {}, util: {}, pay: {}, blob: 0 };
    var curYear = new Date().getFullYear();

    var data = {
      rooms: rRows.map(function (r) { times.rooms[r.id] = Date.parse(r.updated_at || '') || 0; return rowToRoom(r); }),
      customers: cRows.map(function (c) { times.customers[c.id] = Date.parse(c.updated_at || '') || 0; return rowToCust(c); }),
      bookings: bRows.map(function (b) { times.bookings[b.id] = Date.parse(b.updated_at || '') || 0; return rowToBooking(b); }),
      utilities: {},
      payments: {},
      stateBills: {}
    };

    uRows.forEach(function (u) {
      if (!u.room_id || !u.month) return;
      data.utilities[u.room_id] = data.utilities[u.room_id] || {};
      var mk = Number(u.year) === curYear ? String(u.month) : (u.year + '-' + u.month);
      data.utilities[u.room_id][mk] = { e: String(u.electric || ''), w: String(u.water || '') };
      var ut = Date.parse(u.updated_at || '') || 0;
      times.util[u.room_id + ':' + mk] = ut;
      times.util[u.room_id] = Math.max(times.util[u.room_id] || 0, ut);
    });

    pRows.forEach(function (p) {
      if (!p.id) return;
      data.payments[p.id] = {
        amount: Number(p.amount) || 0,
        paidAt: String(p.paid_at || ''),
        month: Number(p.month) || 0,
        year: Number(p.year) || curYear,
        roomId: String(p.room_id || '')
      };
      times.pay[p.id] = Date.parse(p.updated_at || '') || 0;
    });

    kRows.forEach(function (row) {
      if (!row || !row.key) return;
      data[row.key] = row.value;
      var kt = Date.parse(row.updated_at || '') || 0;
      if (kt > times.blob) times.blob = kt;
    });

    return { empty: empty, data: data, times: times };
  }

  // ---------- Đồng bộ 2 chiều thông minh với Supabase ----------
  async function smartSync(manual) {
    if (!isConfigured()) {
      if (manual) showToast('Vui lòng nhập Supabase Project URL và Anon Key!', 'error');
      return false;
    }
    if (!navigator.onLine) {
      sbState.status = 'offline';
      updateStatusUI();
      if (manual) showToast('Đang offline — sẽ đồng bộ Supabase khi có mạng', 'info');
      return false;
    }
    // Gửi hết hàng đợi offline trước
    if (queueCount()) await flushQueue(false);

    sbState.status = 'syncing';
    sbState.message = 'Đang đồng bộ 2 chiều…';
    updateStatusUI();

    try {
      var remote = await fetchRemoteState();
      var localData = getFullStateData();
      var localFlat = syncFlatten(localData);

      if (remote.empty) {
        await pushAllInternal(localData, false);
        saveSbBase(localFlat);
        cfg.lastSbSyncAt = Date.now();
        saveCfg();
        sbState.status = 'ok'; sbState.message = '';
        updateStatusUI();
        if (manual) showToast('Đã khởi tạo & đẩy toàn bộ dữ liệu lên Supabase!', 'success');
        return true;
      }

      var base = loadSbBase() || {};
      var remoteFlat = syncFlatten(remote.data);
      var merged = syncMerge(base, localFlat, remoteFlat, remote.times, Date.now());

      if (!syncSame(merged, localFlat)) {
        syncApply(syncUnflatten(merged, localData, remote.data));
      }

      // Tính phần khác nhau giữa merged và remote để đẩy ngược lên Supabase
      var diffUp = [], diffDel = [];
      var allKeys = {};
      Object.keys(merged).concat(Object.keys(remoteFlat)).forEach(function (k) { allKeys[k] = 1; });
      Object.keys(allKeys).forEach(function (k) {
        if (merged[k] === remoteFlat[k]) return;
        if (merged[k] !== undefined) diffUp.push(k);
        else diffDel.push(k);
      });

      if (diffUp.length || diffDel.length) {
        diffUp.forEach(function (k) { queue.upsert[k] = 1; });
        diffDel.forEach(function (k) { queue.del[k] = 1; });
        saveQueue();
        await flushQueue(false);
      } else {
        saveSbBase(merged);
        cfg.lastSbSyncAt = Date.now();
        saveCfg();
        sbState.status = 'ok'; sbState.message = '';
        updateStatusUI();
      }

      if (manual) showToast('Đã đồng bộ 2 chiều với Supabase!', 'success');
      return true;
    } catch (err) {
      console.error('[Supabase Sync]', err);
      sbState.status = 'error';
      sbState.message = err && err.message ? err.message : String(err);
      updateStatusUI();
      if (manual) showToast('Lỗi Supabase: ' + sbState.message, 'error');
      return false;
    }
  }

  async function pushAllInternal(data, wipeExtra) {
    var curYear = new Date().getFullYear();
    var rRows = (data.rooms || []).map(function (r, idx) { return roomToRow(r, idx); });
    var cRows = (data.customers || []).map(custToRow);
    var bRows = (data.bookings || []).map(bookingToRow);
    var uRows = [];
    var u = data.utilities || {};
    Object.keys(u).forEach(function (rid) {
      Object.keys(u[rid] || {}).forEach(function (mk) {
        var cell = u[rid][mk];
        if (!cell || (cell.e === '' && cell.w === '')) return;
        var y = curYear, m = Number(mk);
        if (mk.indexOf('-') > 0) { var sp = mk.split('-'); y = Number(sp[0]) || curYear; m = Number(sp[1]) || 1; }
        if (!(m >= 1 && m <= 12)) return;
        uRows.push({
          id: rid + ':' + y + ':' + m, room_id: rid, year: y, month: m,
          electric: String(cell.e != null ? cell.e : ''), water: String(cell.w != null ? cell.w : ''),
          updated_at: new Date().toISOString()
        });
      });
    });
    var pRows = Object.keys(data.payments || {}).map(function (k) {
      var p = data.payments[k];
      return {
        id: k, room_id: String(p.roomId || ''), month: Number(p.month) || 0,
        year: Number(p.year) || curYear, amount: Number(p.amount) || 0,
        paid_at: String(p.paidAt || ''), updated_at: new Date().toISOString()
      };
    });
    var kRows = [{ key: 'stateBills', value: data.stateBills || {}, updated_at: new Date().toISOString() }];
    SYNC_KEYS.forEach(function (k) {
      if (data[k] === undefined) return;
      var v = data[k];
      if (k === 'settings') { v = Object.assign({}, v); delete v.gasUrl; }
      kRows.push({ key: k, value: v, updated_at: new Date().toISOString() });
    });

    if (wipeExtra) {
      var curRemote = await fetchRemoteState();
      var remDel = [];
      function diffIds(remoteArr, localIds) {
        var set = {}; localIds.forEach(function (x) { set[x] = 1; });
        return remoteArr.filter(function (x) { return !set[x]; });
      }
      var delR = diffIds(curRemote.data.rooms.map(function (x) { return x.id; }), rRows.map(function (x) { return x.id; }));
      var delC = diffIds(curRemote.data.customers.map(function (x) { return x.id; }), cRows.map(function (x) { return x.id; }));
      var delB = diffIds(curRemote.data.bookings.map(function (x) { return x.id; }), bRows.map(function (x) { return x.id; }));
      var delP = diffIds(Object.keys(curRemote.data.payments || {}), pRows.map(function (x) { return x.id; }));
      if (delR.length) remDel.push(sbDeleteIds('tro_rooms', delR));
      if (delC.length) remDel.push(sbDeleteIds('tro_customers', delC));
      if (delB.length) remDel.push(sbDeleteIds('tro_bookings', delB));
      if (delP.length) remDel.push(sbDeleteIds('tro_payments', delP));
      if (remDel.length) await Promise.all(remDel);
    }

    await Promise.all([
      sbUpsert('tro_rooms', rRows),
      sbUpsert('tro_customers', cRows),
      sbUpsert('tro_bookings', bRows),
      sbUpsert('tro_utilities', uRows),
      sbUpsert('tro_payments', pRows),
      sbUpsert('tro_kv', kRows)
    ]);
  }

  async function pushAllManual() {
    if (!isConfigured()) { showToast('Chưa cấu hình Supabase URL & Anon Key!', 'error'); return; }
    if (!confirm('Đẩy toàn bộ dữ liệu trên máy này ghi đè lên Supabase?')) return;
    sbState.status = 'syncing'; sbState.message = 'Đang đẩy toàn bộ…'; updateStatusUI();
    try {
      var full = getFullStateData();
      await pushAllInternal(full, true);
      queue = { upsert: {}, del: {} }; saveQueue();
      saveSbBase(syncFlatten(full));
      cfg.lastSbSyncAt = Date.now(); saveCfg();
      sbState.status = 'ok'; sbState.message = ''; updateStatusUI();
      showToast('Đã đẩy toàn bộ dữ liệu lên Supabase!', 'success');
    } catch (e) {
      sbState.status = 'error'; sbState.message = e.message || String(e); updateStatusUI();
      showToast('Lỗi đẩy Supabase: ' + sbState.message, 'error');
    }
  }

  async function pullAllManual() {
    if (!isConfigured()) { showToast('Chưa cấu hình Supabase URL & Anon Key!', 'error'); return; }
    if (!confirm('Tải toàn bộ dữ liệu từ Supabase về thay thế dữ liệu hiện tại trên máy?')) return;
    sbState.status = 'syncing'; sbState.message = 'Đang tải từ Supabase…'; updateStatusUI();
    try {
      var remote = await fetchRemoteState();
      if (remote.empty) { showToast('Supabase hiện chưa có dữ liệu.', 'info'); sbState.status = 'ok'; updateStatusUI(); return; }
      var gas = settings.gasUrl;
      remote.data.settings = Object.assign({}, remote.data.settings || settings, { gasUrl: gas });
      syncApply(remote.data);
      queue = { upsert: {}, del: {} }; saveQueue();
      saveSbBase(syncFlatten(getFullStateData()));
      cfg.lastSbSyncAt = Date.now(); saveCfg();
      sbState.status = 'ok'; sbState.message = ''; updateStatusUI();
      showToast('Đã tải toàn bộ dữ liệu từ Supabase!', 'success');
    } catch (e) {
      sbState.status = 'error'; sbState.message = e.message || String(e); updateStatusUI();
      showToast('Lỗi tải Supabase: ' + sbState.message, 'error');
    }
  }

  async function testConnection() {
    if (!cfg.url || !cfg.anonKey) { showToast('Nhập Project URL và Publishable Key trước khi kiểm tra!', 'error'); return; }
    if (String(cfg.anonKey).trim().indexOf('sb_secret_') === 0) {
      showToast('Không dùng Secret key (sb_secret_...) trên trình duyệt! Hãy dùng Publishable key (sb_publishable_...).', 'error');
      return;
    }
    showToast('Đang kiểm tra kết nối Supabase…', 'info');
    try {
      await sbRest('tro_rooms?select=id&limit=1');
      sbState.status = 'ok'; sbState.message = '';
      updateStatusUI();
      showToast('Kết nối Supabase thành công! Đã tìm thấy các bảng dữ liệu.', 'success');
      connectRealtime();
    } catch (e) {
      sbState.status = 'error'; sbState.message = e.message || String(e);
      updateStatusUI();
      var hint = /404|does not exist|relation/i.test(sbState.message)
        ? ' (Bạn cần chạy file SQL khởi tạo trong Supabase SQL Editor trước!)' : '';
      showToast('Kết nối thất bại: ' + sbState.message + hint, 'error');
    }
  }

  // ---------- Realtime WebSocket (nhận thay đổi tức thời từ thiết bị khác) ----------
  function ensureSdk() {
    if (window.supabase && typeof window.supabase.createClient === 'function') return Promise.resolve(window.supabase);
    if (sbState.sdkLoading) return sbState.sdkLoading;
    sbState.sdkLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = SB_SDK_CDN;
      s.async = true;
      s.onload = function () {
        if (window.supabase && typeof window.supabase.createClient === 'function') resolve(window.supabase);
        else reject(new Error('Supabase SDK không khởi tạo được'));
      };
      s.onerror = function () { reject(new Error('Không tải được Supabase Realtime SDK')); };
      document.head.appendChild(s);
    }).catch(function (e) { sbState.sdkLoading = null; throw e; });
    return sbState.sdkLoading;
  }

  function disconnectRealtime() {
    if (sbState.channel && sbState.client) {
      try { sbState.client.removeChannel(sbState.channel); } catch (e) {}
    }
    sbState.channel = null;
    sbState.client = null;
    sbState.realtimeState = 'off';
    updateStatusUI();
  }

  function applyRealtimeEvent(payload) {
    if (!payload || !payload.table) return;
    var table = payload.table;
    var ev = payload.eventType;
    var rec = ev === 'DELETE' ? payload.old : payload.new;
    if (!rec) return;
    var pk = table === 'tro_kv' ? rec.key : rec.id;
    // Bỏ qua echo từ chính trình duyệt này vừa ghi
    var echoTs = sbState.recentEcho[table + ':' + pk];
    if (echoTs && Date.now() - echoTs < 2500) return;

    var curYear = new Date().getFullYear();
    var changed = false;

    syncApplying = true;
    try {
      if (table === 'tro_rooms') {
        if (ev === 'DELETE') {
          rooms = rooms.filter(function (r) { return r.id !== pk; });
          changed = true;
        } else {
          var rm = rowToRoom(rec);
          var ri = rooms.findIndex(function (r) { return r.id === rm.id; });
          if (ri >= 0) rooms[ri] = rm; else rooms.push(rm);
          initUtilities();
          changed = true;
        }
      } else if (table === 'tro_customers') {
        if (ev === 'DELETE') {
          customers = customers.filter(function (c) { return c.id !== pk; });
          changed = true;
        } else {
          var cu = rowToCust(rec);
          var ci = customers.findIndex(function (c) { return c.id === cu.id; });
          if (ci >= 0) customers[ci] = cu; else customers.push(cu);
          changed = true;
        }
      } else if (table === 'tro_bookings') {
        if (ev === 'DELETE') {
          bookings = bookings.filter(function (b) { return b.id !== pk; });
          changed = true;
        } else {
          var bk = rowToBooking(rec);
          var bi = bookings.findIndex(function (b) { return b.id === bk.id; });
          if (bi >= 0) bookings[bi] = bk; else bookings.push(bk);
          changed = true;
        }
      } else if (table === 'tro_utilities') {
        if (rec.room_id && rec.month) {
          var mk = Number(rec.year) === curYear ? String(rec.month) : (rec.year + '-' + rec.month);
          utilities[rec.room_id] = utilities[rec.room_id] || {};
          if (ev === 'DELETE') utilities[rec.room_id][mk] = { e: '', w: '' };
          else utilities[rec.room_id][mk] = { e: String(rec.electric || ''), w: String(rec.water || '') };
          changed = true;
        }
      } else if (table === 'tro_payments') {
        if (ev === 'DELETE') { delete payments[pk]; changed = true; }
        else {
          payments[pk] = {
            amount: Number(rec.amount) || 0, paidAt: String(rec.paid_at || ''),
            month: Number(rec.month) || 0, year: Number(rec.year) || curYear, roomId: String(rec.room_id || '')
          };
          changed = true;
        }
      } else if (table === 'tro_kv' && ev !== 'DELETE') {
        var kvKey = rec.key, kvVal = rec.value;
        if (kvKey === 'settings' && kvVal) { settings = Object.assign({}, settings, kvVal, { gasUrl: settings.gasUrl }); changed = true; }
        else if (kvKey === 'stateBills') { stateBills = asObj(kvVal); changed = true; }
        else if (kvKey === 'financeExpenses') { financeExpenses = kvVal || []; changed = true; }
        else if (kvKey === 'financeRecurringIncomes') { financeRecurringIncomes = kvVal || []; changed = true; }
        else if (kvKey === 'financeRecurringExpenses') { financeRecurringExpenses = kvVal || []; changed = true; }
        else if (kvKey === 'tasks') { tasks = kvVal || []; changed = true; }
        else if (kvKey === 'contractTemplate') { contractTemplate = kvVal || DEFAULT_TEMPLATE; changed = true; }
        else if (kvKey === 'invoiceTemplates') { invoiceTemplates = kvVal || []; changed = true; }
        else if (kvKey === 'activeInvoiceTemplateId') { activeInvoiceTemplateId = kvVal || 'default'; changed = true; }
      }

      if (changed) {
        var full = getFullStateData();
        localStorage.setItem(LS_KEY, JSON.stringify(full));
        syncPrevFlat = syncFlatten(full);
        saveSbBase(syncPrevFlat);
        cfg.lastSbSyncAt = Date.now();
        saveCfg();

        var ae = document.activeElement, main = document.getElementById('main-content');
        if (ae && main && main.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) {
          syncNeedRender = true;
        } else {
          render();
        }
        updateStatusUI();
      }
    } finally {
      syncApplying = false;
    }
  }

  async function connectRealtime() {
    disconnectRealtime();
    if (!isConfigured() || !cfg.realtime || !navigator.onLine) return;
    sbState.realtimeState = 'connecting';
    updateStatusUI();
    try {
      var lib = await ensureSdk();
      var client = lib.createClient(cleanUrl(), String(cfg.anonKey).trim(), {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      sbState.client = client;
      var ch = client.channel('tro-realtime-all');
      ['tro_rooms', 'tro_customers', 'tro_bookings', 'tro_utilities', 'tro_payments', 'tro_kv'].forEach(function (tbl) {
        ch.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, applyRealtimeEvent);
      });
      ch.subscribe(function (st) {
        if (st === 'SUBSCRIBED') sbState.realtimeState = 'connected';
        else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') sbState.realtimeState = 'error';
        updateStatusUI();
      });
      sbState.channel = ch;
    } catch (e) {
      console.warn('[Supabase Realtime]', e);
      sbState.realtimeState = 'error';
      updateStatusUI();
    }
  }

  // ---------- Đồng bộ Google Sheet CUỐI NGÀY (End-of-Day Scheduler) ----------
  function currentHHMM() {
    var d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  async function runEodSheetSync(reason) {
    if (sbState.eodBusy) return;
    if (!settings || !settings.gasUrl) {
      if (reason === 'manual') showToast('Chưa nhập Link API Google Sheet!', 'error');
      return;
    }
    if (!navigator.onLine) {
      if (reason === 'manual') showToast('Đang offline — không thể đồng bộ Google Sheet', 'error');
      return;
    }
    sbState.eodBusy = true;
    try {
      if (isConfigured()) await flushQueue(false);
      await syncNow(reason === 'manual');
      cfg.lastEodDate = todayISO();
      cfg.lastEodAt = Date.now();
      cfg.eodDirtyCount = 0;
      saveCfg();
      updateStatusUI();
      if (reason === 'scheduled') {
        showToast('Đã tự động đồng bộ cuối ngày lên Google Sheet!', 'success');
      } else if (reason === 'catchup') {
        showToast('Đã đồng bộ bù dữ liệu ngày trước lên Google Sheet!', 'success');
      }
    } finally {
      sbState.eodBusy = false;
    }
  }

  function checkEodSchedule() {
    if (!cfg.eodAuto || cfg.sheetMode !== 'eod') return;
    if (!settings || !settings.gasUrl || !navigator.onLine || sbState.eodBusy) return;
    var today = todayISO();
    if (cfg.lastEodDate === today) return;

    var target = cfg.eodTime || '22:00';
    var nowHM = currentHHMM();
    // 1. Đã đến giờ cuối ngày hôm nay
    if (nowHM >= target) {
      runEodSheetSync('scheduled');
      return;
    }
    // 2. Đồng bộ bù nếu hôm qua (hoặc trước đó) có dữ liệu thay đổi chưa đồng bộ lên Sheet
    if (cfg.eodCatchup && cfg.eodDirtyCount > 0 && cfg.lastEodDate && cfg.lastEodDate < today) {
      runEodSheetSync('catchup');
    }
  }

  // Gửi cấu hình tự động cuối ngày sang Google Apps Script (chạy ngầm trên máy chủ Google)
  async function setupServerEodTrigger() {
    if (!settings || !settings.gasUrl) { showToast('Vui lòng nhập Link API Google Script trước!', 'error'); return; }
    if (!isConfigured()) { showToast('Vui lòng nhập Supabase URL & Anon Key trước!', 'error'); return; }
    var hour = parseInt(String(cfg.eodTime || '22:00').split(':')[0], 10);
    if (isNaN(hour)) hour = 22;
    showToast('Đang cấu hình lịch cuối ngày trên Google Server…', 'info');
    try {
      var res = await fetch(settings.gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'setupSupabaseEod',
          supabaseUrl: cleanUrl(),
          supabaseKey: String(cfg.anonKey).trim(),
          hour: hour,
          enabled: true
        })
      });
      var j = await res.json();
      if (j.status !== 'success') throw new Error(j.message || 'Phản hồi lỗi (hãy cập nhật & triển khai lại Code.gs phiên bản mới)');
      cfg.serverEodAt = Date.now();
      cfg.serverEodHour = j.hour;
      saveCfg();
      render();
      showToast('Đã bật tự động đồng bộ cuối ngày trên Google Server (' + j.hour + ':00–' + ((j.hour + 1) % 24) + ':00 mỗi đêm)!', 'success');
    } catch (e) {
      showToast('Lỗi cài trigger: ' + (e.message || e), 'error');
    }
  }

  async function copySupabaseSQL() {
    var sql = FALLBACK_SQL;
    try {
      var r = await fetch('supabase/schema.sql', { cache: 'no-store' });
      if (r.ok) sql = await r.text();
    } catch (e) {}
    try {
      await navigator.clipboard.writeText(sql);
      showToast('Đã copy toàn bộ SQL khởi tạo Supabase! Dán vào SQL Editor và bấm Run.', 'success');
    } catch (e) {
      prompt('Copy đoạn SQL dưới đây dán vào Supabase SQL Editor:', sql);
    }
  }

  // ---------- Giao diện cài đặt Supabase & Luồng Cuối Ngày ----------
  function renderSupabaseSettings() {
    var configured = isConfigured();
    var h = '<div class="card p-6 border-l-4" style="border-left-color:#3ecf8e">';
    h += '<div class="flex items-center justify-between flex-wrap gap-2 mb-2">';
    h += '<h3 class="font-bold text-lg text-gray-800 flex items-center gap-2">&#9889; Đồng bộ tức thời với Supabase</h3>';
    h += '<span class="badge ' + (configured ? 'badge-green' : 'badge-blue') + '">' + (configured ? 'Đang hoạt động' : 'Chưa cấu hình') + '</span>';
    h += '</div>';
    h += '<p class="text-sm text-gray-500 mb-3">Mọi thao tác sửa phòng, khách, lịch thuê, điện nước, thu tiền trên app sẽ <b>đồng bộ tức thời</b> lên Supabase (và tự cập nhật sang các thiết bị khác qua Realtime). Cuối ngày hệ thống mới đồng bộ tổng hợp lên Google Sheet.</p>';

    h += '<div class="sync-flow-bar mb-4">';
    h += '<div class="sync-flow-node"><strong>&#128241; App Trọ Manager</strong><span>Lưu offline ngay</span></div>';
    h += '<div class="sync-flow-arrow">&#8644; <span>Tức thời (&lt;1s)</span></div>';
    h += '<div class="sync-flow-node accent"><strong>&#9889; Supabase DB</strong><span>Realtime nhiều máy</span></div>';
    h += '<div class="sync-flow-arrow">&#8594; <span>Cuối ngày ' + escH(cfg.eodTime || '22:00') + '</span></div>';
    h += '<div class="sync-flow-node sheet"><strong>&#128202; Google Sheet</strong><span>Sao lưu &amp; báo cáo</span></div>';
    h += '</div>';

    h += '<details class="text-sm text-gray-600 mb-3"><summary class="font-semibold cursor-pointer" style="color:#059669">Hướng dẫn cài Supabase lần đầu (3 phút, miễn phí — hỗ trợ khóa Publishable mới)</summary><ol style="margin:8px 0 0 18px;list-style:decimal;line-height:1.75">' +
      '<li>Tạo dự án miễn phí tại <b>supabase.com</b>.</li>' +
      '<li>Bấm nút <b>📋 Copy SQL khởi tạo bảng</b> bên dưới → mở <b>SQL Editor</b> trong Supabase → dán và bấm <b>Run</b>.</li>' +
      '<li>Vào <b>Project Settings → Data API</b> để copy <b>Project URL</b> (<code>https://xxx.supabase.co</code>).</li>' +
      '<li>Vào <b>Project Settings → API Keys</b> → copy khóa <b>Publishable key</b> (bắt đầu bằng <code>sb_publishable_...</code>) dán vào ô bên dưới. <i>(Không dùng Secret key <code>sb_secret_...</code>. Vẫn tương thích khóa cũ <code>anon</code> nếu bạn đang dùng.)</i></li>' +
      '<li>Bấm <b>Kiểm tra kết nối</b> rồi bấm <b>Đồng bộ 2 chiều ngay</b> (hoặc Đẩy toàn bộ lên Supabase lần đầu).</li></ol></details>';

    h += '<div class="grid g2 gap-3 mb-3">';
    h += '<div><label class="fl">Supabase Project URL</label><input class="form-control" id="sb-url-inp" placeholder="https://xxxxxxxxxxxx.supabase.co" value="' + escH(cfg.url || '') + '" onchange="sbSetCfg(\'url\', this.value)"></div>';
    h += '<div><label class="fl">Supabase Publishable Key (hoặc Anon Key cũ)</label><input type="password" class="form-control" id="sb-key-inp" placeholder="sb_publishable_..." value="' + escH(cfg.anonKey || '') + '" onchange="sbSetCfg(\'anonKey\', this.value)"></div>';
    h += '</div>';

    h += '<div class="flex flex-wrap gap-4 mb-3 text-sm">';
    h += '<label class="flex items-center gap-2 cursor-pointer"><input type="checkbox"' + (cfg.enabled ? ' checked' : '') + ' onchange="sbSetCfg(\'enabled\', this.checked)"> Tự động đồng bộ tức thời khi thay đổi</label>';
    h += '<label class="flex items-center gap-2 cursor-pointer"><input type="checkbox"' + (cfg.realtime ? ' checked' : '') + ' onchange="sbSetCfg(\'realtime\', this.checked)"> Nhận cập nhật Realtime giữa nhiều thiết bị</label>';
    h += '</div>';

    h += '<div id="sb-status-text" class="text-sm mb-3 p-2.5 rounded-lg" style="background:rgba(241,245,249,.8);color:#334155"></div>';

    h += '<div class="flex flex-wrap gap-2">';
    h += '<button class="btn btn-primary btn-sm" onclick="sbTestConnection()">🔌 Kiểm tra kết nối</button>';
    h += '<button class="btn btn-success btn-sm" onclick="sbSmartSync(true)">🔄 Đồng bộ 2 chiều ngay</button>';
    h += '<button class="btn btn-outline btn-sm" onclick="sbCopySQL()">📋 Copy SQL khởi tạo bảng</button>';
    h += '<button class="btn btn-outline btn-sm" onclick="sbPushAll()">⬆️ Đẩy toàn bộ lên Supabase</button>';
    h += '<button class="btn btn-outline btn-sm" onclick="sbPullAll()">⬇️ Tải toàn bộ từ Supabase</button>';
    h += '</div></div>';
    return h;
  }

  function renderEodControlsHTML() {
    var h = '<div class="p-3.5 rounded-xl mb-3" style="background:rgba(236,253,245,.8);border:1px solid #a7f3d0">';
    h += '<div class="font-bold text-sm text-green-800 mb-2">⏰ Lịch đồng bộ Google Sheet cuối ngày</div>';
    h += '<div class="flex flex-wrap items-center gap-3 mb-2 text-sm">';
    h += '<label class="flex items-center gap-1.5 cursor-pointer"><input type="radio" name="sheet-sync-mode" value="eod"' + (cfg.sheetMode === 'eod' ? ' checked' : '') + ' onchange="sbSetCfg(\'sheetMode\', \'eod\')"> <span><b>Chỉ đồng bộ cuối ngày</b> (Khuyên dùng khi có Supabase)</span></label>';
    h += '<label class="flex items-center gap-1.5 cursor-pointer"><input type="radio" name="sheet-sync-mode" value="instant"' + (cfg.sheetMode === 'instant' ? ' checked' : '') + ' onchange="sbSetCfg(\'sheetMode\', \'instant\')"> <span>Đồng bộ tức thời (không cần đợi cuối ngày)</span></label>';
    h += '</div>';
    if (cfg.sheetMode === 'eod') {
      h += '<div class="flex flex-wrap items-center gap-3 text-sm mb-2">';
      h += '<label class="flex items-center gap-2">Giờ đồng bộ cuối ngày: <input type="time" class="form-control" style="width:120px;padding:5px 8px" value="' + escH(cfg.eodTime || '22:00') + '" onchange="sbSetCfg(\'eodTime\', this.value)"></label>';
      h += '<label class="flex items-center gap-2 cursor-pointer"><input type="checkbox"' + (cfg.eodAuto ? ' checked' : '') + ' onchange="sbSetCfg(\'eodAuto\', this.checked)"> Tự chạy khi đến giờ</label>';
      h += '<label class="flex items-center gap-2 cursor-pointer"><input type="checkbox"' + (cfg.eodCatchup ? ' checked' : '') + ' onchange="sbSetCfg(\'eodCatchup\', this.checked)"> Đồng bộ bù hôm sau nếu quên mở app</label>';
      h += '</div>';
      h += '<div class="flex flex-wrap items-center gap-2 mt-2">';
      h += '<button class="btn btn-outline btn-sm" onclick="sbSetupServerEod()" title="Tạo lịch tự kéo Supabase sang Sheet trên Google Server ngay cả khi bạn đã tắt máy">☁️ Bật tự động cuối ngày trên Google Server</button>';
      if (cfg.serverEodAt) {
        h += '<span class="text-xs text-green-700 font-semibold">✓ Google Server tự kéo lúc ' + cfg.serverEodHour + 'h mỗi đêm</span>';
      }
      h += '</div>';
    }
    h += '<div id="eod-status-text" class="text-xs text-gray-600 mt-2"></div>';
    h += '</div>';
    return h;
  }

  function setCfg(key, val) {
    if (key === 'url') val = String(val || '').trim().replace(/\/+$/, '');
    if (key === 'anonKey') {
      val = String(val || '').trim();
      if (val.indexOf('sb_secret_') === 0) {
        showToast('Cảnh báo: Không dùng Secret key (sb_secret_...) trên trình duyệt! Hãy dùng Publishable key (sb_publishable_...).', 'error');
        return;
      }
    }
    cfg[key] = val;
    saveCfg();
    if (key === 'url' || key === 'anonKey') {
      localStorage.removeItem(SB_BASE_KEY);
      if (isConfigured()) { connectRealtime(); smartSync(false); }
      else disconnectRealtime();
    } else if (key === 'enabled' || key === 'realtime') {
      if (isConfigured() && cfg.realtime) connectRealtime();
      else disconnectRealtime();
    }
    updateStatusUI();
    if (typeof activeTab !== 'undefined' && activeTab === 'settings') render();
  }

  function init() {
    updateStatusUI();
    window.addEventListener('online', function () {
      updateStatusUI();
      if (isConfigured()) {
        flushQueue(false).then(function () { connectRealtime(); });
      }
      checkEodSchedule();
    });
    window.addEventListener('offline', function () { updateStatusUI(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        if (queueCount()) flushQueue(true);
      } else {
        if (isConfigured()) {
          if (queueCount()) flushQueue(false);
          else smartSync(false);
        }
        checkEodSchedule();
      }
    });
    window.addEventListener('pagehide', function () {
      if (queueCount()) flushQueue(true);
    });

    if (isConfigured()) {
      setTimeout(function () {
        smartSync(false).then(function () { connectRealtime(); });
      }, 600);
    }
    setInterval(checkEodSchedule, 30000);
    setTimeout(checkEodSchedule, 3500);
  }

  // Xuất API toàn cục cho index.html sử dụng
  window.SBSync = {
    cfg: cfg,
    isConfigured: isConfigured,
    isSheetEodMode: function () { return cfg.sheetMode === 'eod'; },
    enqueueChanges: enqueueChanges,
    flushQueue: flushQueue,
    smartSync: smartSync,
    pushAllManual: pushAllManual,
    pullAllManual: pullAllManual,
    testConnection: testConnection,
    copySupabaseSQL: copySupabaseSQL,
    runEodSheetSync: runEodSheetSync,
    setupServerEodTrigger: setupServerEodTrigger,
    renderSupabaseSettings: renderSupabaseSettings,
    renderEodControlsHTML: renderEodControlsHTML,
    updateStatusUI: updateStatusUI,
    setCfg: setCfg,
    init: init
  };

  window.sbSetCfg = setCfg;
  window.sbTestConnection = testConnection;
  window.sbSmartSync = smartSync;
  window.sbPushAll = pushAllManual;
  window.sbPullAll = pullAllManual;
  window.sbCopySQL = copySupabaseSQL;
  window.sbRunEodNow = function () { runEodSheetSync('manual'); };
  window.sbSetupServerEod = setupServerEodTrigger;
})();
