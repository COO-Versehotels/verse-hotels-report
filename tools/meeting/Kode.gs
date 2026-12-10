// Verse Apps - menu Google Meet. Membaca kalender tiap akun (read-only).
// Tiap akun membagikan kalendernya ke coo.versehotels@gmail.com ("Lihat semua detail acara").
// Layanan: Google Calendar API (Calendar v3). Deploy: Web app, Execute as Me, Anyone.
var KUNCI = 'verse-meeting-2026';
var POLA = /meeting|weekend call|rapat|interview|wawancara/i;
// nama jabatan di app -> Gmail kalender ('' = belum diketahui)
var KALENDER = {
  'COO': 'coo.versehotels@gmail.com',
  'HM Verse Lite': 'hm.lite.versehotels@gmail.com',
  'HM Verse Luxe': 'hm.luxe.versehotels@gmail.com',
  'HM Verse Cirebon': 'hm.crb.versehotels@gmail.com',
  'HM Oak Tree': 'hm.oaktree.versehotels@gmail.com',
  'Chief Engineering Corporate': 'ce.versehotels@gmail.com',
  'Ops HR Manager': 'hrm.versehotels@gmail.com',
  'EHK Corporate': 'ehk.versehotels@gmail.com',
  'CRA Corporate': '',
  'HR Officer': 'hrm.versehotels@gmail.com' // sementara sama dengan HRM
};

function doGet(e) {
  var out;
  try {
    var p = (e && e.parameter) || {};
    if (p.key !== KUNCI) throw new Error('akses ditolak');
    var peran = p.peran === 'CEO' ? 'COO' : p.peran;
    if (!KALENDER.hasOwnProperty(peran)) throw new Error('jabatan tidak dikenal');
    var saya = ambil_(peran);
    out = { success: true, tersambung: saya !== null, meetings: saya || [] };
    if (peran === 'COO') out.tim = interviewTim_();
  } catch (err) {
    out = { success: false, error: String(err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// null = kalender belum dibagikan / belum diketahui
function baca_(id) {
  if (!id) return null;
  var cache = CacheService.getScriptCache(), simpan = cache.get('k:' + id);
  if (simpan) return JSON.parse(simpan);
  var now = Date.now(), res;
  try {
    res = Calendar.Events.list(id, {
      timeMin: new Date(now - 3 * 3600000).toISOString(),
      timeMax: new Date(now + 21 * 86400000).toISOString(),
      singleEvents: true, orderBy: 'startTime', maxResults: 250
    });
  } catch (err) { return null; }
  var list = (res.items || []).filter(function (ev) {
    return ev.status !== 'cancelled' && ev.hangoutLink && ev.start.dateTime && POLA.test(ev.summary || '');
  }).map(function (ev) {
    return { judul: ev.summary, mulai: ev.start.dateTime, selesai: ev.end.dateTime, link: ev.hangoutLink,
      tamu: (ev.attendees || []).map(function (a) { return [a.email, a.responseStatus === 'declined' ? 0 : 1]; }) };
  });
  cache.put('k:' + id, JSON.stringify(list), 300);
  return list;
}

// Jadwal seseorang = isi kalendernya + undangan untuk emailnya di kalender tim lain
function ambil_(peran) {
  var email = KALENDER[peran];
  if (!email) return null;
  var hasil = {}, terbaca = false;
  Object.keys(KALENDER).forEach(function (p) {
    var id = KALENDER[p], list = baca_(id);
    if (list === null) return;
    if (id === email) terbaca = true;
    list.forEach(function (m) {
      var saya = m.tamu.filter(function (t) { return t[0] === email; })[0];
      if (saya ? !saya[1] : id !== email) return;
      hasil[m.link + '|' + m.mulai] = { judul: m.judul, mulai: m.mulai, selesai: m.selesai, link: m.link };
    });
  });
  var out = Object.keys(hasil).map(function (k) { return hasil[k]; });
  return (terbaca || out.length) ? out : null;
}

// Semua interview dari kalender tim, digabung, dengan daftar pewawancara
function interviewTim_() {
  var gabung = {};
  Object.keys(KALENDER).forEach(function (peran) {
    if (peran === 'COO' || peran === 'HR Officer') return; // HR Officer = kalender HRM, jangan tercatat dua kali
    (ambil_(peran) || []).forEach(function (m) {
      if (!/interview|wawancara/i.test(m.judul)) return;
      var k = m.link + '|' + m.mulai;
      if (!gabung[k]) gabung[k] = { judul: m.judul, mulai: m.mulai, selesai: m.selesai, link: m.link, oleh: [] };
      gabung[k].oleh.push(peran);
    });
  });
  return Object.keys(gabung).map(function (k) { return gabung[k]; });
}

function tes() {
  Object.keys(KALENDER).forEach(function (p) { var l = ambil_(p); Logger.log(p + ': ' + (l === null ? 'BELUM TERSAMBUNG' : l.length + ' jadwal')); });
}
