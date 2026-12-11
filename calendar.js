// =====================================================================
// TRỌ MANAGER — LỊCH THUÊ PHÒNG (KIỂU BOOKING KHÁCH SẠN) & TÍNH TIỀN THEO NGÀY
// =====================================================================
// Hỗ trợ:
//  - Cột trên là các tháng liên tiếp xuyên năm (VD: 11/2026, 12/2026, 01/2027...)
//  - Chế độ xem Lịch Ngày chi tiết (1..31) trong từng tháng
//  - Các dòng là Mã phòng — Tên khách (gộp theo phòng hoặc tách từng lượt ở)
//  - Tự động tính tiền phòng theo ngày lẻ:
//      • Ở trọn tháng (VD 01/11/2026 – 30/11/2026): tính tròn giá tháng (3.000.000đ)
//      • Ở lẻ ngày (VD 01/11/2026 – 10/11/2026 = 10 ngày): (3.000.000 / 30) * 10 = 1.000.000đ
//  - Tùy chọn mẫu số chia: Chuẩn 30 ngày (mặc định) hoặc số ngày thực tế của tháng (28/29/30/31)

(function () {
  var DAY_MS = 86400000;

  // Trạng thái giao diện Lịch
  var calState = {
    viewMode: 'months',     // 'months' (ma trận tháng) | 'days' (lịch từng ngày trong tháng)
    startMonth: 0,          // khởi tạo động theo selectedMonth
    startYear: 0,           // khởi tạo động theo selectedYear
    monthCount: 6,          // số cột tháng hiển thị: 4, 6, 9, 12
    search: '',
    floor: 'all',
    filter: 'all',          // 'all' | 'occupied' | 'empty' | 'prorated' | 'booked'
    rowMode: 'room',        // 'room' (mỗi phòng 1 dòng) | 'stay' (tách từng khách 1 dòng)
    editingBookingId: null
  };

  var BOOKING_STATUS = {
    staying:   { label: 'Đang ở',       cls: 'bk-staying',   badge: '#dcfce7', color: '#15803d' },
    booked:    { label: 'Đặt trước / Cọc', cls: 'bk-booked', badge: '#dbeafe', color: '#1d4ed8' },
    checkout:  { label: 'Chuẩn bị trả', cls: 'bk-checkout',  badge: '#ffedd5', color: '#c2410c' },
    completed: { label: 'Đã trả phòng', cls: 'bk-completed', badge: '#f1f5f9', color: '#475569' }
  };

  // ---------- Tiện ích ngày an toàn (tránh lệch múi giờ / DST) ----------
  function parseISODay(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return null;
    return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
  }
  function dayToISO(dayNum) {
    var d = new Date(dayNum * DAY_MS);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  function daysInMonthOf(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }
  function monthStartDay(year, month) {
    return Math.floor(Date.UTC(year, month - 1, 1) / DAY_MS);
  }
  function monthEndDay(year, month) {
    return Math.floor(Date.UTC(year, month - 1, daysInMonthOf(year, month)) / DAY_MS);
  }
  function fmtMMYYYY(month, year) {
    return String(month).padStart(2, '0') + '/' + year;
  }
  function fmtDDMM(dayNum) {
    var d = new Date(dayNum * DAY_MS);
    return String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0');
  }
  function addMonthYM(year, month, delta) {
    var total = year * 12 + (month - 1) + delta;
    var y = Math.floor(total / 12);
    var m = ((total % 12) + 12) % 12 + 1;
    return { year: y, month: m };
  }
  function getProrateBasis() {
    return (typeof settings !== 'undefined' && settings.prorateBasis === 'actual') ? 'actual' : '30';
  }

  // ---------- CÔNG THỨC TÍNH TIỀN THUÊ THEO NGÀY TRONG 1 THÁNG ----------
  // startDate, endDate: 'YYYY-MM-DD' (endDate trống = đang ở tiếp không giới hạn)
  // Ví dụ:
  //   01/11/2026 -> 30/11/2026 (30/30 ngày), giá 3.000.000 => Tròn tháng = 3.000.000đ
  //   01/11/2026 -> 10/11/2026 (10 ngày), giá 3.000.000 => 3.000.000 / 30 * 10 = 1.000.000đ
  function calcProratedRentForMonth(startDate, endDate, monthlyPrice, year, month, basis) {
    var price = Number(monthlyPrice) || 0;
    var dim = daysInMonthOf(year, month);
    var mStart = monthStartDay(year, month);
    var mEnd = monthEndDay(year, month);
    var bStart = parseISODay(startDate);
    if (bStart === null) {
      return { active: false, days: 0, daysInMonth: dim, isFullMonth: false, amount: 0, divisor: 30, leftPct: 0, widthPct: 0, formula: '' };
    }
    var bEnd = endDate ? parseISODay(endDate) : mEnd;
    if (bEnd === null || bEnd < bStart) {
      return { active: false, days: 0, daysInMonth: dim, isFullMonth: false, amount: 0, divisor: 30, leftPct: 0, widthPct: 0, formula: '' };
    }
    if (bStart > mEnd || bEnd < mStart) {
      return { active: false, days: 0, daysInMonth: dim, isFullMonth: false, amount: 0, divisor: 30, leftPct: 0, widthPct: 0, formula: '' };
    }

    var effStart = Math.max(bStart, mStart);
    var effEnd = Math.min(bEnd, mEnd);
    var days = effEnd - effStart + 1;
    var startDom = effStart - mStart + 1;
    var endDom = effEnd - mStart + 1;
    var isFullMonth = (days >= dim);
    var useBasis = basis || getProrateBasis();
    var divisor = useBasis === 'actual' ? dim : 30;

    var amount, formula;
    if (isFullMonth) {
      amount = price;
      formula = 'Tròn tháng (' + fmtNum(price) + 'đ)';
    } else {
      amount = Math.min(price, Math.round((price / divisor) * days));
      formula = fmtNum(price) + ' / ' + divisor + ' × ' + days + ' ngày = ' + fmtNum(amount) + 'đ';
    }

    return {
      active: true,
      days: days,
      daysInMonth: dim,
      startDom: startDom,
      endDom: endDom,
      effStartISO: dayToISO(effStart),
      effEndISO: dayToISO(effEnd),
      effRangeText: fmtDDMM(effStart) + '–' + fmtDDMM(effEnd),
      isFullMonth: isFullMonth,
      divisor: divisor,
      monthlyPrice: price,
      amount: amount,
      formula: formula,
      leftPct: ((startDom - 1) / dim) * 100,
      widthPct: (days / dim) * 100
    };
  }

  // Tính bảng tiền chi tiết xuyên suốt các tháng của 1 lượt thuê
  function calcBookingBreakdown(startDate, endDate, monthlyPrice, basis, maxMonths) {
    var bStart = parseISODay(startDate);
    if (bStart === null) return { months: [], totalDays: 0, totalAmount: 0 };
    var dStart = new Date(bStart * DAY_MS);
    var sy = dStart.getUTCFullYear(), sm = dStart.getUTCMonth() + 1;
    var bEnd = endDate ? parseISODay(endDate) : monthEndDay(sy, sm);
    if (bEnd === null || bEnd < bStart) return { months: [], totalDays: 0, totalAmount: 0 };
    var dEnd = new Date(bEnd * DAY_MS);
    var ey = dEnd.getUTCFullYear(), em = dEnd.getUTCMonth() + 1;

    var list = [], totalDays = 0, totalAmount = 0;
    var limit = maxMonths || 36;
    var cur = { year: sy, month: sm };
    for (var i = 0; i < limit; i++) {
      if (cur.year > ey || (cur.year === ey && cur.month > em)) break;
      var pr = calcProratedRentForMonth(startDate, endDate, monthlyPrice, cur.year, cur.month, basis);
      if (pr.active) {
        list.push(Object.assign({ year: cur.year, month: cur.month, label: fmtMMYYYY(cur.month, cur.year) }, pr));
        totalDays += pr.days;
        totalAmount += pr.amount;
      }
      cur = addMonthYM(cur.year, cur.month, 1);
    }
    return { months: list, totalDays: totalDays, totalAmount: totalAmount };
  }

  // ---------- Đồng bộ hai chiều giữa Phòng (rooms) và Lịch thuê (bookings) ----------
  function roomStatusToBookingStatus(st) {
    if (st === 'Đã nhận cọc' || st === 'Da nhan coc') return 'booked';
    if (st === 'Chuẩn bị trả' || st === 'Chuan bi tra') return 'checkout';
    return 'staying';
  }
  function bookingStatusToRoomStatus(st) {
    if (st === 'booked') return 'Đã nhận cọc';
    if (st === 'checkout') return 'Chuẩn bị trả';
    if (st === 'completed') return 'Trống';
    return 'Đang thuê';
  }

  function guestDisplayName(b) {
    if (b.customerId) {
      var c = getCustomer(b.customerId);
      if (c && c.name) return c.name;
    }
    return b.guestName || 'Khách thuê';
  }

  // Đồng bộ phòng vừa sửa vào bản ghi booking liên kết (id = 'room_' + room.id)
  function syncRoomToBooking(room) {
    if (!room || !Array.isArray(bookings)) return;
    var autoId = 'room_' + room.id;
    var idx = bookings.findIndex(function (b) { return b.id === autoId; });
    var isOccupied = room.status !== 'Trống' && room.status !== 'Trong' && !!room.startDate;
    if (!isOccupied) {
      if (idx >= 0) bookings.splice(idx, 1);
      return;
    }
    var c = room.customerId ? getCustomer(room.customerId) : null;
    var bObj = {
      id: autoId,
      roomId: room.id,
      customerId: room.customerId || '',
      guestName: c ? c.name : (idx >= 0 ? bookings[idx].guestName : ''),
      startDate: room.startDate || '',
      endDate: room.endDate || '',
      monthlyPrice: String(room.price || '0'),
      deposit: String(room.deposit || '0'),
      status: roomStatusToBookingStatus(room.status),
      note: idx >= 0 ? (bookings[idx].note || '') : ''
    };
    if (idx >= 0) bookings[idx] = bObj;
    else bookings.push(bObj);
  }

  // Đảm bảo toàn bộ phòng đang có khách hiện sẵn trên Lịch khi mở lần đầu
  function ensureRoomBookingsSynced() {
    if (!Array.isArray(bookings)) window.bookings = [];
    rooms.forEach(function (r) {
      if (r.status === 'Trống' || r.status === 'Trong' || !r.startDate) return;
      var autoId = 'room_' + r.id;
      var hasAny = bookings.some(function (b) {
        return b.id === autoId || (b.roomId === r.id && b.startDate === r.startDate && b.customerId === (r.customerId || ''));
      });
      if (!hasAny) syncRoomToBooking(r);
    });
  }

  // Lấy toàn bộ booking của 1 phòng (sắp xếp theo ngày bắt đầu)
  function getBookingsForRoom(roomId) {
    return (bookings || []).filter(function (b) { return b.roomId === roomId; })
      .sort(function (a, b) { return String(a.startDate || '').localeCompare(String(b.startDate || '')); });
  }

  // Tính tiền phòng thông minh cho 1 phòng trong tháng/năm (dùng cho Hóa Đơn, Dashboard, Tài chính)
  function calcRoomMonthRent(room, month, year) {
    var useAutoProrate = !(typeof settings !== 'undefined' && settings.autoProrateInvoice === false);
    var price = Number(room.price) || 0;
    var rBookings = getBookingsForRoom(room.id);
    var hits = [];
    rBookings.forEach(function (b) {
      var pr = calcProratedRentForMonth(b.startDate, b.endDate, b.monthlyPrice || room.price, year, month);
      if (pr.active) hits.push({ booking: b, pr: pr });
    });

    if (hits.length > 0) {
      var totalAmt = 0, totalDays = 0, anyPartial = false;
      var parts = [];
      hits.forEach(function (h) {
        var amt = useAutoProrate ? h.pr.amount : (Number(h.booking.monthlyPrice || room.price) || 0);
        totalAmt += amt;
        totalDays += h.pr.days;
        if (!h.pr.isFullMonth) anyPartial = true;
        parts.push({
          guestName: guestDisplayName(h.booking),
          days: h.pr.days,
          isFullMonth: h.pr.isFullMonth,
          range: h.pr.effRangeText,
          amount: amt,
          formula: h.pr.formula,
          monthlyPrice: h.pr.monthlyPrice,
          divisor: h.pr.divisor
        });
      });
      return {
        amount: totalAmt,
        days: totalDays,
        isProrated: useAutoProrate && anyPartial,
        parts: parts,
        primary: hits[0].pr
      };
    }

    // Fallback về startDate/endDate trực tiếp của phòng
    if (room.startDate) {
      var prRoom = calcProratedRentForMonth(room.startDate, room.endDate, price, year, month);
      if (prRoom.active) {
        var amtRoom = useAutoProrate ? prRoom.amount : price;
        return {
          amount: amtRoom,
          days: prRoom.days,
          isProrated: useAutoProrate && !prRoom.isFullMonth,
          parts: [{ guestName: '', days: prRoom.days, isFullMonth: prRoom.isFullMonth, range: prRoom.effRangeText, amount: amtRoom, formula: prRoom.formula, monthlyPrice: price, divisor: prRoom.divisor }],
          primary: prRoom
        };
      }
    }

    return { amount: price, days: daysInMonthOf(year, month), isProrated: false, parts: [], primary: null };
  }

  // Kiểm tra xung đột ngày cùng phòng
  function findBookingOverlap(roomId, startDate, endDate, excludeId) {
    var s1 = parseISODay(startDate);
    if (s1 === null) return null;
    var e1 = endDate ? parseISODay(endDate) : 9999999;
    var list = getBookingsForRoom(roomId);
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      if (b.id === excludeId) continue;
      var s2 = parseISODay(b.startDate);
      var e2 = b.endDate ? parseISODay(b.endDate) : 9999999;
      if (s2 !== null && s1 <= e2 && s2 <= e1) return b;
    }
    return null;
  }

  // ---------- Khởi tạo mốc thời gian Lịch ----------
  function ensureCalendarAnchor() {
    if (!calState.startMonth || !calState.startYear) {
      calState.startMonth = typeof selectedMonth !== 'undefined' ? selectedMonth : (new Date().getMonth() + 1);
      calState.startYear = typeof selectedYear !== 'undefined' ? selectedYear : new Date().getFullYear();
    }
  }

  function getVisibleMonths() {
    ensureCalendarAnchor();
    var arr = [];
    for (var i = 0; i < calState.monthCount; i++) {
      var ym = addMonthYM(calState.startYear, calState.startMonth, i);
      arr.push({ year: ym.year, month: ym.month, label: fmtMMYYYY(ym.month, ym.year), dim: daysInMonthOf(ym.year, ym.month) });
    }
    return arr;
  }

  function getAllFloors() {
    var set = {};
    rooms.forEach(function (r) { set[Number(r.floor) || 1] = 1; });
    return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
  }

  // ---------- Xây dựng danh sách dòng hiển thị ----------
  function buildCalendarRows(months) {
    ensureRoomBookingsSynced();
    var q = vnStrip(String(calState.search || '').toLowerCase()).trim();
    var rows = [];

    rooms.forEach(function (r) {
      if (calState.floor !== 'all' && Number(r.floor) !== Number(calState.floor)) return;
      var rBooks = getBookingsForRoom(r.id);

      // Lọc booking có giao với ít nhất 1 tháng đang xem
      var activeInSpan = rBooks.filter(function (b) {
        return months.some(function (m) {
          return calcProratedRentForMonth(b.startDate, b.endDate, b.monthlyPrice || r.price, m.year, m.month).active;
        });
      });

      var roomCust = r.customerId ? getCustomer(r.customerId) : null;
      var roomGuestNames = activeInSpan.map(guestDisplayName);
      if (roomCust && roomCust.name && roomGuestNames.indexOf(roomCust.name) < 0) roomGuestNames.unshift(roomCust.name);

      // Tìm kiếm thông minh không dấu theo mã phòng, tên khách, SĐT
      if (q) {
        var hay = vnStrip((r.name + ' ' + roomGuestNames.join(' ') + ' ' + (roomCust ? roomCust.phone : '')).toLowerCase());
        if (hay.indexOf(q) < 0) return;
      }

      if (calState.rowMode === 'stay' && activeInSpan.length > 0) {
        // Mỗi lượt thuê (khách) là 1 dòng riêng: "C02 — Chị D"
        activeInSpan.forEach(function (b) {
          rows.push({ room: r, guestLabel: guestDisplayName(b), bookings: [b], primaryBooking: b });
        });
      } else {
        var primaryGuest = activeInSpan.length ? guestDisplayName(activeInSpan[0]) : (roomCust ? roomCust.name : '');
        rows.push({
          room: r,
          guestLabel: primaryGuest,
          extraGuests: activeInSpan.length > 1 ? (activeInSpan.length - 1) : 0,
          bookings: activeInSpan,
          primaryBooking: activeInSpan[0] || null
        });
      }
    });

    // Lọc theo trạng thái
    if (calState.filter !== 'all') {
      rows = rows.filter(function (row) {
        if (calState.filter === 'occupied') return row.bookings.length > 0;
        if (calState.filter === 'empty') return row.bookings.length === 0;
        if (calState.filter === 'booked') return row.bookings.some(function (b) { return b.status === 'booked'; });
        if (calState.filter === 'prorated') {
          return row.bookings.some(function (b) {
            return months.some(function (m) {
              var pr = calcProratedRentForMonth(b.startDate, b.endDate, b.monthlyPrice || row.room.price, m.year, m.month);
              return pr.active && !pr.isFullMonth;
            });
          });
        }
        return true;
      });
    }

    return rows;
  }

  // ---------- RENDER CHÍNH: MENU LỊCH ----------
  function renderCalendar() {
    ensureCalendarAnchor();
    var months = getVisibleMonths();
    var rows = buildCalendarRows(months);
    var floors = getAllFloors();
    var basis = getProrateBasis();

    // Tính tổng KPI toàn bộ các tháng đang xem
    var colTotals = months.map(function () { return { amount: 0, activeRooms: {}, proratedCount: 0 }; });
    var grandTotal = 0, totalProratedCount = 0, totalProratedAmt = 0;

    rows.forEach(function (row) {
      months.forEach(function (m, mi) {
        row.bookings.forEach(function (b) {
          var pr = calcProratedRentForMonth(b.startDate, b.endDate, b.monthlyPrice || row.room.price, m.year, m.month, basis);
          if (pr.active) {
            colTotals[mi].amount += pr.amount;
            colTotals[mi].activeRooms[row.room.id] = 1;
            grandTotal += pr.amount;
            if (!pr.isFullMonth) {
              colTotals[mi].proratedCount++;
              totalProratedCount++;
              totalProratedAmt += pr.amount;
            }
          }
        });
      });
    });

    var avgOcc = 0;
    if (rooms.length && months.length) {
      var sumOcc = colTotals.reduce(function (s, c) { return s + Object.keys(c.activeRooms).length / rooms.length; }, 0);
      avgOcc = Math.round((sumOcc / months.length) * 100);
    }

    var h = '<div class="space-y-4">';

    // Header
    h += '<div class="page-header">';
    h += '<div><div class="section-title">&#128197; Lịch thuê phòng (Booking)</div>' +
         '<div class="text-xs text-gray-500 mt-1">Theo dõi lịch ở xuyên tháng · Tự động tính tiền tròn tháng hoặc chia theo ngày lẻ</div></div>';
    h += '<div class="flex items-center gap-2 flex-wrap">';
    h += '<div class="seg-ctrl">';
    h += '<button class="' + (calState.viewMode === 'months' ? 'active' : '') + '" onclick="calSet(\'viewMode\',\'months\')">&#128202; Lịch Tháng</button>';
    h += '<button class="' + (calState.viewMode === 'days' ? 'active' : '') + '" onclick="calSet(\'viewMode\',\'days\')">&#128198; Lịch Ngày (' + fmtMMYYYY(calState.startMonth, calState.startYear) + ')</button>';
    h += '</div>';
    h += '<button class="btn btn-primary btn-sm" onclick="openBookingModal()">' + ico('plus') + ' Thêm lịch thuê</button>';
    h += '</div></div>';

    // KPI Strip 4 cột gọn gàng
    h += '<div class="kpi-grid kpi-4">';
    h += '<div class="card kpi"><div class="label">Dự thu kỳ xem (' + months.length + ' tháng)</div><div class="value text-indigo-600">' + fmt(grandTotal) + '</div><div class="sub">' + months[0].label + ' → ' + months[months.length - 1].label + '</div></div>';
    h += '<div class="card kpi" style="background:rgba(240,253,244,.8);border-color:#bbf7d0"><div class="label text-green-700">Tiền phòng ' + months[0].label + '</div><div class="value text-green-700">' + fmt(colTotals[0].amount) + '</div><div class="sub text-green-600">' + Object.keys(colTotals[0].activeRooms).length + ' / ' + rooms.length + ' phòng có khách</div></div>';
    h += '<div class="card kpi"><div class="label">Công suất trung bình</div><div class="value text-blue-600">' + avgOcc + '%</div><div class="sub">Hiển thị ' + rows.length + ' dòng dữ liệu</div></div>';
    h += '<div class="card kpi" style="background:rgba(255,247,237,.85);border-color:#fed7aa"><div class="label text-orange-700">Lượt tính ngày lẻ</div><div class="value text-orange-600">' + totalProratedCount + ' lượt</div><div class="sub text-orange-600">' + (totalProratedCount ? ('Tổng ' + fmt(totalProratedAmt)) : 'Đều ở tròn tháng') + ' · Chia ' + (basis === 'actual' ? 'ngày thực' : '30 ngày') + '</div></div>';
    h += '</div>';

    // Thanh công cụ thời gian + lọc thông minh
    h += '<div class="card p-3 space-y-3">';
    h += '<div class="flex items-center justify-between flex-wrap gap-2">';

    // Điều hướng tháng/năm
    h += '<div class="flex items-center gap-1.5 flex-wrap">';
    h += '<button class="btn btn-outline btn-sm" onclick="calShift(-1)" title="Tháng trước">&#9664;</button>';
    var mOpts = '';
    for (var mi = 1; mi <= 12; mi++) mOpts += '<option value="' + mi + '"' + (calState.startMonth === mi ? ' selected' : '') + '>Tháng ' + String(mi).padStart(2, '0') + '</option>';
    var yOpts = '';
    var baseY = new Date().getFullYear();
    for (var yi = baseY - 2; yi <= baseY + 4; yi++) yOpts += '<option value="' + yi + '"' + (calState.startYear === yi ? ' selected' : '') + '>' + yi + '</option>';
    h += '<select class="form-control cal-mini-sel" onchange="calSet(\'startMonth\', Number(this.value))">' + mOpts + '</select>';
    h += '<select class="form-control cal-mini-sel" onchange="calSet(\'startYear\', Number(this.value))">' + yOpts + '</select>';
    h += '<button class="btn btn-outline btn-sm" onclick="calGoToday()">Hôm nay</button>';
    h += '<button class="btn btn-outline btn-sm" onclick="calShift(1)" title="Tháng sau">&#9654;</button>';
    if (calState.viewMode === 'months') {
      h += '<select class="form-control cal-mini-sel" onchange="calSet(\'monthCount\', Number(this.value))" title="Số tháng hiển thị">';
      [4, 6, 9, 12].forEach(function (n) {
        h += '<option value="' + n + '"' + (calState.monthCount === n ? ' selected' : '') + '>' + n + ' tháng</option>';
      });
      h += '</select>';
    }
    h += '</div>';

    // Công thức tính lẻ + chế độ dòng
    h += '<div class="flex items-center gap-2 flex-wrap text-xs">';
    h += '<label class="flex items-center gap-1.5 text-gray-600 font-semibold">Tính ngày lẻ: ' +
      '<select class="form-control cal-mini-sel" onchange="calSetBasis(this.value)">' +
      '<option value="30"' + (basis === '30' ? ' selected' : '') + '>Chia 30 ngày chuẩn</option>' +
      '<option value="actual"' + (basis === 'actual' ? ' selected' : '') + '>Theo số ngày của tháng</option>' +
      '</select></label>';
    h += '<div class="seg-ctrl seg-sm">';
    h += '<button class="' + (calState.rowMode === 'room' ? 'active' : '') + '" onclick="calSet(\'rowMode\',\'room\')" title="Mỗi phòng 1 dòng">Theo phòng</button>';
    h += '<button class="' + (calState.rowMode === 'stay' ? 'active' : '') + '" onclick="calSet(\'rowMode\',\'stay\')" title="Tách từng lượt khách">Theo khách</button>';
    h += '</div>';
    h += '</div>';
    h += '</div>';

    // Dòng lọc tìm kiếm + Tầng + Trạng thái
    h += '<div class="flex items-center gap-2 flex-wrap pt-2 border-t">';
    h += '<div class="search-box" style="min-width:210px;flex:1;max-width:300px">' +
      '<span class="search-ico">&#128269;</span>' +
      '<input id="cal-search-inp" class="form-control" placeholder="Tìm phòng (B08, C02) hoặc tên khách…" value="' + escH(calState.search) + '" oninput="calSetSearch(this.value)">' +
      (calState.search ? '<button class="search-clear" onclick="calSetSearch(\'\')">&#10005;</button>' : '') +
      '</div>';

    h += '<div class="filter-pills">';
    h += '<button class="pill' + (calState.floor === 'all' ? ' active' : '') + '" onclick="calSet(\'floor\',\'all\')">Tất cả tầng</button>';
    floors.forEach(function (f) {
      h += '<button class="pill' + (String(calState.floor) === String(f) ? ' active' : '') + '" onclick="calSet(\'floor\',' + f + ')">Tầng ' + f + '</button>';
    });
    h += '</div>';

    h += '<select class="form-control cal-mini-sel ml-auto" onchange="calSet(\'filter\',this.value)">' +
      '<option value="all"' + (calState.filter === 'all' ? ' selected' : '') + '>Tất cả trạng thái</option>' +
      '<option value="occupied"' + (calState.filter === 'occupied' ? ' selected' : '') + '>Có lịch thuê trong kỳ</option>' +
      '<option value="empty"' + (calState.filter === 'empty' ? ' selected' : '') + '>Phòng trống trong kỳ</option>' +
      '<option value="prorated"' + (calState.filter === 'prorated' ? ' selected' : '') + '>Có ở lẻ ngày</option>' +
      '<option value="booked"' + (calState.filter === 'booked' ? ' selected' : '') + '>Đặt trước / Cọc</option>' +
      '</select>';
    h += '</div>';
    h += '</div>';

    // Nội dung bảng lịch (Theo Tháng hoặc Theo Ngày)
    if (calState.viewMode === 'days') {
      h += renderDayGrid(rows, calState.startYear, calState.startMonth, basis);
    } else {
      h += renderMonthMatrix(rows, months, colTotals, grandTotal, basis);
    }

    // Chú thích màu
    h += '<div class="flex items-center justify-between flex-wrap gap-3 text-xs text-gray-500 px-1">';
    h += '<div class="flex items-center gap-3 flex-wrap">';
    h += '<span class="flex items-center gap-1.5"><span class="cal-legend bk-staying"></span> Đang ở (tròn tháng)</span>';
    h += '<span class="flex items-center gap-1.5"><span class="cal-legend bk-partial"></span> Ở lẻ ngày (tự chia ngày)</span>';
    h += '<span class="flex items-center gap-1.5"><span class="cal-legend bk-booked"></span> Đặt trước / Cọc</span>';
    h += '<span class="flex items-center gap-1.5"><span class="cal-legend bk-checkout"></span> Chuẩn bị trả</span>';
    h += '<span class="flex items-center gap-1.5"><span class="cal-legend bk-completed"></span> Đã trả</span>';
    h += '</div>';
    h += '<div>&#128161; Bấm vào <b>ô trống</b> để đặt lịch nhanh · Bấm vào <b>thanh lịch</b> để xem chi tiết &amp; sửa ngày/giá</div>';
    h += '</div>';

    h += '</div>';
    return h;
  }

  // ---------- CHẾ ĐỘ 1: MA TRẬN THEO THÁNG (11/2026 | 12/2026 | 01/2027...) ----------
  function renderMonthMatrix(rows, months, colTotals, grandTotal, basis) {
    var nowY = new Date().getFullYear(), nowM = new Date().getMonth() + 1;
    var h = '<div class="card overflow-hidden">';
    h += '<div class="cal-scroll"><table class="cal-tbl">';

    // Header
    h += '<thead><tr>';
    h += '<th class="cal-sticky-left cal-corner">Mã phòng — Tên khách</th>';
    months.forEach(function (m, mi) {
      var isNow = (m.year === nowY && m.month === nowM);
      var cnt = Object.keys(colTotals[mi].activeRooms).length;
      var pct = rooms.length ? Math.round(cnt / rooms.length * 100) : 0;
      h += '<th class="cal-m-th' + (isNow ? ' is-now' : '') + '">';
      h += '<div class="cal-m-title">' + m.label + (isNow ? ' <span class="cal-now-dot" title="Tháng hiện tại">●</span>' : '') + '</div>';
      h += '<div class="cal-m-sub">' + cnt + ' phòng · ' + pct + '%</div>';
      h += '</th>';
    });
    h += '<th class="cal-total-th">Tổng kỳ</th>';
    h += '</tr></thead>';

    // Body
    h += '<tbody>';
    if (!rows.length) {
      h += '<tr><td colspan="' + (months.length + 2) + '" class="text-center text-gray-400 p-8">Không tìm thấy phòng phù hợp bộ lọc.</td></tr>';
    } else {
      rows.forEach(function (row) {
        var r = row.room;
        var rowTotal = 0;
        var guestText = row.guestLabel ? escH(row.guestLabel) : '<span class="text-gray-400 italic">Trống</span>';
        var extraTag = row.extraGuests ? ' <span class="cal-extra-badge">+' + row.extraGuests + '</span>' : '';

        h += '<tr>';
        h += '<td class="cal-sticky-left cal-room-cell">';
        h += '<div class="cal-room-row-hd">';
        h += '<button class="cal-room-code ' + roomClass(r.status) + '" onclick="openRoomModal(\'' + r.id + '\')" title="Mở thông tin phòng ' + escH(r.name) + '">' + escH(r.name) + '</button>';
        h += '<div class="cal-room-meta">';
        h += '<div class="cal-guest-name">' + guestText + extraTag + '</div>';
        h += '<div class="cal-room-price">T' + r.floor + ' · ' + fmtNum(r.price) + 'đ/th</div>';
        h += '</div>';
        h += '<button class="cal-add-mini" onclick="openBookingModal(null,\'' + r.id + '\')" title="Thêm lịch thuê cho ' + escH(r.name) + '">+</button>';
        h += '</div></td>';

        months.forEach(function (m) {
          var cellHits = [];
          row.bookings.forEach(function (b) {
            var pr = calcProratedRentForMonth(b.startDate, b.endDate, b.monthlyPrice || r.price, m.year, m.month, basis);
            if (pr.active) {
              cellHits.push({ booking: b, pr: pr });
              rowTotal += pr.amount;
            }
          });

          var isNow = (m.year === nowY && m.month === nowM);
          if (!cellHits.length) {
            var defStart = m.year + '-' + String(m.month).padStart(2, '0') + '-01';
            var defEnd = m.year + '-' + String(m.month).padStart(2, '0') + '-' + String(m.dim).padStart(2, '0');
            h += '<td class="cal-cell cal-empty-cell' + (isNow ? ' is-now' : '') + '" onclick="openBookingModal(null,\'' + r.id + '\',\'' + defStart + '\',\'' + defEnd + '\')" title="Bấm để đặt phòng ' + escH(r.name) + ' tháng ' + m.label + '">';
            h += '<span class="cal-empty-plus">+ Đặt</span>';
            h += '</td>';
          } else {
            var paid = typeof isPaid === 'function' && isPaid(r.id, m.month, m.year);
            h += '<td class="cal-cell cal-has-bar' + (isNow ? ' is-now' : '') + '">';
            h += '<div class="cal-cell-stack">';
            cellHits.forEach(function (hit) {
              var b = hit.booking, pr = hit.pr;
              var gName = guestDisplayName(b);
              var stMeta = BOOKING_STATUS[b.status] || BOOKING_STATUS.staying;
              var barCls = (!pr.isFullMonth && b.status === 'staying') ? 'bk-partial' : stMeta.cls;
              var tip = escH(r.name + ' — ' + gName + '\n' +
                'Thời gian trong tháng: ' + pr.effRangeText + ' (' + pr.days + '/' + pr.daysInMonth + ' ngày)\n' +
                'Công thức: ' + pr.formula + '\n' +
                'Hợp đồng: ' + fmtDate(b.startDate) + ' → ' + (b.endDate ? fmtDate(b.endDate) : 'Chưa giới hạn') +
                (paid ? '\n✓ Đã thu tiền tháng này' : ''));
              var daysLabel = pr.isFullMonth ? 'Tròn tháng' : (pr.effRangeText + ' (' + pr.days + 'n)');
              var showGuest = cellHits.length > 1 || (row.guestLabel && gName !== row.guestLabel);

              h += '<div class="cal-bar-track" onclick="openBookingModal(\'' + b.id + '\')" title="' + tip + '">';
              // Thanh tỷ lệ trực quan theo ngày trong tháng
              h += '<div class="cal-bar-fill ' + barCls + '" style="left:' + pr.leftPct.toFixed(2) + '%;width:' + Math.max(8, pr.widthPct).toFixed(2) + '%"></div>';
              // Nội dung chữ nổi rõ ràng không bị cắt dù ở chỉ 3-5 ngày
              h += '<div class="cal-bar-content ' + (pr.isFullMonth ? 'is-full' : 'is-partial') + '">';
              h += '<div class="cal-bar-top">' +
                '<span class="cal-bar-days">' + (showGuest ? ('<b>' + escH(gName) + '</b> · ') : '') + daysLabel + '</span>' +
                (paid ? '<span class="cal-paid-dot" title="Đã thu tiền">&#10003;</span>' : '') +
                '</div>';
              h += '<div class="cal-bar-amt">' + fmtNum(pr.amount) + 'đ</div>';
              h += '</div></div>';
            });
            h += '</div></td>';
          }
        });

        h += '<td class="cal-row-total">' + (rowTotal > 0 ? fmtNum(rowTotal) + 'đ' : '<span class="text-gray-300">-</span>') + '</td>';
        h += '</tr>';
      });
    }
    h += '</tbody>';

    // Footer tổng từng tháng
    h += '<tfoot><tr>';
    h += '<td class="cal-sticky-left cal-foot-lbl">Tổng tiền phòng (' + rows.length + ' dòng)</td>';
    months.forEach(function (m, mi) {
      h += '<td class="cal-foot-val"><div>' + fmtNum(colTotals[mi].amount) + 'đ</div>' +
        (colTotals[mi].proratedCount ? '<div class="cal-foot-sub">' + colTotals[mi].proratedCount + ' lượt lẻ</div>' : '') +
        '</td>';
    });
    h += '<td class="cal-foot-grand">' + fmtNum(grandTotal) + 'đ</td>';
    h += '</tr></tfoot>';

    h += '</table></div></div>';
    return h;
  }

  // ---------- CHẾ ĐỘ 2: LỊCH THEO TỪNG NGÀY (1..30/31) KIỂU HOTEL FRONT-DESK ----------
  function renderDayGrid(rows, year, month, basis) {
    var dim = daysInMonthOf(year, month);
    var todayStr = todayISO();
    var weekdays = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
    var monthTotal = 0;

    var h = '<div class="card overflow-hidden">';
    h += '<div class="cal-scroll"><table class="cal-tbl cal-day-tbl">';
    h += '<thead><tr><th class="cal-sticky-left cal-corner">Phòng — Khách (' + fmtMMYYYY(month, year) + ')</th>';
    for (var d = 1; d <= dim; d++) {
      var iso = year + '-' + String(month).padStart(2, '0') + '-' + String(d).padStart(2, '0');
      var wd = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
      var isWknd = (wd === 0 || wd === 6);
      var isToday = (iso === todayStr);
      h += '<th class="cal-d-th' + (isWknd ? ' is-wknd' : '') + (isToday ? ' is-today' : '') + '"><div>' + d + '</div><div class="cal-d-wd">' + weekdays[wd] + '</div></th>';
    }
    h += '<th class="cal-total-th">Tiền ' + fmtMMYYYY(month, year) + '</th></tr></thead><tbody>';

    rows.forEach(function (row) {
      var r = row.room;
      var hits = [];
      var rAmt = 0;
      row.bookings.forEach(function (b) {
        var pr = calcProratedRentForMonth(b.startDate, b.endDate, b.monthlyPrice || r.price, year, month, basis);
        if (pr.active) { hits.push({ booking: b, pr: pr }); rAmt += pr.amount; monthTotal += pr.amount; }
      });

      var guestText = row.guestLabel ? escH(row.guestLabel) : '<span class="text-gray-400 italic">Trống</span>';
      h += '<tr>';
      h += '<td class="cal-sticky-left cal-room-cell"><div class="cal-room-row-hd">' +
        '<button class="cal-room-code ' + roomClass(r.status) + '" onclick="openRoomModal(\'' + r.id + '\')">' + escH(r.name) + '</button>' +
        '<div class="cal-room-meta"><div class="cal-guest-name">' + guestText + '</div><div class="cal-room-price">' + fmtNum(r.price) + 'đ/th</div></div>' +
        '</div></td>';

      // Render từng ngày, gộp colspan cho thanh booking mượt mà
      var day = 1;
      while (day <= dim) {
        var matched = null;
        for (var hi = 0; hi < hits.length; hi++) {
          if (day >= hits[hi].pr.startDom && day <= hits[hi].pr.endDom) { matched = hits[hi]; break; }
        }
        if (matched) {
          var span = matched.pr.endDom - day + 1;
          var b = matched.booking, pr = matched.pr;
          var stMeta = BOOKING_STATUS[b.status] || BOOKING_STATUS.staying;
          var cls = (!pr.isFullMonth && b.status === 'staying') ? 'bk-partial' : stMeta.cls;
          var tip = escH(r.name + ' — ' + guestDisplayName(b) + '\n' + pr.effRangeText + ' (' + pr.days + ' ngày)\n' + pr.formula);
          h += '<td colspan="' + span + '" class="cal-d-span">';
          h += '<div class="cal-d-bar ' + cls + '" onclick="openBookingModal(\'' + b.id + '\')" title="' + tip + '">' +
            '<span>' + escH(guestDisplayName(b)) + ' · ' + pr.days + 'n · ' + fmtNum(pr.amount) + 'đ</span></div>';
          h += '</td>';
          day = matched.pr.endDom + 1;
        } else {
          var clickIso = year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
          var wd2 = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
          h += '<td class="cal-d-empty' + (wd2 === 0 || wd2 === 6 ? ' is-wknd' : '') + (clickIso === todayStr ? ' is-today' : '') + '" onclick="openBookingModal(null,\'' + r.id + '\',\'' + clickIso + '\',\'\')" title="Đặt phòng ' + escH(r.name) + ' từ ' + fmtDate(clickIso) + '"></td>';
          day++;
        }
      }

      h += '<td class="cal-row-total">' + (rAmt > 0 ? fmtNum(rAmt) + 'đ' : '<span class="text-gray-300">-</span>') + '</td>';
      h += '</tr>';
    });

    h += '</tbody><tfoot><tr><td class="cal-sticky-left cal-foot-lbl">Tổng tiền phòng ' + fmtMMYYYY(month, year) + '</td>' +
      '<td colspan="' + dim + '" class="cal-foot-val text-right">Tổng dự thu tiền phòng trong tháng:</td>' +
      '<td class="cal-foot-grand">' + fmtNum(monthTotal) + 'đ</td></tr></tfoot>';
    h += '</table></div></div>';
    return h;
  }

  // ---------- MODAL THÊM / SỬA LỊCH THUÊ (CÓ BẢNG TÍNH TIỀN LIVE) ----------
  function openBookingModal(bookingId, presetRoomId, presetStart, presetEnd) {
    calState.editingBookingId = bookingId || null;
    var b = bookingId ? bookings.find(function (x) { return x.id === bookingId; }) : null;
    var roomId = b ? b.roomId : (presetRoomId || (rooms[0] ? rooms[0].id : ''));
    var rm = rooms.find(function (x) { return x.id === roomId; }) || rooms[0];

    var startVal = b ? b.startDate : (presetStart || (calState.startYear + '-' + String(calState.startMonth).padStart(2, '0') + '-01'));
    var endVal = b ? (b.endDate || '') : (presetEnd !== undefined ? presetEnd : '');
    var priceVal = b ? (b.monthlyPrice || (rm ? rm.price : '0')) : (rm ? rm.price : '0');
    var depVal = b ? (b.deposit || '0') : (rm ? (rm.deposit || '0') : '0');
    var custIdVal = b ? (b.customerId || '') : (rm && rm.customerId && !b ? '' : '');
    var guestNameVal = b ? (b.guestName || (b.customerId && getCustomer(b.customerId) ? getCustomer(b.customerId).name : '')) : '';
    var statusVal = b ? (b.status || 'staying') : 'staying';
    var noteVal = b ? (b.note || '') : '';
    var syncRoomDefault = b ? (b.id === 'room_' + b.roomId || b.status === 'staying') : true;

    document.getElementById('modal-booking-title').textContent = b ? ('Chi tiết lịch thuê — Phòng ' + (rm ? rm.name : b.roomId)) : 'Thêm lịch thuê / Đặt phòng mới';

    var roomOpts = rooms.map(function (r) {
      return '<option value="' + r.id + '"' + (r.id === roomId ? ' selected' : '') + '>' + escH(r.name) + ' (Tầng ' + r.floor + ' · ' + fmtNum(r.price) + 'đ/th)</option>';
    }).join('');
    var custOpts = '<option value="">-- Nhập tên khách tự do bên cạnh --</option>' +
      customers.map(function (c) {
        return '<option value="' + c.id + '"' + (c.id === custIdVal ? ' selected' : '') + '>' + escH(c.name) + (c.phone ? (' - ' + escH(c.phone)) : '') + '</option>';
      }).join('');
    var statusOpts = Object.keys(BOOKING_STATUS).map(function (k) {
      return '<option value="' + k + '"' + (k === statusVal ? ' selected' : '') + '>' + BOOKING_STATUS[k].label + '</option>';
    }).join('');

    var body = '<div class="space-y-3">';
    body += '<div class="grid g2 gap-3">';
    body += '<div><label class="fl">Phòng <span style="color:red">*</span></label><select class="form-control" id="bk-room" onchange="bkOnRoomChange()">' + roomOpts + '</select></div>';
    body += '<div><label class="fl">Trạng thái lượt thuê</label><select class="form-control" id="bk-status">' + statusOpts + '</select></div>';
    body += '</div>';

    body += '<div class="grid g2 gap-3">';
    body += '<div><label class="fl">Chọn khách trong danh sách</label><select class="form-control" id="bk-cust" onchange="bkOnCustChange()">' + custOpts + '</select></div>';
    body += '<div><label class="fl">Tên khách hiển thị trên lịch <span style="color:red">*</span></label><input class="form-control" id="bk-guest" placeholder="VD: Anh A, Chị D…" value="' + escH(guestNameVal) + '"></div>';
    body += '</div>';

    body += '<div class="grid g2 gap-3">';
    body += '<div><label class="fl">Từ ngày (Check-in) <span style="color:red">*</span></label><input type="date" class="form-control" id="bk-start" value="' + escH(startVal) + '" oninput="bkRenderLiveCalc()"></div>';
    body += '<div><label class="fl">Đến ngày (Check-out — bỏ trống nếu ở lâu dài)</label><input type="date" class="form-control" id="bk-end" value="' + escH(endVal) + '" oninput="bkRenderLiveCalc()"></div>';
    body += '</div>';

    // Nút chọn nhanh số ngày / số tháng
    body += '<div class="flex flex-wrap gap-1.5 items-center text-xs">';
    body += '<span class="text-gray-500 font-semibold">Chọn nhanh:</span>';
    body += '<button type="button" class="extend-btn" onclick="bkQuickRange(\'days\', 10)">10 ngày</button>';
    body += '<button type="button" class="extend-btn" onclick="bkQuickRange(\'days\', 15)">15 ngày</button>';
    body += '<button type="button" class="extend-btn" onclick="bkQuickRange(\'fullmonth\', 1)">Tròn tháng</button>';
    body += '<button type="button" class="extend-btn" onclick="bkQuickRange(\'months\', 3)">+3 tháng</button>';
    body += '<button type="button" class="extend-btn" onclick="bkQuickRange(\'months\', 6)">+6 tháng</button>';
    body += '<button type="button" class="extend-btn" onclick="bkQuickRange(\'months\', 12)">+12 tháng</button>';
    body += '</div>';

    body += '<div class="grid g2 gap-3">';
    body += '<div><label class="fl">Giá thuê tháng (VND)</label><input class="form-control" id="bk-price" value="' + numFmt(priceVal) + '" oninput="fmtInput(this);bkRenderLiveCalc()"></div>';
    body += '<div><label class="fl">Tiền cọc (VND)</label><input class="form-control" id="bk-deposit" value="' + numFmt(depVal) + '" oninput="fmtInput(this)"></div>';
    body += '</div>';

    body += '<div><label class="fl">Ghi chú</label><input class="form-control" id="bk-note" placeholder="VD: Trả phòng sáng ngày 10, đã cọc 1 triệu…" value="' + escH(noteVal) + '"></div>';

    body += '<label class="flex items-center gap-2 text-sm cursor-pointer pt-1"><input type="checkbox" id="bk-sync-room"' + (syncRoomDefault ? ' checked' : '') + '> Cập nhật đồng bộ sang thẻ Phòng &amp; Khách hàng hiện tại</label>';

    body += '<div id="bk-overlap-warn"></div>';
    body += '<div id="bk-live-calc"></div>';
    body += '</div>';

    document.getElementById('modal-booking-body').innerHTML = body;
    var ft = '';
    if (b) ft += '<button class="btn btn-danger btn-sm" style="margin-right:auto" onclick="deleteBooking(\'' + b.id + '\')">' + ico('trash') + ' Xóa lịch</button>';
    ft += '<button class="btn btn-ghost" onclick="closeModal(\'overlay-booking\')">Hủy</button>';
    ft += '<button class="btn btn-primary" onclick="saveBooking()">' + ico('save') + ' Lưu lịch thuê</button>';
    document.getElementById('modal-booking-ft').innerHTML = ft;

    openModal('overlay-booking');
    bkRenderLiveCalc();
  }

  function bkOnRoomChange() {
    var rid = document.getElementById('bk-room').value;
    var r = rooms.find(function (x) { return x.id === rid; });
    if (r && !calState.editingBookingId) {
      document.getElementById('bk-price').value = numFmt(r.price);
    }
    bkRenderLiveCalc();
  }

  function bkOnCustChange() {
    var cid = document.getElementById('bk-cust').value;
    if (cid) {
      var c = getCustomer(cid);
      if (c) document.getElementById('bk-guest').value = c.name;
    }
  }

  function bkQuickRange(mode, n) {
    var sInp = document.getElementById('bk-start');
    var eInp = document.getElementById('bk-end');
    var sVal = sInp.value || todayISO();
    if (!sInp.value) sInp.value = sVal;
    var dNum = parseISODay(sVal);
    if (dNum === null) return;
    if (mode === 'days') {
      // VD: 01/11 + 10 ngày (bao gồm ngày đầu & cuối) = 10/11
      eInp.value = dayToISO(dNum + n - 1);
    } else if (mode === 'fullmonth') {
      var p = sVal.split('-').map(Number);
      var dim = daysInMonthOf(p[0], p[1]);
      sInp.value = p[0] + '-' + String(p[1]).padStart(2, '0') + '-01';
      eInp.value = p[0] + '-' + String(p[1]).padStart(2, '0') + '-' + String(dim).padStart(2, '0');
    } else if (mode === 'months') {
      var base = eInp.value || sVal;
      eInp.value = addMonthsISO(base, n);
    }
    bkRenderLiveCalc();
  }

  function bkRenderLiveCalc() {
    var box = document.getElementById('bk-live-calc');
    var warnBox = document.getElementById('bk-overlap-warn');
    if (!box) return;
    var rid = document.getElementById('bk-room').value;
    var start = document.getElementById('bk-start').value;
    var end = document.getElementById('bk-end').value;
    var price = Number(numRaw(document.getElementById('bk-price').value)) || 0;

    // Kiểm tra trùng lịch
    if (warnBox) {
      var ov = start ? findBookingOverlap(rid, start, end, calState.editingBookingId) : null;
      if (ov) {
        warnBox.innerHTML = '<div class="note-box note-yellow">&#9888; Cảnh báo trùng lịch với <b>' + escH(guestDisplayName(ov)) + '</b> (' + fmtDate(ov.startDate) + ' → ' + (ov.endDate ? fmtDate(ov.endDate) : 'không hạn') + '). Bạn vẫn có thể lưu nếu cần.</div>';
      } else {
        warnBox.innerHTML = '';
      }
    }

    if (!start) {
      box.innerHTML = '<div class="text-xs text-gray-400 italic">Chọn ngày bắt đầu để xem bảng tính tiền tự động theo ngày/tháng.</div>';
      return;
    }

    var previewEnd = end || (function () {
      var p = start.split('-').map(Number);
      return p[0] + '-' + String(p[1]).padStart(2, '0') + '-' + String(daysInMonthOf(p[0], p[1])).padStart(2, '0');
    })();

    var bd = calcBookingBreakdown(start, previewEnd, price, getProrateBasis(), 24);
    if (!bd.months.length) {
      box.innerHTML = '<div class="note-box note-yellow">&#9888; Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu.</div>';
      return;
    }

    var h = '<div class="bk-calc-box">';
    h += '<div class="flex items-center justify-between mb-2"><strong class="text-sm text-indigo-800">&#128176; Tự động tính tiền phòng theo ngày</strong>' +
      '<span class="text-xs text-gray-500">' + (end ? (bd.totalDays + ' ngày · ' + bd.months.length + ' tháng') : 'Xem trước tháng đầu (chưa đặt ngày trả)') + '</span></div>';
    h += '<div class="overflow-x-auto"><table class="tbl bk-calc-tbl"><thead><tr><th>Tháng</th><th>Khoảng ở</th><th class="text-center">Số ngày</th><th>Cách tính</th><th class="text-right">Thành tiền</th></tr></thead><tbody>';
    bd.months.forEach(function (m) {
      h += '<tr>' +
        '<td class="font-bold">' + m.label + '</td>' +
        '<td>' + m.effRangeText + '</td>' +
        '<td class="text-center"><span class="badge ' + (m.isFullMonth ? 'badge-green' : 'badge-blue') + '">' + (m.isFullMonth ? ('Tròn (' + m.days + 'n)') : (m.days + ' ngày')) + '</span></td>' +
        '<td class="text-xs text-gray-600">' + escH(m.formula) + '</td>' +
        '<td class="text-right font-bold text-indigo-700">' + fmt(m.amount) + '</td></tr>';
    });
    h += '</tbody><tfoot><tr style="background:#eef2ff"><td colspan="4" class="text-right font-bold text-indigo-900">Tổng tiền phòng:</td><td class="text-right font-black text-indigo-700">' + fmt(bd.totalAmount) + '</td></tr></tfoot>';
    h += '</table></div></div>';
    box.innerHTML = h;
  }

  function saveBooking() {
    var rid = document.getElementById('bk-room').value;
    var cid = document.getElementById('bk-cust').value;
    var guest = (document.getElementById('bk-guest').value || '').trim();
    var start = document.getElementById('bk-start').value;
    var end = document.getElementById('bk-end').value;
    var price = numRaw(document.getElementById('bk-price').value) || '0';
    var deposit = numRaw(document.getElementById('bk-deposit').value) || '0';
    var status = document.getElementById('bk-status').value || 'staying';
    var note = (document.getElementById('bk-note').value || '').trim();
    var syncRoom = document.getElementById('bk-sync-room').checked;

    if (!rid) { showToast('Vui lòng chọn phòng!', 'error'); return; }
    if (!start) { showToast('Vui lòng chọn ngày bắt đầu!', 'error'); return; }
    if (end && parseISODay(end) < parseISODay(start)) { showToast('Ngày kết thúc không được nhỏ hơn ngày bắt đầu!', 'error'); return; }
    if (!guest && cid) { var cc = getCustomer(cid); if (cc) guest = cc.name; }
    if (!guest) { showToast('Vui lòng nhập tên khách hoặc chọn từ danh sách!', 'error'); return; }

    // Nếu gõ tên khách mới chưa có trong customers & chọn đồng bộ phòng -> tự tạo hồ sơ khách nhẹ nhàng
    if (!cid && syncRoom) {
      var found = customers.find(function (c) { return c.name.trim().toLowerCase() === guest.toLowerCase(); });
      if (found) cid = found.id;
      else {
        cid = 'c' + Date.now();
        customers.push({ id: cid, name: guest, phone: '', cccd: '', dob: '', gender: 'Nam', issueDate: '', issuePlace: '', school: '', address: '', note: '' });
      }
    }

    var id = calState.editingBookingId || ('bk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
    var obj = {
      id: id, roomId: rid, customerId: cid, guestName: guest,
      startDate: start, endDate: end, monthlyPrice: price, deposit: deposit,
      status: status, note: note
    };

    var idx = bookings.findIndex(function (x) { return x.id === id; });
    if (idx >= 0) bookings[idx] = obj;
    else bookings.push(obj);

    if (syncRoom) {
      var rm = rooms.find(function (r) { return r.id === rid; });
      if (rm) {
        if (status === 'completed') {
          if (rm.customerId === cid) { rm.status = 'Trống'; rm.customerId = ''; rm.startDate = ''; rm.endDate = ''; }
        } else {
          rm.status = bookingStatusToRoomStatus(status);
          rm.customerId = cid;
          rm.price = price || rm.price;
          rm.deposit = deposit;
          rm.startDate = start;
          rm.endDate = end;
        }
      }
    }

    closeModal('overlay-booking');
    render();
    showToast('Đã lưu lịch thuê & đồng bộ!', 'success');
  }

  function deleteBooking(id) {
    if (!confirm('Xóa lượt thuê này khỏi lịch?')) return;
    bookings = bookings.filter(function (b) { return b.id !== id; });
    closeModal('overlay-booking');
    render();
    showToast('Đã xóa lượt thuê khỏi lịch', 'info');
  }

  // ---------- Điều khiển UI Lịch ----------
  function calSet(k, v) {
    calState[k] = v;
    render();
  }
  function calSetSearch(v) {
    calState.search = v;
    render();
    setTimeout(function () {
      var el = document.getElementById('cal-search-inp');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    }, 0);
  }
  function calShift(delta) {
    ensureCalendarAnchor();
    var step = (calState.viewMode === 'months') ? delta : delta;
    var ym = addMonthYM(calState.startYear, calState.startMonth, step);
    calState.startYear = ym.year;
    calState.startMonth = ym.month;
    render();
  }
  function calGoToday() {
    var now = new Date();
    calState.startYear = now.getFullYear();
    calState.startMonth = now.getMonth() + 1;
    render();
  }
  function calSetBasis(v) {
    settings.prorateBasis = (v === 'actual') ? 'actual' : '30';
    saveState();
    render();
  }

  // Xuất API toàn cục
  window.TroCal = {
    state: calState,
    calcProratedRentForMonth: calcProratedRentForMonth,
    calcBookingBreakdown: calcBookingBreakdown,
    calcRoomMonthRent: calcRoomMonthRent,
    syncRoomToBooking: syncRoomToBooking,
    ensureRoomBookingsSynced: ensureRoomBookingsSynced,
    getBookingsForRoom: getBookingsForRoom,
    guestDisplayName: guestDisplayName,
    renderCalendar: renderCalendar,
    daysInMonthOf: daysInMonthOf
  };

  window.renderCalendar = renderCalendar;
  window.openBookingModal = openBookingModal;
  window.saveBooking = saveBooking;
  window.deleteBooking = deleteBooking;
  window.bkOnRoomChange = bkOnRoomChange;
  window.bkOnCustChange = bkOnCustChange;
  window.bkQuickRange = bkQuickRange;
  window.bkRenderLiveCalc = bkRenderLiveCalc;
  window.calSet = calSet;
  window.calSetSearch = calSetSearch;
  window.calShift = calShift;
  window.calGoToday = calGoToday;
  window.calSetBasis = calSetBasis;
})();
