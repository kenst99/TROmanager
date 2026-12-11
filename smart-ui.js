// =====================================================================
// TRỌ MANAGER — GIAO DIỆN THÔNG MINH CHO NHIỀU DỮ LIỆU (SMART DATA UI)
// =====================================================================
// Bao gồm:
//  - Thanh lệnh nhanh Ctrl+K (tìm phòng, khách, lịch thuê, tác vụ tức thì)
//  - Thu gọn Sidebar & chế độ hiển thị Gọn / Thoáng (Density toggle)
//  - Bộ lọc, tìm kiếm không dấu, phân trang, sắp xếp cho Phòng / Khách / Điện Nước / Hóa Đơn / Công việc
//  - Thêm / Xóa phòng linh hoạt
//  - Master-Detail Split View + xác nhận thu hàng loạt cho Hóa Đơn

(function () {
  var UI_PREF_KEY = 'tro_ui_prefs_v1';
  var prefs = (function () {
    var d = { compact: false, sidebarCollapsed: false, roomsView: 'grid' };
    try {
      var s = JSON.parse(localStorage.getItem(UI_PREF_KEY) || '{}');
      Object.keys(s).forEach(function (k) { if (k in d) d[k] = s[k]; });
    } catch (e) {}
    return d;
  })();
  function savePrefs() { try { localStorage.setItem(UI_PREF_KEY, JSON.stringify(prefs)); } catch (e) {} }

  // Trạng thái lọc cho từng trang
  var uiFilter = {
    roomSearch: '', roomFloor: 'all', roomStatus: 'all', roomSort: 'default',
    custSearch: '', custStatus: 'all', custSort: 'name', custPage: 1, custPageSize: 25,
    utilSearch: '', utilFloor: 'all', utilOnlyRented: false, utilOnlyMissing: false,
    invSearch: '', invStatus: 'all', invFloor: 'all',
    taskSearch: '', taskTag: 'all'
  };

  function normSearch(s) {
    return (typeof vnStrip === 'function' ? vnStrip(String(s || '').toLowerCase()) : String(s || '').toLowerCase()).trim();
  }

  function applyBodyPrefs() {
    document.body.classList.toggle('density-compact', !!prefs.compact);
    var aside = document.querySelector('aside');
    if (aside) aside.classList.toggle('collapsed', !!prefs.sidebarCollapsed);
    var densBtn = document.getElementById('btn-density-toggle');
    if (densBtn) densBtn.textContent = prefs.compact ? '📐 Chế độ: Gọn' : '📐 Chế độ: Thoáng';
  }

  function toggleDensity() {
    prefs.compact = !prefs.compact;
    savePrefs();
    applyBodyPrefs();
  }
  function toggleSidebar() {
    prefs.sidebarCollapsed = !prefs.sidebarCollapsed;
    savePrefs();
    applyBodyPrefs();
  }

  // Cập nhật các huy hiệu số đếm trên Sidebar (hóa đơn chưa thu, công việc tồn đọng)
  function updateSidebarBadges() {
    var activeRooms = rooms.filter(function (r) { return isActiveInMonth(r, selectedMonth, selectedYear); });
    var unpaid = activeRooms.filter(function (r) { return !isPaid(r.id, selectedMonth, selectedYear); }).length;
    var pendingTasks = tasks.filter(function (t) { return !t.isDone; }).length;
    var elInv = document.getElementById('badge-invoices');
    var elTask = document.getElementById('badge-tasks');
    if (elInv) { elInv.textContent = unpaid || ''; elInv.classList.toggle('hidden', !unpaid); }
    if (elTask) { elTask.textContent = pendingTasks || ''; elTask.classList.toggle('hidden', !pendingTasks); }
  }

  // ---------- 1. BẢNG LỆNH NHANH (COMMAND PALETTE — Ctrl+K) ----------
  var cmdOpen = false, cmdIdx = 0, cmdItems = [];

  function openCmdPalette() {
    cmdOpen = true; cmdIdx = 0;
    openModal('overlay-cmd');
    var inp = document.getElementById('cmd-input');
    if (inp) { inp.value = ''; inp.focus(); }
    renderCmdResults('');
  }
  function closeCmdPalette() {
    cmdOpen = false;
    closeModal('overlay-cmd');
  }

  function buildCmdResults(qRaw) {
    var q = normSearch(qRaw);
    var list = [];

    // Tác vụ nhanh
    var actions = [
      { group: 'Tác vụ nhanh', title: '📅 Thêm lịch thuê / Booking mới', sub: 'Mở form đặt phòng & tự tính tiền theo ngày', run: function () { switchTab('calendar'); openBookingModal(); } },
      { group: 'Tác vụ nhanh', title: '👤 Thêm khách hàng mới', sub: 'Tạo hồ sơ khách và liên kết phòng', run: function () { switchTab('customers'); addCustomer(); } },
      { group: 'Tác vụ nhanh', title: '🏠 Thêm phòng mới', sub: 'Thêm phòng vào tầng hiện có hoặc tầng mới', run: function () { switchTab('rooms'); openAddRoomModal(); } },
      { group: 'Tác vụ nhanh', title: '⚡ Đồng bộ tức thời Supabase ngay', sub: 'Gửi & nhận dữ liệu mới nhất từ Supabase', run: function () { if (window.SBSync) SBSync.smartSync(true); } },
      { group: 'Tác vụ nhanh', title: '📊 Đồng bộ Google Sheet ngay', sub: 'Đẩy bản tổng hợp lên Google Sheet không cần đợi cuối ngày', run: function () { if (window.SBSync) SBSync.runEodSheetSync('manual'); else syncNow(true); } },
      { group: 'Tác vụ nhanh', title: '🎤 Nhập Điện Nước bằng giọng nói', sub: 'Mở hộp thoại đọc chỉ số tự động', run: function () { switchTab('utilities'); openVoiceInput(); } },
      { group: 'Tác vụ nhanh', title: '📐 Đổi mật độ hiển thị (Gọn / Thoáng)', sub: 'Tối ưu màn hình khi xem nhiều dữ liệu', run: toggleDensity }
    ];
    actions.forEach(function (a) {
      if (!q || normSearch(a.title + ' ' + a.sub).indexOf(q) >= 0) list.push(a);
    });

    // Tìm phòng
    var rMatches = rooms.filter(function (r) {
      if (!q) return false;
      var c = getCustomer(r.customerId);
      return normSearch(r.name + ' ' + (c ? c.name : '') + ' ' + r.status).indexOf(q) >= 0;
    }).slice(0, 8);
    rMatches.forEach(function (r) {
      var c = getCustomer(r.customerId);
      list.push({
        group: 'Phòng',
        title: '🏠 Phòng ' + r.name + (c ? (' — ' + c.name) : ' (Trống)'),
        sub: 'Tầng ' + r.floor + ' · ' + r.status + ' · ' + fmtNum(r.price) + 'đ/th',
        run: function () { openRoomModal(r.id); }
      });
      if (isActiveInMonth(r, selectedMonth, selectedYear)) {
        list.push({
          group: 'Hóa đơn T.' + selectedMonth + '/' + selectedYear,
          title: '📄 Hóa đơn phòng ' + r.name + (c ? (' — ' + c.name) : ''),
          sub: isPaid(r.id, selectedMonth, selectedYear) ? '✓ Đã thanh toán' : '⏳ Chưa thanh toán',
          run: function () { selectedInvoiceRoomId = r.id; switchTab('invoices'); }
        });
      }
    });

    // Tìm khách hàng
    var cMatches = customers.filter(function (c) {
      if (!q) return false;
      return normSearch(c.name + ' ' + (c.phone || '') + ' ' + (c.cccd || '')).indexOf(q) >= 0;
    }).slice(0, 8);
    cMatches.forEach(function (c) {
      var rm = rooms.find(function (r) { return r.customerId === c.id; });
      list.push({
        group: 'Khách hàng',
        title: '👤 ' + c.name + (rm ? (' · Phòng ' + rm.name) : ''),
        sub: (c.phone || 'Chưa có SĐT') + (c.cccd ? (' · CCCD ' + c.cccd) : ''),
        run: function () { switchTab('customers'); editCustomer(c.id); }
      });
    });

    // Trang menu
    var pages = [
      ['dashboard', '📊 Tổng quan hệ thống'],
      ['rooms', '🏠 Phòng & Sơ đồ'],
      ['calendar', '📅 Lịch thuê phòng (Booking)'],
      ['customers', '👤 Khách & Hợp Đồng'],
      ['utilities', '⚡ Điện Nước'],
      ['invoices', '📄 Hóa Đơn'],
      ['finance', '💵 Tài chính'],
      ['tasks', '📋 Công Việc'],
      ['settings', '⚙️ Cài đặt & Đồng bộ']
    ];
    pages.forEach(function (p) {
      if (!q || normSearch(p[1]).indexOf(q) >= 0) {
        list.push({ group: 'Điều hướng', title: p[1], sub: 'Mở trang', run: function () { switchTab(p[0]); } });
      }
    });

    return list;
  }

  function renderCmdResults(q) {
    cmdItems = buildCmdResults(q);
    if (cmdIdx >= cmdItems.length) cmdIdx = 0;
    var box = document.getElementById('cmd-results');
    if (!box) return;
    if (!cmdItems.length) {
      box.innerHTML = '<div class="text-center text-sm text-gray-400 p-6">Không tìm thấy kết quả phù hợp.</div>';
      return;
    }
    var h = '', lastG = '';
    cmdItems.forEach(function (it, idx) {
      if (it.group !== lastG) { lastG = it.group; h += '<div class="cmd-group">' + escH(lastG) + '</div>'; }
      h += '<button type="button" class="cmd-item' + (idx === cmdIdx ? ' sel' : '') + '" onclick="runCmdItem(' + idx + ')">' +
        '<div><div class="font-semibold">' + escH(it.title) + '</div><div class="cmd-item-sub">' + escH(it.sub) + '</div></div>' +
        '<span class="text-xs text-gray-400">↵</span></button>';
    });
    box.innerHTML = h;
  }

  function runCmdItem(idx) {
    var it = cmdItems[idx];
    closeCmdPalette();
    if (it && it.run) it.run();
  }

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
      e.preventDefault();
      if (cmdOpen) closeCmdPalette(); else openCmdPalette();
      return;
    }
    if (!cmdOpen) return;
    if (e.key === 'Escape') { e.preventDefault(); closeCmdPalette(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); cmdIdx = (cmdIdx + 1) % Math.max(1, cmdItems.length); renderCmdResults(document.getElementById('cmd-input').value); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cmdIdx = (cmdIdx - 1 + Math.max(1, cmdItems.length)) % Math.max(1, cmdItems.length); renderCmdResults(document.getElementById('cmd-input').value); }
    else if (e.key === 'Enter') { e.preventDefault(); runCmdItem(cmdIdx); }
  });

  // ---------- 2. TỔNG QUAN NÂNG CẤP (DASHBOARD) ----------
  function renderSmartDashboard() {
    if (window.TroCal) TroCal.ensureRoomBookingsSynced();
    var activeRooms = rooms.filter(function (r) { return isActiveInMonth(r, selectedMonth, selectedYear); });
    var emptyRooms = rooms.filter(function (r) { return !isActiveInMonth(r, selectedMonth, selectedYear); });
    var totalInv = 0, totalPd = 0, emptyLoss = 0, revRent = 0, elec = 0, water = 0;
    var paidList = [], unpaidList = [], proratedList = [];

    activeRooms.forEach(function (r) {
      var inv = calcInvoice(r, selectedMonth, selectedYear);
      totalInv += inv.total;
      revRent += inv.rentAmount;
      elec += inv.eTotal;
      water += inv.wTotal;
      if (inv.rentInfo && inv.rentInfo.isProrated) proratedList.push({ r: r, inv: inv });
      if (isPaid(r.id, selectedMonth, selectedYear)) { totalPd += inv.total; paidList.push(r); }
      else unpaidList.push({ r: r, inv: inv });
    });

    var thuKhac = 0;
    financeRecurringIncomes.filter(function (i) { return i.active; }).forEach(function (i) { thuKhac += Number(i.amount); });

    emptyRooms.forEach(function (r) {
      var u = getUsage(r.id, selectedMonth, selectedYear);
      emptyLoss += u.eUsage * Number(settings.electricPrice) + u.wUsage * Number(settings.waterPrice);
    });

    // Hợp đồng sắp hết hạn (<= 30 ngày) hoặc đã quá hạn
    var todayMs = new Date(todayISO() + 'T00:00:00').getTime();
    var expiringRooms = rooms.filter(function (r) {
      if (r.status === 'Trống' || !r.endDate) return false;
      var d = Math.round((new Date(r.endDate + 'T00:00:00').getTime() - todayMs) / 86400000);
      return d <= 30;
    }).map(function (r) {
      var d = Math.round((new Date(r.endDate + 'T00:00:00').getTime() - todayMs) / 86400000);
      return { r: r, days: d };
    }).sort(function (a, b) { return a.days - b.days; });

    var occ = rooms.length ? Math.round(activeRooms.length / rooms.length * 100) : 0;
    var collectPct = totalInv > 0 ? Math.round(totalPd / totalInv * 100) : 0;

    var h = '<div class="space-y-4">';
    h += '<div class="page-header">' +
      '<div><div class="section-title section-title-dark">&#128202; Tổng quan hệ thống</div></div>' +
      '<div class="flex items-center gap-2 flex-wrap">' + monthPicker('setMonth') +
      '<button class="btn btn-primary btn-sm" onclick="switchTab(\'calendar\')">&#128197; Mở Lịch thuê</button>' +
      '</div></div>';

    // Hàng KPI 1 (4 cột)
    h += '<div class="kpi-grid kpi-4">';
    h += '<div class="card kpi"><div class="label">Tổng dự thu T.' + selectedMonth + '/' + selectedYear + '</div><div class="value text-indigo-600">' + fmt(totalInv) + '</div><div class="sub">Phòng ' + fmtNum(revRent) + ' + Đ/N ' + fmtNum(elec + water) + '</div></div>';
    h += '<div class="card kpi" style="background:rgba(240,253,244,.82);border-color:#bbf7d0"><div class="label text-green-700">Đã thu (' + collectPct + '%)</div><div class="value text-green-700">' + fmt(totalPd) + '</div><div class="sub text-green-600">' + paidList.length + ' / ' + activeRooms.length + ' phòng · <div class="progress" style="display:inline-block;width:54px;vertical-align:middle"><div class="progress-fill" style="width:' + collectPct + '%;background:#16a34a"></div></div></div></div>';
    h += '<div class="card kpi" style="background:rgba(255,247,237,.85);border-color:#fed7aa"><div class="label text-orange-700">Còn phải thu</div><div class="value text-orange-600">' + fmt(totalInv - totalPd) + '</div><div class="sub" style="color:#ea580c">' + unpaidList.length + ' phòng chưa đóng</div></div>';
    h += '<div class="card kpi"><div class="label">Tỷ lệ lấp đầy</div><div class="value text-blue-600">' + occ + '%</div><div class="sub">' + activeRooms.length + ' đang ở · ' + emptyRooms.length + ' trống</div></div>';
    h += '</div>';

    // Hàng KPI 2 (4 cột phụ)
    h += '<div class="kpi-grid kpi-4">';
    h += '<div class="card kpi"><div class="label">Thu điện T.' + selectedMonth + '</div><div class="value text-yellow-600">' + fmt(elec) + '</div><div class="sub">Đơn giá ' + fmtNum(settings.electricPrice) + 'đ/kWh</div></div>';
    h += '<div class="card kpi"><div class="label">Thu nước T.' + selectedMonth + '</div><div class="value text-cyan-600">' + fmt(water) + '</div><div class="sub">Đơn giá ' + fmtNum(settings.waterPrice) + 'đ/m³</div></div>';
    h += '<div class="card kpi" style="background:rgba(245,243,255,.8);border-color:#ddd6fe"><div class="label" style="color:#6d28d9">Thu khác định kỳ</div><div class="value" style="color:#7c3aed">' + fmt(thuKhac) + '</div><div class="sub">' + proratedList.length + ' phòng tính ngày lẻ</div></div>';
    h += '<div class="card kpi" style="background:rgba(254,242,242,.82);border-color:#fecaca"><div class="label text-red-700">Thất thoát phòng trống</div><div class="value text-red-600">' + fmt(emptyLoss) + '</div><div class="sub text-red-500">Điện/nước phát sinh phòng trống</div></div>';
    h += '</div>';

    // 3 bảng thao tác thông minh
    h += '<div class="grid g3 gap-4">';

    // Cột 1: Chưa thanh toán (có nút thu nhanh 1 chạm)
    h += '<div class="card p-4"><div class="flex items-center justify-between mb-3"><span class="font-bold text-orange-700">&#9203; Chưa thanh toán (' + unpaidList.length + ')</span>' +
      (unpaidList.length ? '<button class="btn btn-outline btn-sm" style="padding:3px 9px;font-size:11px" onclick="switchTab(\'invoices\')">Mở Hóa Đơn</button>' : '') + '</div>' +
      '<div class="space-y-2" style="max-height:250px;overflow-y:auto">';
    if (!unpaidList.length) h += '<p class="text-green-600 font-medium text-sm py-4 text-center">Tất cả đã thanh toán! &#127881;</p>';
    unpaidList.forEach(function (x) {
      var c = getCustomer(x.r.customerId);
      h += '<div class="expense-row" style="gap:8px;padding:8px 10px">' +
        '<div class="flex items-center gap-2" style="min-width:0;flex:1;cursor:pointer" onclick="selectedInvoiceRoomId=\'' + x.r.id + '\';switchTab(\'invoices\')">' +
          '<span class="badge" style="background:#ffedd5;color:#c2410c">' + escH(x.r.name) + '</span>' +
          '<div style="min-width:0"><div class="font-semibold text-xs" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escH(c ? c.name : 'Chưa cập nhật') + '</div>' +
          '<div class="text-xs font-bold text-orange-600">' + fmt(x.inv.total) + '</div></div>' +
        '</div>' +
        '<button class="btn btn-success btn-sm" style="padding:4px 9px;font-size:11px" onclick="togglePayment(\'' + x.r.id + '\')" title="Xác nhận đã thu">&#10003; Thu</button>' +
      '</div>';
    });
    h += '</div></div>';

    // Cột 2: Hợp đồng sắp hết hạn (có nút gia hạn 1 chạm)
    h += '<div class="card p-4"><div class="flex items-center justify-between mb-3"><span class="font-bold text-red-700">&#9888; Hợp đồng sắp hết hạn (' + expiringRooms.length + ')</span></div>' +
      '<div class="space-y-2" style="max-height:250px;overflow-y:auto">';
    if (!expiringRooms.length) h += '<p class="text-gray-400 italic text-sm py-4 text-center">Không có hợp đồng sắp hết hạn trong 30 ngày tới.</p>';
    expiringRooms.forEach(function (x) {
      var c = getCustomer(x.r.customerId);
      var lbl = x.days < 0 ? ('Quá hạn ' + (-x.days) + ' ngày') : (x.days === 0 ? 'Hết hạn hôm nay' : ('Còn ' + x.days + ' ngày'));
      h += '<div class="income-row" style="background:rgba(255,251,235,.85);border-color:#fde68a;gap:6px;padding:8px 10px">' +
        '<div style="min-width:0;flex:1">' +
          '<div class="font-bold text-xs text-gray-800">' + escH(x.r.name) + ' — ' + escH(c ? c.name : '?') + '</div>' +
          '<div class="text-xs ' + (x.days < 0 ? 'text-red-600 font-bold' : 'text-orange-600') + '">' + fmtDate(x.r.endDate) + ' · ' + lbl + '</div>' +
        '</div>' +
        '<div class="flex gap-1">' +
          '<button class="extend-btn" onclick="extendContract(\'' + x.r.id + '\',3)">+3T</button>' +
          '<button class="extend-btn" onclick="extendContract(\'' + x.r.id + '\',6)">+6T</button>' +
        '</div>' +
      '</div>';
    });
    h += '</div></div>';

    // Cột 3: Phòng đang hoạt động & Lượt tính lẻ ngày + Trạng thái Đồng bộ
    h += '<div class="card p-4"><div class="flex items-center justify-between mb-3"><span class="font-bold text-indigo-800">&#128197; Hoạt động &amp; Đồng bộ</span>' +
      '<button class="btn btn-outline btn-sm" style="padding:3px 9px;font-size:11px" onclick="switchTab(\'settings\')">Cài đặt Sync</button></div>';
    if (proratedList.length) {
      h += '<div class="text-xs font-bold text-orange-700 mb-1.5">Tính tiền theo ngày lẻ T.' + selectedMonth + '/' + selectedYear + ':</div>';
      h += '<div class="space-y-1.5 mb-3" style="max-height:110px;overflow-y:auto">';
      proratedList.forEach(function (x) {
        var c = getCustomer(x.r.customerId);
        h += '<div class="flex items-center justify-between text-xs p-2 rounded-lg" style="background:#fff7ed;border:1px solid #fed7aa">' +
          '<span><b>' + escH(x.r.name) + '</b> ' + escH(c ? c.name : '') + ' (' + x.inv.rentInfo.days + ' ngày)</span>' +
          '<strong class="text-orange-700">' + fmt(x.inv.rentAmount) + '</strong></div>';
      });
      h += '</div>';
    }
    var sbCfg = window.SBSync ? SBSync.cfg : {};
    h += '<div class="space-y-2 text-xs">';
    h += '<div class="p-2.5 rounded-lg flex items-center justify-between gap-2" style="background:#ecfdf5;border:1px solid #a7f3d0">' +
      '<div><div class="font-bold text-green-800">&#9889; Supabase (Tức thời)</div><div class="text-gray-600">' + (window.SBSync && SBSync.isConfigured() ? 'Đang bật đồng bộ ngay khi sửa' : 'Chưa kết nối — bấm Cài đặt để gắn') + '</div></div>' +
      (window.SBSync && SBSync.isConfigured() ? '<button class="btn btn-success btn-sm" style="padding:4px 8px;font-size:11px" onclick="sbSmartSync(true)">Sync</button>' : '<button class="btn btn-outline btn-sm" style="padding:4px 8px;font-size:11px" onclick="switchTab(\'settings\')">Gắn</button>') +
      '</div>';
    h += '<div class="p-2.5 rounded-lg flex items-center justify-between gap-2" style="background:#eff6ff;border:1px solid #bfdbfe">' +
      '<div><div class="font-bold text-blue-600">&#128202; Google Sheet (' + (sbCfg.sheetMode === 'eod' ? ('Cuối ngày ' + (sbCfg.eodTime || '22:00')) : 'Tức thời') + ')</div>' +
      '<div class="text-gray-600">' + (settings.gasUrl ? ((sbCfg.eodDirtyCount > 0 && sbCfg.sheetMode === 'eod') ? (sbCfg.eodDirtyCount + ' thay đổi chờ cuối ngày') : 'Đã sẵn sàng sao lưu') : 'Chưa gắn Link Apps Script') + '</div></div>' +
      (settings.gasUrl ? '<button class="btn btn-outline btn-sm" style="padding:4px 8px;font-size:11px" onclick="sbRunEodNow()">Đẩy ngay</button>' : '') +
      '</div>';
    h += '</div></div>';

    h += '</div></div>';
    return h;
  }

  // ---------- 3. PHÒNG & SƠ ĐỒ NÂNG CẤP (LỌC, TÌM, SƠ ĐỒ / BẢNG, THÊM PHÒNG) ----------
  function renderSmartRooms() {
    var floors = [];
    rooms.forEach(function (r) { var f = Number(r.floor) || 1; if (floors.indexOf(f) < 0) floors.push(f); });
    floors.sort(function (a, b) { return a - b; });

    var q = normSearch(uiFilter.roomSearch);
    var filtered = rooms.filter(function (r) {
      if (uiFilter.roomFloor !== 'all' && Number(r.floor) !== Number(uiFilter.roomFloor)) return false;
      if (uiFilter.roomStatus === 'unpaid') {
        if (!isActiveInMonth(r, selectedMonth, selectedYear) || isPaid(r.id, selectedMonth, selectedYear)) return false;
      } else if (uiFilter.roomStatus !== 'all' && r.status !== uiFilter.roomStatus) return false;
      if (q) {
        var c = getCustomer(r.customerId);
        var hay = normSearch(r.name + ' ' + (c ? (c.name + ' ' + c.phone) : '') + ' ' + r.status);
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });

    if (uiFilter.roomSort === 'price-desc') filtered.sort(function (a, b) { return (Number(b.price) || 0) - (Number(a.price) || 0); });
    else if (uiFilter.roomSort === 'price-asc') filtered.sort(function (a, b) { return (Number(a.price) || 0) - (Number(b.price) || 0); });
    else if (uiFilter.roomSort === 'name') filtered.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'vi', { numeric: true }); });

    var countByStatus = { 'Đang thuê': 0, 'Trống': 0, 'Chuẩn bị trả': 0, 'Đã nhận cọc': 0 };
    rooms.forEach(function (r) { if (countByStatus[r.status] !== undefined) countByStatus[r.status]++; });

    var h = '<div class="space-y-4">';
    h += '<div class="page-header">';
    h += '<div><div class="section-title">&#127968; Phòng &amp; Sơ đồ (' + filtered.length + '/' + rooms.length + ' phòng)</div>' +
      '<div class="text-xs text-gray-500 mt-1">Đang thuê: <b>' + countByStatus['Đang thuê'] + '</b> · Trống: <b>' + countByStatus['Trống'] + '</b> · Chuẩn bị trả: <b>' + countByStatus['Chuẩn bị trả'] + '</b> · Đã cọc: <b>' + countByStatus['Đã nhận cọc'] + '</b></div></div>';
    h += '<div class="flex items-center gap-2 flex-wrap">';
    h += '<div class="seg-ctrl">' +
      '<button class="' + (prefs.roomsView === 'grid' ? 'active' : '') + '" onclick="uiSetRoomsView(\'grid\')">&#128450; Sơ đồ thẻ</button>' +
      '<button class="' + (prefs.roomsView === 'table' ? 'active' : '') + '" onclick="uiSetRoomsView(\'table\')">&#128203; Bảng dữ liệu</button>' +
      '</div>';
    h += '<button class="btn btn-primary btn-sm" onclick="openAddRoomModal()">' + ico('plus') + ' Thêm phòng</button>';
    h += '</div></div>';

    // Thanh tìm kiếm & lọc
    h += '<div class="card p-3 flex items-center gap-2 flex-wrap">';
    h += '<div class="search-box" style="min-width:210px;flex:1;max-width:300px"><span class="search-ico">&#128269;</span>' +
      '<input id="rooms-search-inp" class="form-control" placeholder="Tìm mã phòng, tên khách, SĐT…" value="' + escH(uiFilter.roomSearch) + '" oninput="uiFilterSet(\'roomSearch\',this.value,\'rooms-search-inp\')">' +
      (uiFilter.roomSearch ? '<button class="search-clear" onclick="uiFilterSet(\'roomSearch\',\'\')">&#10005;</button>' : '') +
      '</div>';
    h += '<div class="filter-pills">';
    h += '<button class="pill' + (uiFilter.roomFloor === 'all' ? ' active' : '') + '" onclick="uiFilterSet(\'roomFloor\',\'all\')">Tất cả tầng</button>';
    floors.forEach(function (f) {
      h += '<button class="pill' + (String(uiFilter.roomFloor) === String(f) ? ' active' : '') + '" onclick="uiFilterSet(\'roomFloor\',' + f + ')">Tầng ' + f + '</button>';
    });
    h += '</div>';
    h += '<select class="form-control cal-mini-sel ml-auto" onchange="uiFilterSet(\'roomStatus\',this.value)">' +
      '<option value="all"' + (uiFilter.roomStatus === 'all' ? ' selected' : '') + '>Mọi trạng thái</option>' +
      '<option value="Đang thuê"' + (uiFilter.roomStatus === 'Đang thuê' ? ' selected' : '') + '>Đang thuê</option>' +
      '<option value="Trống"' + (uiFilter.roomStatus === 'Trống' ? ' selected' : '') + '>Phòng trống</option>' +
      '<option value="Chuẩn bị trả"' + (uiFilter.roomStatus === 'Chuẩn bị trả' ? ' selected' : '') + '>Chuẩn bị trả</option>' +
      '<option value="Đã nhận cọc"' + (uiFilter.roomStatus === 'Đã nhận cọc' ? ' selected' : '') + '>Đã nhận cọc</option>' +
      '<option value="unpaid"' + (uiFilter.roomStatus === 'unpaid' ? ' selected' : '') + '>Chưa thu tiền T.' + selectedMonth + '</option>' +
      '</select>';
    h += '<select class="form-control cal-mini-sel" onchange="uiFilterSet(\'roomSort\',this.value)">' +
      '<option value="default"' + (uiFilter.roomSort === 'default' ? ' selected' : '') + '>Thứ tự mặc định</option>' +
      '<option value="name"' + (uiFilter.roomSort === 'name' ? ' selected' : '') + '>Tên phòng A–Z</option>' +
      '<option value="price-desc"' + (uiFilter.roomSort === 'price-desc' ? ' selected' : '') + '>Giá cao → thấp</option>' +
      '<option value="price-asc"' + (uiFilter.roomSort === 'price-asc' ? ' selected' : '') + '>Giá thấp → cao</option>' +
      '</select>';
    h += '</div>';

    var todayMs = new Date(todayISO() + 'T00:00:00').getTime();

    if (prefs.roomsView === 'table') {
      h += '<div class="card overflow-hidden"><div class="overflow-x-auto"><table class="tbl">';
      h += '<thead><tr><th>Phòng</th><th>Tầng</th><th>Trạng thái</th><th>Khách thuê</th><th class="text-right">Giá tháng</th><th>Hợp đồng</th><th class="text-center">T.' + selectedMonth + '/' + selectedYear + '</th><th class="text-center">Thao tác</th></tr></thead><tbody>';
      if (!filtered.length) h += '<tr><td colspan="8" class="text-center text-gray-400 p-8">Không có phòng nào khớp bộ lọc.</td></tr>';
      filtered.forEach(function (r) {
        var c = getCustomer(r.customerId);
        var active = isActiveInMonth(r, selectedMonth, selectedYear);
        var paid = active && isPaid(r.id, selectedMonth, selectedYear);
        var payBadge = !active ? '<span class="text-gray-300">-</span>' : (paid ? '<span class="room-mini-tag rmt-paid">✓ Đã thu</span>' : '<span class="room-mini-tag rmt-unpaid">Chưa thu</span>');
        h += '<tr>' +
          '<td><span class="cal-room-code ' + roomClass(r.status) + '" style="display:inline-block">' + escH(r.name) + '</span></td>' +
          '<td>Tầng ' + r.floor + '</td>' +
          '<td><span class="badge ' + (r.status === 'Đang thuê' ? 'badge-green' : 'badge-blue') + '">' + escH(r.status) + '</span></td>' +
          '<td><div class="font-semibold">' + escH(c ? c.name : '-') + '</div>' + (c && c.phone ? '<div class="text-xs text-gray-400">' + escH(c.phone) + '</div>' : '') + '</td>' +
          '<td class="text-right font-bold">' + fmtNum(r.price) + 'đ</td>' +
          '<td class="text-xs">' + (r.startDate ? (fmtDate(r.startDate) + ' → ' + (r.endDate ? fmtDate(r.endDate) : '∞')) : '<span class="text-gray-400">-</span>') + '</td>' +
          '<td class="text-center">' + payBadge + '</td>' +
          '<td><div class="tbl-actions">' +
            '<button class="btn-icon icon-blue" onclick="openRoomModal(\'' + r.id + '\')" title="Sửa phòng">' + ico('edit') + '</button>' +
            '<button class="btn-icon icon-indigo" onclick="openBookingModal(null,\'' + r.id + '\')" title="Thêm lịch thuê">&#128197;</button>' +
            (active ? '<button class="btn-icon icon-indigo" onclick="selectedInvoiceRoomId=\'' + r.id + '\';switchTab(\'invoices\')" title="Xem hóa đơn">' + ico('file') + '</button>' : '') +
            '<button class="btn-icon icon-red" onclick="deleteRoom(\'' + r.id + '\')" title="Xóa phòng">' + ico('trash') + '</button>' +
          '</div></td></tr>';
      });
      h += '</tbody></table></div></div>';
    } else {
      h += '<div class="card p-5">';
      var shownFloors = uiFilter.roomFloor === 'all' ? floors : [Number(uiFilter.roomFloor)];
      var anyShown = false;
      shownFloors.forEach(function (f) {
        var fr = filtered.filter(function (r) { return Number(r.floor) === f; });
        if (!fr.length) return;
        anyShown = true;
        h += '<div class="mb-5"><div class="floor-label flex items-center justify-between"><span>Tầng ' + f + ' (' + fr.length + ' phòng)</span></div><div class="floor-grid-rich">';
        fr.forEach(function (r) {
          var c = getCustomer(r.customerId);
          var active = isActiveInMonth(r, selectedMonth, selectedYear);
          var paid = active && isPaid(r.id, selectedMonth, selectedYear);
          var expTag = '';
          if (r.status !== 'Trống' && r.endDate) {
            var days = Math.round((new Date(r.endDate + 'T00:00:00').getTime() - todayMs) / 86400000);
            if (days <= 15) expTag = '<span class="room-mini-tag rmt-exp">' + (days < 0 ? 'Quá hạn' : ('Còn ' + days + 'n')) + '</span>';
          }
          h += '<div class="room-card-rich ' + roomClass(r.status) + '" onclick="openRoomModal(\'' + r.id + '\')">' +
            '<div class="room-card-top"><div class="rname">' + escH(r.name) + '</div><div class="rstatus">' + escH(r.status) + '</div></div>' +
            '<div class="room-card-guest">' + escH(c ? c.name : 'Trống / Chưa gắn khách') + '</div>' +
            '<div class="room-card-foot"><span class="font-bold">' + fmtNum(r.price) + 'đ</span><span class="flex gap-1">' +
            expTag +
            (active ? (paid ? '<span class="room-mini-tag rmt-paid">✓ T.' + selectedMonth + '</span>' : '<span class="room-mini-tag rmt-unpaid">Chưa thu</span>') : '') +
            '</span></div></div>';
        });
        h += '</div></div>';
      });
      if (!anyShown) h += '<div class="text-center text-gray-400 p-8">Không có phòng phù hợp bộ lọc.</div>';
      h += '</div>';
    }

    h += '</div>';
    return h;
  }

  function openAddRoomModal() {
    var name = prompt('Nhập mã / tên phòng mới (VD: B14, C07, D01):');
    if (!name || !name.trim()) return;
    var fl = prompt('Thuộc tầng mấy? (Nhập số, VD: 1, 2, 3, 4):', '1');
    var floor = Math.max(1, parseInt(fl, 10) || 1);
    var pr = prompt('Giá thuê mặc định hàng tháng (VND):', '2500000');
    var price = numRaw(pr) || '2500000';
    var cleanId = normSearch(name).replace(/[^a-z0-9]+/g, '') || ('r' + Date.now());
    if (rooms.some(function (r) { return r.id === cleanId; })) cleanId = cleanId + '_' + Date.now().toString().slice(-4);
    rooms.push({
      id: cleanId, name: name.trim(), floor: floor, status: 'Trống',
      customerId: '', price: price, deposit: '0', startDate: '', endDate: '',
      assets: [].concat(defaultAssets), otherFees: []
    });
    initUtilities();
    render();
    showToast('Đã thêm phòng ' + name.trim() + ' (Tầng ' + floor + ')', 'success');
  }

  function deleteRoom(roomId) {
    var r = rooms.find(function (x) { return x.id === roomId; });
    if (!r) return;
    if (!confirm('Xóa phòng "' + r.name + '" khỏi hệ thống?\n(Dữ liệu lịch thuê liên quan đến phòng này vẫn có thể quản lý trong Lịch.)')) return;
    rooms = rooms.filter(function (x) { return x.id !== roomId; });
    bookings = bookings.filter(function (b) { return b.roomId !== roomId; });
    render();
    showToast('Đã xóa phòng ' + r.name, 'info');
  }

  // ---------- 4. KHÁCH HÀNG & HỢP ĐỒNG NÂNG CẤP (TÌM, LỌC, PHÂN TRANG) ----------
  function renderSmartCustomers() {
    var q = normSearch(uiFilter.custSearch);
    var todayMs = new Date(todayISO() + 'T00:00:00').getTime();

    var enriched = customers.map(function (c) {
      var rm = rooms.find(function (r) { return r.customerId === c.id; }) || null;
      var daysLeft = (rm && rm.endDate) ? Math.round((new Date(rm.endDate + 'T00:00:00').getTime() - todayMs) / 86400000) : null;
      return { c: c, rm: rm, daysLeft: daysLeft };
    });

    var filtered = enriched.filter(function (x) {
      if (uiFilter.custStatus === 'renting' && !x.rm) return false;
      if (uiFilter.custStatus === 'unassigned' && x.rm) return false;
      if (uiFilter.custStatus === 'expiring' && !(x.daysLeft !== null && x.daysLeft >= 0 && x.daysLeft <= 30)) return false;
      if (uiFilter.custStatus === 'expired' && !(x.daysLeft !== null && x.daysLeft < 0)) return false;
      if (q) {
        var hay = normSearch(x.c.name + ' ' + (x.c.phone || '') + ' ' + (x.c.cccd || '') + ' ' + (x.rm ? x.rm.name : '') + ' ' + (x.c.school || '') + ' ' + (x.c.address || ''));
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });

    if (uiFilter.custSort === 'name') filtered.sort(function (a, b) { return String(a.c.name || '').localeCompare(String(b.c.name || ''), 'vi'); });
    else if (uiFilter.custSort === 'room') filtered.sort(function (a, b) { return String(a.rm ? a.rm.name : 'zzz').localeCompare(String(b.rm ? b.rm.name : 'zzz'), 'vi', { numeric: true }); });
    else if (uiFilter.custSort === 'expiry') filtered.sort(function (a, b) { return (a.daysLeft === null ? 99999 : a.daysLeft) - (b.daysLeft === null ? 99999 : b.daysLeft); });

    var total = filtered.length;
    var pageSize = uiFilter.custPageSize === 0 ? Math.max(1, total) : uiFilter.custPageSize;
    var totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (uiFilter.custPage > totalPages) uiFilter.custPage = totalPages;
    var startIdx = (uiFilter.custPage - 1) * pageSize;
    var pageRows = filtered.slice(startIdx, startIdx + pageSize);

    var rowsHtml = '';
    if (!pageRows.length) {
      rowsHtml = '<tr><td colspan="6" class="text-center text-gray-400 p-8">' + (customers.length ? 'Không tìm thấy khách phù hợp bộ lọc.' : 'Chưa có dữ liệu khách hàng.<br><small>Nhấn <strong>Thêm khách</strong> để bắt đầu.</small>') + '</td></tr>';
    } else {
      pageRows.forEach(function (x) {
        var c = x.c, rm = x.rm;
        rowsHtml += '<tr>' +
          '<td><div class="font-semibold">' + escH(c.name) + '</div>' + (c.note ? '<div class="text-xs text-gray-400">' + escH(c.note) + '</div>' : '') + '</td>' +
          '<td class="text-gray-600">' + escH(c.phone || '-') + '</td>' +
          '<td class="text-gray-600">' + escH(c.cccd || '-') + '</td>' +
          '<td>' + (rm ? ('<span class="badge badge-green" style="cursor:pointer" onclick="openRoomModal(\'' + rm.id + '\')">' + escH(rm.name) + '</span>') : '<span class="text-gray-400">-</span>') + '</td>' +
          '<td>' + (rm ? contractEndCell(rm) : '<span class="text-gray-400">-</span>') + '</td>' +
          '<td><div class="tbl-actions">' +
            (rm ? '<button class="btn-icon icon-indigo" onclick="openContract(\'' + c.id + '\')" title="Hợp đồng">' + ico('file') + '</button>' : '') +
            '<button class="btn-icon icon-blue" onclick="editCustomer(\'' + c.id + '\')" title="Sửa">' + ico('edit') + '</button>' +
            '<button class="btn-icon icon-red" onclick="deleteCustomer(\'' + c.id + '\')" title="Xóa">' + ico('trash') + '</button>' +
          '</div></td></tr>';
      });
    }

    var h = '<div class="space-y-4">';
    h += '<div class="page-header"><div class="section-title">&#128100; Quản lý Khách hàng (' + total + '/' + customers.length + ')</div>' +
      '<div class="flex gap-2 flex-wrap"><button class="btn btn-outline btn-sm" onclick="openTemplateEditor()">Sửa Mẫu HĐ</button>' +
      '<button class="btn btn-primary btn-sm" onclick="addCustomer()">' + ico('plus') + ' Thêm khách</button></div></div>';

    h += '<div class="card p-3 flex items-center gap-2 flex-wrap">';
    h += '<div class="search-box" style="min-width:220px;flex:1;max-width:340px"><span class="search-ico">&#128269;</span>' +
      '<input id="cust-search-inp" class="form-control" placeholder="Tìm họ tên, SĐT, CCCD, mã phòng…" value="' + escH(uiFilter.custSearch) + '" oninput="uiFilterSet(\'custSearch\',this.value,\'cust-search-inp\')">' +
      (uiFilter.custSearch ? '<button class="search-clear" onclick="uiFilterSet(\'custSearch\',\'\')">&#10005;</button>' : '') +
      '</div>';
    h += '<div class="filter-pills">';
    [['all', 'Tất cả'], ['renting', 'Đang ở'], ['unassigned', 'Chưa gắn phòng'], ['expiring', 'Sắp hết hạn'], ['expired', 'Quá hạn']].forEach(function (opt) {
      h += '<button class="pill' + (uiFilter.custStatus === opt[0] ? ' active' : '') + '" onclick="uiFilterSet(\'custStatus\',\'' + opt[0] + '\')">' + opt[1] + '</button>';
    });
    h += '</div>';
    h += '<select class="form-control cal-mini-sel ml-auto" onchange="uiFilterSet(\'custSort\',this.value)">' +
      '<option value="name"' + (uiFilter.custSort === 'name' ? ' selected' : '') + '>Sắp xếp: Tên A–Z</option>' +
      '<option value="room"' + (uiFilter.custSort === 'room' ? ' selected' : '') + '>Sắp xếp: Mã phòng</option>' +
      '<option value="expiry"' + (uiFilter.custSort === 'expiry' ? ' selected' : '') + '>Sắp xếp: Hạn HĐ gần nhất</option>' +
      '</select>';
    h += '</div>';

    h += '<div class="card overflow-hidden"><div class="overflow-x-auto"><table class="tbl">' +
      '<thead><tr><th>Họ và Tên</th><th>SĐT</th><th>CCCD</th><th>Phòng thuê</th><th>Hạn hợp đồng / Gia hạn</th><th style="text-align:center">Thao tác</th></tr></thead>' +
      '<tbody>' + rowsHtml + '</tbody></table></div>';

    if (total > 15) {
      h += '<div class="pager-bar">' +
        '<div>Hiển thị <b>' + (startIdx + 1) + '–' + Math.min(total, startIdx + pageSize) + '</b> trên <b>' + total + '</b> khách</div>' +
        '<div class="flex items-center gap-2">' +
          '<select class="form-control cal-mini-sel" onchange="uiSetCustPageSize(Number(this.value))">' +
            '<option value="25"' + (uiFilter.custPageSize === 25 ? ' selected' : '') + '>25 / trang</option>' +
            '<option value="50"' + (uiFilter.custPageSize === 50 ? ' selected' : '') + '>50 / trang</option>' +
            '<option value="0"' + (uiFilter.custPageSize === 0 ? ' selected' : '') + '>Hiện tất cả</option>' +
          '</select>' +
          '<button class="btn btn-outline btn-sm" ' + (uiFilter.custPage <= 1 ? 'disabled' : '') + ' onclick="uiSetCustPage(' + (uiFilter.custPage - 1) + ')">◀</button>' +
          '<span class="font-semibold">Trang ' + uiFilter.custPage + '/' + totalPages + '</span>' +
          '<button class="btn btn-outline btn-sm" ' + (uiFilter.custPage >= totalPages ? 'disabled' : '') + ' onclick="uiSetCustPage(' + (uiFilter.custPage + 1) + ')">▶</button>' +
        '</div></div>';
    }
    h += '</div></div>';
    return h;
  }

  // ---------- 5. ĐIỆN NƯỚC NÂNG CẤP (LỌC PHÒNG, CHƯA NHẬP, HIỆN TIÊU THỤ, ENTER XUỐNG DÒNG) ----------
  function renderSmartUtilities() {
    var note = selectedMonth === 1
      ? ('Tháng 1/' + selectedYear + ': Tiêu thụ = Chỉ số T.1/' + selectedYear + ' - Chỉ số T.12/' + (selectedYear - 1))
      : ('Tháng ' + selectedMonth + '/' + selectedYear + ': Tiêu thụ = Chỉ số T.' + selectedMonth + ' - T.' + (selectedMonth - 1));

    var floors = [];
    rooms.forEach(function (r) { var f = Number(r.floor) || 1; if (floors.indexOf(f) < 0) floors.push(f); });
    floors.sort(function (a, b) { return a - b; });

    var totalE = 0, totalW = 0, emptyE = 0, emptyW = 0, emptyItems = [];
    var missingCount = 0;
    rooms.forEach(function (r) {
      var u = getUsage(r.id, selectedMonth, selectedYear);
      totalE += u.eUsage; totalW += u.wUsage;
      if ((r.status === 'Trống' || r.status === 'Trong') && (u.eUsage > 0 || u.wUsage > 0)) {
        emptyItems.push({ r: r, eUsage: u.eUsage, wUsage: u.wUsage }); emptyE += u.eUsage; emptyW += u.wUsage;
      }
      var cur = getUtilCell(r.id, selectedMonth, selectedYear);
      if (r.status !== 'Trống' && (cur.e === '' || cur.w === '')) missingCount++;
    });

    var q = normSearch(uiFilter.utilSearch);
    var visibleRooms = rooms.filter(function (r) {
      if (uiFilter.utilFloor !== 'all' && Number(r.floor) !== Number(uiFilter.utilFloor)) return false;
      if (uiFilter.utilOnlyRented && (r.status === 'Trống' || r.status === 'Trong')) return false;
      if (uiFilter.utilOnlyMissing) {
        var cur = getUtilCell(r.id, selectedMonth, selectedYear);
        if (cur.e !== '' && cur.w !== '') return false;
      }
      if (q) {
        var c = getCustomer(r.customerId);
        if (normSearch(r.name + ' ' + (c ? c.name : '')).indexOf(q) < 0) return false;
      }
      return true;
    });

    var totalEM = totalE * Number(settings.electricPrice), totalWM = totalW * Number(settings.waterPrice);
    var sbKey = stateBillKey(selectedMonth, selectedYear);
    var stateE = Number(stateBills[sbKey] && stateBills[sbKey].e) || 0;
    var stateW = Number(stateBills[sbKey] && stateBills[sbKey].w) || 0;

    var thH = '<th class="sticky-col" style="z-index:30;background:#e2e8f0">Phòng</th>';
    for (var m = 1; m <= 12; m++) {
      var hl = m === selectedMonth;
      thH += '<th id="th-m-' + m + '" class="' + (hl ? 'th-e-hl' : 'th-e') + '" style="min-width:74px;padding:8px">Điện ' + m + '</th>';
      thH += '<th class="' + (hl ? 'th-w-hl' : 'th-w') + '" style="min-width:74px;padding:8px;border-right:2px solid #cbd5e1">Nước ' + m + '</th>';
    }

    var tbH = '';
    visibleRooms.forEach(function (r, rowIdx) {
      var isEmp = (r.status === 'Trống' || r.status === 'Trong');
      var c = getCustomer(r.customerId);
      tbH += '<tr style="' + (isEmp ? 'opacity:.58' : '') + '"><td class="sticky-col" style="background:#f8fafc" title="' + escH(c ? c.name : 'Phòng trống') + '">' + escH(r.name) + '</td>';
      for (var m = 1; m <= 12; m++) {
        var u = getUtilCell(r.id, m, selectedYear);
        var prevYM = m === 1 ? { m: 12, y: selectedYear - 1 } : { m: m - 1, y: selectedYear };
        var uPrev = getUtilCell(r.id, prevYM.m, prevYM.y);
        var dE = (u.e !== '' && uPrev.e !== '') ? (Number(u.e) - Number(uPrev.e)) : null;
        var dW = (u.w !== '' && uPrev.w !== '') ? (Number(u.w) - Number(uPrev.w)) : null;
        var hl = m === selectedMonth;
        tbH += '<td style="padding:2px;background:' + (hl ? '#fffbeb' : '') + '">';
        tbH += '<input class="num-input" data-urow="' + rowIdx + '" data-ucol="e-' + m + '" value="' + (u.e !== '' ? numFmt(u.e) : '') + '" placeholder="-" oninput="updateUtil(\'' + r.id + '\',' + m + ',\'e\',this)" onkeydown="utilKeyNav(event,' + rowIdx + ',\'e-' + m + '\')" style="width:72px;border-bottom:2px solid ' + (hl ? '#fde047' : 'transparent') + '">';
        if (hl) tbH += '<div id="udiff-' + r.id + '-' + m + '-e" class="util-usage-sub' + (dE !== null && dE < 0 ? ' neg' : '') + '">' + (dE !== null ? ((dE >= 0 ? '+' : '') + dE + ' kW') : '&nbsp;') + '</div>';
        tbH += '</td>';
        tbH += '<td style="padding:2px;background:' + (hl ? '#eff6ff' : '') + ';border-right:2px solid #e2e8f0">';
        tbH += '<input class="num-input" data-urow="' + rowIdx + '" data-ucol="w-' + m + '" value="' + (u.w !== '' ? numFmt(u.w) : '') + '" placeholder="-" oninput="updateUtil(\'' + r.id + '\',' + m + ',\'w\',this)" onkeydown="utilKeyNav(event,' + rowIdx + ',\'w-' + m + '\')" style="width:72px;border-bottom:2px solid ' + (hl ? '#93c5fd' : 'transparent') + '">';
        if (hl) tbH += '<div id="udiff-' + r.id + '-' + m + '-w" class="util-usage-sub' + (dW !== null && dW < 0 ? ' neg' : '') + '">' + (dW !== null ? ((dW >= 0 ? '+' : '') + dW + ' m³') : '&nbsp;') + '</div>';
        tbH += '</td>';
      }
      tbH += '</tr>';
    });

    var h = '<div class="space-y-4">';
    h += '<div class="page-header"><div><div class="section-title">&#9889; Quản lý Điện Nước — Năm ' + selectedYear + '</div>' +
      '<div class="text-xs text-gray-500 mt-1">' + escH(note) + (missingCount ? (' · <b class="text-orange-600">' + missingCount + ' phòng đang thuê chưa đủ chỉ số T.' + selectedMonth + '</b>') : ' · <b class="text-green-600">✓ Đã đủ chỉ số phòng đang thuê</b>') + '</div></div>' +
      '<div class="flex gap-2 items-center flex-wrap">' + monthPicker('setMonth') +
      '<button class="btn btn-primary btn-sm" onclick="openVoiceInput()" title="Đọc chỉ số điện nước bằng giọng nói">&#127908; Nhập giọng nói</button></div></div>';

    // Đơn giá + Lọc nhanh
    h += '<div class="card p-3 flex flex-wrap gap-3 items-center">';
    h += '<div class="search-box" style="min-width:170px;max-width:230px"><span class="search-ico">&#128269;</span>' +
      '<input id="util-search-inp" class="form-control" placeholder="Tìm phòng…" value="' + escH(uiFilter.utilSearch) + '" oninput="uiFilterSet(\'utilSearch\',this.value,\'util-search-inp\')"></div>';
    h += '<div class="filter-pills">';
    h += '<button class="pill' + (uiFilter.utilFloor === 'all' ? ' active' : '') + '" onclick="uiFilterSet(\'utilFloor\',\'all\')">Tất cả</button>';
    floors.forEach(function (f) {
      h += '<button class="pill' + (String(uiFilter.utilFloor) === String(f) ? ' active' : '') + '" onclick="uiFilterSet(\'utilFloor\',' + f + ')">T' + f + '</button>';
    });
    h += '</div>';
    h += '<label class="flex items-center gap-1.5 text-xs font-semibold cursor-pointer"><input type="checkbox"' + (uiFilter.utilOnlyRented ? ' checked' : '') + ' onchange="uiFilterSet(\'utilOnlyRented\',this.checked)"> Chỉ phòng thuê</label>';
    h += '<label class="flex items-center gap-1.5 text-xs font-semibold cursor-pointer"><input type="checkbox"' + (uiFilter.utilOnlyMissing ? ' checked' : '') + ' onchange="uiFilterSet(\'utilOnlyMissing\',this.checked)"> Chưa nhập T.' + selectedMonth + '</label>';
    h += '<div class="flex items-center gap-2 ml-auto flex-wrap text-xs">' +
      '<label>Điện: <input class="form-control cal-mini-sel" style="width:88px!important;display:inline-block" value="' + numFmt(settings.electricPrice) + '" oninput="updateSettings(\'electricPrice\',this)"></label>' +
      '<label>Nước: <input class="form-control cal-mini-sel" style="width:88px!important;display:inline-block" value="' + numFmt(settings.waterPrice) + '" oninput="updateSettings(\'waterPrice\',this)"></label>' +
      '</div></div>';

    h += '<div class="card overflow-hidden"><div class="util-scroll" id="util-scroll-container"><table class="util-tbl"><thead><tr>' + thH + '</tr></thead><tbody>' + tbH + '</tbody></table></div></div>';

    h += '<div class="card p-5"><div class="font-bold text-base mb-3 border-b" style="padding-bottom:10px">Tổng kết Điện Nước Tháng ' + selectedMonth + '/' + selectedYear + ' <span class="text-xs font-normal text-gray-400 ml-2">(Nhấn Enter trong ô để xuống nhanh phòng tiếp theo · Tự lưu tức thời lên Supabase)</span></div><div class="grid g3 gap-4">';
    h += '<div class="sum-card" style="border-color:#f1f5f9;background:#f8fafc"><div class="font-semibold mb-3">Tổng thu từ các phòng</div><div class="space-y-2 text-sm">' +
      '<div class="flex justify-between"><span>Tổng kWh Điện:</span><span class="font-bold text-yellow-600">' + totalE + '</span></div>' +
      '<div class="flex justify-between"><span>Tổng Tiền Điện:</span><span class="font-bold text-yellow-600">' + fmt(totalEM) + '</span></div>' +
      '<hr><div class="flex justify-between"><span>Tổng khối Nước:</span><span class="font-bold text-blue-600">' + totalW + '</span></div>' +
      '<div class="flex justify-between"><span>Tổng Tiền Nước:</span><span class="font-bold text-blue-600">' + fmt(totalWM) + '</span></div></div></div>';
    h += '<div class="sum-card" style="border-color:#e0e7ff;background:#eef2ff"><div class="font-semibold text-indigo-800 mb-3">Hóa đơn Nhà Nước</div><div class="space-y-2 text-sm">' +
      '<div class="flex justify-between items-center"><span>Điện NN:</span><input class="form-control" style="width:110px;text-align:right" value="' + (stateBills[sbKey] && stateBills[sbKey].e || '') + '" oninput="updateStateBill(\'e\',this)" placeholder="0"></div>' +
      '<div class="flex justify-between items-center"><span>Nước NN:</span><input class="form-control" style="width:110px;text-align:right" value="' + (stateBills[sbKey] && stateBills[sbKey].w || '') + '" oninput="updateStateBill(\'w\',this)" placeholder="0"></div>' +
      '<hr style="border-color:#c7d2fe">' +
      '<div class="flex justify-between"><span>Chênh lệch Điện:</span><span class="font-bold ' + (totalEM - stateE >= 0 ? 'text-green-600' : 'text-red-600') + '">' + (totalEM - stateE > 0 ? '+' : '') + fmt(totalEM - stateE) + '</span></div>' +
      '<div class="flex justify-between"><span>Chênh lệch Nước:</span><span class="font-bold ' + (totalWM - stateW >= 0 ? 'text-green-600' : 'text-red-600') + '">' + (totalWM - stateW > 0 ? '+' : '') + fmt(totalWM - stateW) + '</span></div></div></div>';
    h += '<div class="sum-card" style="border-color:#fecaca;background:#fef2f2"><div class="font-semibold text-red-800 mb-3">Điện nước phòng Trống</div>';
    if (!emptyItems.length) h += '<p class="text-sm text-gray-400 italic">Không có phát sinh thâm hụt.</p>';
    else {
      h += '<div class="space-y-1 text-sm mb-3" style="max-height:80px;overflow-y:auto">';
      emptyItems.forEach(function (x) { h += '<div class="flex justify-between"><span class="font-medium text-red-900">' + escH(x.r.name) + ':</span><span class="text-red-700 text-xs" style="background:#fee2e2;padding:1px 6px;border-radius:4px">' + x.eUsage + ' kW / ' + x.wUsage + ' m3</span></div>'; });
      h += '</div><hr style="border-color:#fca5a5;margin-bottom:8px"><div class="text-sm space-y-2">' +
        '<div class="flex justify-between"><span>Thiệt hại Điện:</span><span class="text-red-600 font-medium">' + fmt(emptyE * Number(settings.electricPrice)) + '</span></div>' +
        '<div class="flex justify-between"><span>Thiệt hại Nước:</span><span class="text-red-600 font-medium">' + fmt(emptyW * Number(settings.waterPrice)) + '</span></div>' +
        '<div class="flex justify-between font-bold border-t pt-1" style="border-color:#fca5a5"><span>Tổng thất thoát:</span><span class="text-red-700">' + fmt((emptyE * Number(settings.electricPrice)) + (emptyW * Number(settings.waterPrice))) + '</span></div></div>';
    }
    h += '</div></div></div></div>';
    return h;
  }

  function utilKeyNav(e, rowIdx, colKey) {
    if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      var nextRow = rowIdx + (e.key === 'ArrowUp' ? -1 : 1);
      var target = document.querySelector('input[data-urow="' + nextRow + '"][data-ucol="' + colKey + '"]');
      if (target) { target.focus(); target.select(); }
    }
  }

  // ---------- 6. HÓA ĐƠN NÂNG CẤP (SPLIT MASTER-DETAIL + TIỀN LẺ NGÀY + THU HÀNG LOẠT) ----------
  function renderSmartInvoices() {
    var activeRooms = rooms.filter(function (r) { return isActiveInMonth(r, selectedMonth, selectedYear); });
    var totalInv = 0, totalPd = 0;
    var paidList = [], unpaidList = [];
    var invCache = {};

    activeRooms.forEach(function (r) {
      var inv = calcInvoice(r, selectedMonth, selectedYear);
      invCache[r.id] = inv;
      totalInv += inv.total;
      if (isPaid(r.id, selectedMonth, selectedYear)) { totalPd += inv.total; paidList.push(r); }
      else unpaidList.push(r);
    });
    var pct = totalInv > 0 ? Math.round(totalPd / totalInv * 100) : 0;

    var q = normSearch(uiFilter.invSearch);
    var floors = [];
    activeRooms.forEach(function (r) { var f = Number(r.floor) || 1; if (floors.indexOf(f) < 0) floors.push(f); });
    floors.sort(function (a, b) { return a - b; });

    var listRooms = activeRooms.filter(function (r) {
      var pd = isPaid(r.id, selectedMonth, selectedYear);
      if (uiFilter.invStatus === 'paid' && !pd) return false;
      if (uiFilter.invStatus === 'unpaid' && pd) return false;
      if (uiFilter.invFloor !== 'all' && Number(r.floor) !== Number(uiFilter.invFloor)) return false;
      if (q) {
        var c = getCustomer(r.customerId);
        if (normSearch(r.name + ' ' + (c ? c.name : '')).indexOf(q) < 0) return false;
      }
      return true;
    });

    if (listRooms.length > 0 && (!selectedInvoiceRoomId || !listRooms.find(function (r) { return r.id === selectedInvoiceRoomId; }))) {
      selectedInvoiceRoomId = listRooms[0].id;
    }

    var h = '<div class="space-y-4">';
    h += '<div class="page-header"><div class="section-title">&#128196; Quản lý Hóa Đơn</div><div class="flex gap-2 items-center flex-wrap">' +
      monthPicker('setMonth') +
      '<button class="btn btn-primary btn-sm" onclick="bulkDownloadInvoices()" title="Tải tất cả hóa đơn dạng ảnh">&#128247; Tải tất cả (.zip)</button></div></div>';

    h += '<div class="kpi-grid kpi-4">' +
      '<div class="card kpi"><div class="label">Tổng hóa đơn T.' + selectedMonth + '/' + selectedYear + '</div><div class="value">' + fmt(totalInv) + '</div><div class="sub">' + activeRooms.length + ' phòng hoạt động</div></div>' +
      '<div class="card kpi" style="background:rgba(240,253,244,.82);border-color:#bbf7d0"><div class="label text-green-700">Đã thu (' + paidList.length + ')</div><div class="value text-green-700">' + fmt(totalPd) + '</div></div>' +
      '<div class="card kpi" style="background:rgba(255,247,237,.85);border-color:#fed7aa"><div class="label text-orange-700">Còn phải thu (' + unpaidList.length + ')</div><div class="value text-orange-600">' + fmt(totalInv - totalPd) + '</div></div>' +
      '<div class="card kpi"><div class="label">Tiến độ thu tiền</div><div class="value text-indigo-600">' + pct + '%</div><div class="progress"><div class="progress-fill" style="width:' + pct + '%"></div></div></div>' +
      '</div>';

    if (!activeRooms.length) {
      return h + '<div class="text-center p-12 rounded-xl mt-4 card" style="color:#94a3b8">Chưa có phòng thuê trong tháng ' + selectedMonth + '/' + selectedYear + '.</div></div>';
    }

    h += '<div class="inv-split">';

    // Cột trái: Danh sách phòng tìm kiếm & lọc nhanh
    h += '<div class="card inv-list-panel overflow-hidden">';
    h += '<div class="p-3 border-b space-y-2" style="background:rgba(248,250,252,.7)">';
    h += '<div class="search-box"><span class="search-ico">&#128269;</span>' +
      '<input id="inv-search-inp" class="form-control" placeholder="Tìm phòng hoặc tên khách…" value="' + escH(uiFilter.invSearch) + '" oninput="uiFilterSet(\'invSearch\',this.value,\'inv-search-inp\')"></div>';
    h += '<div class="flex items-center justify-between gap-1 flex-wrap">';
    h += '<div class="filter-pills">' +
      '<button class="pill' + (uiFilter.invStatus === 'all' ? ' active' : '') + '" onclick="uiFilterSet(\'invStatus\',\'all\')">Tất cả (' + activeRooms.length + ')</button>' +
      '<button class="pill' + (uiFilter.invStatus === 'unpaid' ? ' active' : '') + '" onclick="uiFilterSet(\'invStatus\',\'unpaid\')">Chưa thu (' + unpaidList.length + ')</button>' +
      '<button class="pill' + (uiFilter.invStatus === 'paid' ? ' active' : '') + '" onclick="uiFilterSet(\'invStatus\',\'paid\')">Đã thu (' + paidList.length + ')</button>' +
      '</div>';
    if (floors.length > 1) {
      h += '<select class="form-control cal-mini-sel" onchange="uiFilterSet(\'invFloor\',this.value)">' +
        '<option value="all"' + (uiFilter.invFloor === 'all' ? ' selected' : '') + '>Mọi tầng</option>' +
        floors.map(function (f) { return '<option value="' + f + '"' + (String(uiFilter.invFloor) === String(f) ? ' selected' : '') + '>T' + f + '</option>'; }).join('') +
        '</select>';
    }
    h += '</div></div>';

    h += '<div id="invoice-room-bar" class="inv-list-scroll" onscroll="lastInvoiceScrollPos=this.scrollTop">';
    if (!listRooms.length) h += '<div class="text-center text-xs text-gray-400 p-6">Không có phòng phù hợp.</div>';
    listRooms.forEach(function (r) {
      var c = getCustomer(r.customerId);
      var inv = invCache[r.id];
      var pd = isPaid(r.id, selectedMonth, selectedYear);
      var sel = r.id === selectedInvoiceRoomId;
      h += '<button type="button" class="inv-room-item ' + (pd ? 'paid' : 'unpaid') + (sel ? ' active' : '') + '" onclick="selectedInvoiceRoomId=\'' + r.id + '\';render()">' +
        '<div style="flex:1;min-width:0">' +
          '<div class="flex items-center gap-1.5"><strong class="text-sm">' + escH(r.name) + '</strong>' +
            (inv.rentInfo && inv.rentInfo.isProrated ? '<span class="room-mini-tag" style="background:#ffedd5;color:#9a3412">' + inv.rentInfo.days + ' ngày</span>' : '') +
          '</div>' +
          '<div class="text-xs text-gray-500" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escH(c ? c.name : 'Chưa cập nhật') + '</div>' +
        '</div>' +
        '<div class="text-right">' +
          '<div class="font-bold text-xs ' + (pd ? 'text-green-700' : 'text-indigo-700') + '">' + fmtNum(inv.total) + 'đ</div>' +
          '<div class="text-xs">' + (pd ? '✅' : '⏳') + '</div>' +
        '</div></button>';
    });
    h += '</div>';

    var unpaidInFilter = listRooms.filter(function (r) { return !isPaid(r.id, selectedMonth, selectedYear); });
    if (unpaidInFilter.length > 1) {
      h += '<div class="p-2.5 border-t" style="background:rgba(240,253,244,.8)">' +
        '<button class="btn btn-success btn-sm w-full justify-center" onclick="markFilteredInvoicesPaid()">&#10003; Xác nhận đã thu ' + unpaidInFilter.length + ' phòng đang lọc</button></div>';
    }
    h += '</div>';

    // Cột phải: Chi tiết hóa đơn phòng đang chọn
    var r = listRooms.find(function (x) { return x.id === selectedInvoiceRoomId; }) || activeRooms.find(function (x) { return x.id === selectedInvoiceRoomId; });
    h += '<div>';
    if (r) {
      var c = getCustomer(r.customerId);
      var inv = invCache[r.id] || calcInvoice(r, selectedMonth, selectedYear);
      var isPd = isPaid(r.id, selectedMonth, selectedYear);
      var ri = inv.rentInfo;

      h += '<div class="single-invoice-card" style="max-width:540px">';
      if (isPd) h += '<div class="stamp-paid">ĐÃ THANH TOÁN<br>PAID</div>';
      h += '<div class="invoice-content">';
      h += '<div class="text-center mb-5"><h2 class="text-xl font-black text-indigo-800">HÓA ĐƠN TIỀN PHÒNG</h2>' +
        '<p class="text-sm text-gray-500 mt-1">Tháng ' + selectedMonth + ' / ' + selectedYear + ' — <strong>Phòng ' + escH(r.name) + '</strong></p></div>';
      h += '<div class="flex justify-between text-sm mb-4 border-b border-gray-200 pb-3">' +
        '<div><span class="text-gray-500">Khách thuê:</span> <span class="font-bold">' + escH(c ? c.name : 'Chưa cập nhật') + '</span></div>' +
        '<div><span class="text-gray-500">Lập lúc:</span> <span class="font-semibold">' + new Date().toLocaleDateString('vi-VN') + '</span></div></div>';

      h += '<div class="space-y-3 text-sm">';
      var rentSub = '';
      if (ri && ri.isProrated) {
        rentSub = '<br><span class="text-xs text-orange-600 font-semibold">Ở lẻ ' + ri.days + ' ngày (' + ri.parts.map(function (p) { return p.formula; }).join(' + ') + ')</span>';
      }
      h += '<div class="flex justify-between items-center border-b border-dashed border-gray-200 pb-2"><div><span class="font-medium text-gray-700">Tiền phòng:</span>' + rentSub + '</div><span class="font-bold">' + fmt(inv.rentAmount) + '</span></div>';
      h += '<div class="flex justify-between items-center border-b border-dashed border-gray-200 pb-2"><div><span class="font-medium text-gray-700">Tiền điện</span><br><span class="text-xs text-gray-400">(' + inv.eUsage + ' kWh × ' + fmtNum(settings.electricPrice) + 'đ)</span></div><span class="font-bold text-yellow-600">' + fmt(inv.eTotal) + '</span></div>';
      h += '<div class="flex justify-between items-center border-b border-dashed border-gray-200 pb-2"><div><span class="font-medium text-gray-700">Tiền nước</span><br><span class="text-xs text-gray-400">(' + inv.wUsage + ' m³ × ' + fmtNum(settings.waterPrice) + 'đ)</span></div><span class="font-bold text-cyan-600">' + fmt(inv.wTotal) + '</span></div>';
      (inv.otherFees || []).forEach(function (f) {
        h += '<div class="flex justify-between items-center border-b border-dashed border-gray-200 pb-2"><span class="font-medium text-gray-700">' + escH(f.name || 'Chi phí khác') + '</span><span class="font-bold text-orange-600">' + fmt(f.amount) + '</span></div>';
      });
      h += '</div>';

      h += '<div class="flex justify-between items-center mt-5 pt-4 border-t-2 border-gray-800"><span class="font-black text-lg">TỔNG CỘNG:</span><span class="font-black text-2xl text-indigo-700">' + fmt(inv.total) + '</span></div>';

      h += '<div class="mt-6 flex gap-2 flex-wrap">';
      h += '<button class="btn btn-outline flex-1 justify-center" onclick="openInvoiceModal(\'' + r.id + '\')">' + ico('printer') + ' In HĐ</button>';
      h += '<button class="btn btn-outline flex-1 justify-center" onclick="copyInvoiceImage(\'' + r.id + '\')">&#128203; Copy ảnh</button>';
      if (isPd) h += '<button class="btn btn-ghost flex-1 justify-center text-sm" onclick="togglePayment(\'' + r.id + '\')">&#10005; Hủy thu tiền</button>';
      else h += '<button class="btn btn-success flex-1 justify-center text-sm" onclick="togglePayment(\'' + r.id + '\')">&#128176; Xác nhận đã thu</button>';
      h += '</div></div></div>';
    }
    h += '</div></div></div>';
    return h;
  }

  function markFilteredInvoicesPaid() {
    var activeRooms = rooms.filter(function (r) { return isActiveInMonth(r, selectedMonth, selectedYear); });
    var q = normSearch(uiFilter.invSearch);
    var targets = activeRooms.filter(function (r) {
      if (isPaid(r.id, selectedMonth, selectedYear)) return false;
      if (uiFilter.invFloor !== 'all' && Number(r.floor) !== Number(uiFilter.invFloor)) return false;
      if (q) { var c = getCustomer(r.customerId); if (normSearch(r.name + ' ' + (c ? c.name : '')).indexOf(q) < 0) return false; }
      return true;
    });
    if (!targets.length) return;
    if (!confirm('Xác nhận ĐÃ THU tiền cho ' + targets.length + ' phòng trong tháng ' + selectedMonth + '/' + selectedYear + '?')) return;
    var nowIso = new Date().toISOString();
    targets.forEach(function (r) {
      var inv = calcInvoice(r, selectedMonth, selectedYear);
      payments[payKey(r.id, selectedMonth, selectedYear)] = { amount: inv.total, paidAt: nowIso, month: selectedMonth, year: selectedYear, roomId: r.id };
    });
    render();
    showToast('Đã xác nhận thu tiền ' + targets.length + ' phòng!', 'success');
  }

  // ---------- 7. CÔNG VIỆC NÂNG CẤP (LỌC TAG & TÌM KIẾM) ----------
  function renderSmartTasks() {
    var allTags = [];
    tasks.forEach(function (t) { (t.tags || []).forEach(function (tg) { if (allTags.indexOf(tg) < 0) allTags.push(tg); }); });
    var q = normSearch(uiFilter.taskSearch);
    var filtered = tasks.filter(function (t) {
      if (uiFilter.taskTag !== 'all' && (t.tags || []).indexOf(uiFilter.taskTag) < 0) return false;
      if (q && normSearch(t.text + ' ' + (t.tags || []).join(' ')).indexOf(q) < 0) return false;
      return true;
    });
    var pending = filtered.filter(function (t) { return !t.isDone; });
    var done = filtered.filter(function (t) { return t.isDone; });

    var h = '<div class="space-y-4">';
    h += '<div class="page-header"><div class="section-title">&#128203; Quản lý Sự vụ (' + pending.length + ' chờ · ' + done.length + ' xong)</div></div>';
    h += '<div class="card p-4 flex gap-3 items-center" style="background:rgba(238,242,255,.85);border-color:#c7d2fe">' +
      '<input id="new-task-input" class="form-control" placeholder="Nhập sự vụ mới (VD: B08 sửa máy lạnh, Tầng B thay bóng đèn)..." style="flex:1;border-color:#a5b4fc" onkeydown="if(event.key===\'Enter\') addNewTask()">' +
      '<button class="btn btn-primary" onclick="addNewTask()">' + ico('plus') + ' Thêm</button></div>';

    if (tasks.length > 0) {
      h += '<div class="card p-3 flex items-center gap-2 flex-wrap">';
      h += '<div class="search-box" style="min-width:200px;max-width:280px"><span class="search-ico">&#128269;</span>' +
        '<input id="task-search-inp" class="form-control" placeholder="Lọc công việc…" value="' + escH(uiFilter.taskSearch) + '" oninput="uiFilterSet(\'taskSearch\',this.value,\'task-search-inp\')"></div>';
      h += '<div class="filter-pills">';
      h += '<button class="pill' + (uiFilter.taskTag === 'all' ? ' active' : '') + '" onclick="uiFilterSet(\'taskTag\',\'all\')">Tất cả nhãn</button>';
      allTags.slice(0, 12).forEach(function (tg) {
        h += '<button class="pill' + (uiFilter.taskTag === tg ? ' active' : '') + '" onclick="uiFilterSet(\'taskTag\',\'' + escH(tg).replace(/'/g, "\\'") + '\')">' + escH(tg) + '</button>';
      });
      h += '</div></div>';
    }

    h += '<div class="grid g2 gap-4">';
    h += '<div class="card p-5"><div class="font-bold text-base mb-3 text-orange-600">&#9203; Cần giải quyết (' + pending.length + ')</div>';
    if (!pending.length) h += '<div class="text-gray-400 italic text-sm text-center py-4">Không có sự vụ tồn đọng.</div>';
    else { h += '<div class="space-y-2">'; pending.sort(function (a, b) { return b.createdAt - a.createdAt; }).forEach(function (t) { h += buildTaskRow(t); }); h += '</div>'; }
    h += '</div>';

    h += '<div class="card p-5"><div class="font-bold text-base mb-3 text-green-700">&#10003; Đã giải quyết (' + done.length + ')</div>';
    if (!done.length) h += '<div class="text-gray-400 italic text-sm text-center py-4">Chưa có sự vụ hoàn thành.</div>';
    else { h += '<div class="space-y-2">'; done.sort(function (a, b) { return b.createdAt - a.createdAt; }).forEach(function (t) { h += buildTaskRow(t); }); h += '</div>'; }
    h += '</div></div></div>';
    return h;
  }

  // ---------- Helpers điều khiển bộ lọc (giữ focus khi đang gõ tìm kiếm) ----------
  function uiFilterSet(k, v, focusId) {
    uiFilter[k] = v;
    if (k === 'custSearch' || k === 'custStatus') uiFilter.custPage = 1;
    render();
    if (focusId) {
      setTimeout(function () {
        var el = document.getElementById(focusId);
        if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
      }, 0);
    }
  }
  function uiSetRoomsView(v) { prefs.roomsView = v; savePrefs(); render(); }
  function uiSetCustPage(p) { uiFilter.custPage = Math.max(1, p); render(); }
  function uiSetCustPageSize(s) { uiFilter.custPageSize = s; uiFilter.custPage = 1; render(); }

  // Xuất API toàn cục
  window.SmartUI = {
    applyBodyPrefs: applyBodyPrefs,
    updateSidebarBadges: updateSidebarBadges,
    renderDashboard: renderSmartDashboard,
    renderRooms: renderSmartRooms,
    renderCustomers: renderSmartCustomers,
    renderUtilities: renderSmartUtilities,
    renderInvoices: renderSmartInvoices,
    renderTasks: renderSmartTasks
  };

  window.toggleDensity = toggleDensity;
  window.toggleSidebar = toggleSidebar;
  window.openCmdPalette = openCmdPalette;
  window.closeCmdPalette = closeCmdPalette;
  window.renderCmdResults = renderCmdResults;
  window.runCmdItem = runCmdItem;
  window.uiFilterSet = uiFilterSet;
  window.uiSetRoomsView = uiSetRoomsView;
  window.uiSetCustPage = uiSetCustPage;
  window.uiSetCustPageSize = uiSetCustPageSize;
  window.openAddRoomModal = openAddRoomModal;
  window.deleteRoom = deleteRoom;
  window.utilKeyNav = utilKeyNav;
  window.markFilteredInvoicesPaid = markFilteredInvoicesPaid;
})();
