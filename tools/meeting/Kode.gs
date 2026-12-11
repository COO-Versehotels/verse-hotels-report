// Verse Apps - menu Google Meet. Membaca kalender tiap akun (read-only).
// Tiap akun membagikan kalendernya ke coo.versehotels@gmail.com ("Lihat semua detail acara").
// Layanan: Google Calendar API (Calendar v3). Deploy: Web app, Execute as Me, Anyone.
// Akses: hanya untuk sesi login Verse Apps yang sah (dicek ke database lewat app_sesi_peran).
var SUPA_URL = 'https://hgbqecsmhrzlavsjwlwq.supabase.co';
var SUPA_KEY = 'sb_publishable_KeAmOu9ex8r1PDRI1MRMsQ_40uiEkbM'; // kunci publik, sama dengan di app
// App Verse Recruitment (project Supabase terpisah): hanya boleh membuat jadwal interview, tidak bisa membaca apa pun
var REC_URL = 'https://bfqxsbyqaewdjstkrmsb.supabase.co';
var REC_KEY = 'sb_publishable_d2HGQ_kntjoQC9G4XtIFWA_XT0_IDw1'; // kunci publik, sama dengan di app Recruitment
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
  'HR Officer': 'hr.versehotels@gmail.com'
};

function jawab_(out) {
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// Jabatan pemilik sesi login; '' = sesi tidak sah
function peranSesi_(sesi) {
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(sesi || '')) return '';
  var cache = CacheService.getScriptCache();
  var k = 's:' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sesi));
  var simpan = cache.get(k);
  if (simpan) return simpan;
  var r = UrlFetchApp.fetch(SUPA_URL + '/rest/v1/rpc/app_sesi_peran', {
    method: 'post', contentType: 'application/json', payload: '{}', muteHttpExceptions: true,
    headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY, 'x-sesi': sesi }
  });
  if (r.getResponseCode() !== 200) throw new Error('database tidak terjangkau');
  var peran = JSON.parse(r.getContentText()) || '';
  if (peran) cache.put(k, peran, 300);
  return peran;
}

// Pemilik sesi login Recruitment {role_id, nama}; null = sesi tidak sah
function penggunaRec_(sesi) {
  if (!/^[A-Za-z0-9_-]{16,200}$/.test(sesi || '')) return null;
  var cache = CacheService.getScriptCache();
  var k = 'r:' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sesi));
  var simpan = cache.get(k);
  if (simpan) return JSON.parse(simpan);
  var r = UrlFetchApp.fetch(REC_URL + '/rest/v1/rpc/rec_sesi_peran', {
    method: 'post', contentType: 'application/json', payload: '{}', muteHttpExceptions: true,
    headers: { apikey: REC_KEY, Authorization: 'Bearer ' + REC_KEY, 'x-sesi': sesi }
  });
  if (r.getResponseCode() !== 200) throw new Error('database tidak terjangkau');
  var u = JSON.parse(r.getContentText());
  if (u) cache.put(k, JSON.stringify(u), 300);
  return u;
}

// Interview dari Recruitment: HR Officer -> kalender HR; HRM dan COO -> kalender HRM
function recruitment_(p) {
  var u = penggunaRec_(p.sesi);
  if (!u) return { success: false, error: 'sesi' };
  if (u.role_id !== 'hr' && u.role_id !== 'coo') return { success: false, error: 'hanya akun HR dan COO yang bisa membuat interview' };
  if (p.aksi !== 'buat' || p.jenis !== 'interview') return { success: false, error: 'permintaan tidak valid' };
  var pembuat = u.nama === 'HR Officer' ? 'HR Officer' : 'Ops HR Manager';
  return buat_(p, pembuat, u.role_id === 'coo' ? 'COO' : pembuat);
}

function doGet() {
  return jawab_({ success: false, error: 'perlu login lewat Verse Apps' });
}

function doPost(e) {
  try {
    var p = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (p.sumber === 'rec') return jawab_(recruitment_(p));
    var asli = peranSesi_(p.sesi);
    var peran = p.peran === 'CEO' ? 'COO' : p.peran;
    var pimpinan = asli === 'COO' || asli === 'CEO';
    if (!asli || (!pimpinan && peran !== asli)) return jawab_({ success: false, error: 'sesi' });
    if (p.aksi === 'buat') {
      if (asli !== 'COO' && asli !== 'Ops HR Manager' && asli !== 'HR Officer') return jawab_({ success: false, error: 'hanya akun COO, HRM, dan HR Officer yang bisa membuat meeting' });
      return jawab_(buat_(p, asli));
    }
    if (!KALENDER.hasOwnProperty(peran)) throw new Error('jabatan tidak dikenal');
    var saya = ambil_(peran);
    var out = { success: true, tersambung: saya !== null, meetings: saya || [] };
    if (peran === 'COO' || peran === 'Ops HR Manager' || peran === 'HR Officer') out.tim = interviewTim_();
    return jawab_(out);
  } catch (err) {
    return jawab_({ success: false, error: String(err.message || err) });
  }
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
    var dariApp = ev.extendedProperties && ev.extendedProperties.shared && ev.extendedProperties.shared.vaApp;
    return ev.status !== 'cancelled' && ev.hangoutLink && ev.start.dateTime && (dariApp || POLA.test(ev.summary || ''));
  }).map(function (ev) {
    var info = null;
    try { info = JSON.parse(ev.extendedProperties.shared.va); } catch (e) {}
    return { judul: ev.summary, mulai: ev.start.dateTime, selesai: ev.end.dateTime, link: ev.hangoutLink, info: info,
      org: ((ev.creator && ev.creator.email) || (ev.organizer && ev.organizer.email) || '').toLowerCase(),
      tamu: (ev.attendees || []).map(function (a) { return [a.email, a.responseStatus === 'declined' ? 0 : 1]; }) };
  });
  cache.put('k:' + id, JSON.stringify(list), 60);
  return list;
}

// Jadwal seseorang = isi kalendernya + undangan untuk emailnya di kalender tim lain
// Meeting dari Verse Apps: dibuat di kalender pembuatnya (COO / HRM), tamu hanya akun jabatan yang terdaftar di KALENDER
function buat_(p, pembuat, dicatat) {
  var kalender = KALENDER[pembuat];
  var judul = String(p.judul || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!judul && p.jenis !== 'interview') throw new Error('judul wajib diisi');
  var info = null, dipilih = p.tamu || [];
  if (p.jenis === 'interview') {
    var d = p.data || {};
    var bersih = function (v, n) { return String(v || '').replace(/\s+/g, ' ').trim().slice(0, n); };
    info = { kandidat: bersih(d.kandidat, 60), posisi: bersih(d.posisi, 50), penempatan: bersih(d.penempatan, 30),
      pewawancara: (d.pewawancara || []).filter(function (r, i, a) { return KALENDER.hasOwnProperty(r) && a.indexOf(r) === i; }),
      lain: bersih(d.lain, 80), catatan: bersih(d.catatan, 150), dibuat: dicatat || pembuat };
    if (!info.kandidat || !info.posisi || !info.penempatan) throw new Error('nama kandidat, posisi, dan penempatan wajib diisi');
    if (!info.pewawancara.length && !info.lain) throw new Error('pewawancara wajib dipilih');
    judul = ('Interview - ' + info.kandidat + ' (' + info.posisi + ', ' + info.penempatan + ')').slice(0, 150);
    dipilih = info.pewawancara; // yang diundang = para pewawancara
  }
  var tamu = [];
  dipilih.forEach(function (r) {
    if (!KALENDER.hasOwnProperty(r) || !KALENDER[r] || KALENDER[r] === kalender) return;
    if (tamu.indexOf(KALENDER[r]) < 0) tamu.push(KALENDER[r]);
  });
  if (!tamu.length && !info) throw new Error('pilih minimal satu tim'); // interview: pewawancara bisa pembuatnya sendiri
  if (!/^[A-Za-z0-9-]{8,64}$/.test(p.reqId || '')) throw new Error('permintaan tidak valid');
  var now = Date.now();
  var mulai = p.mulai ? Date.parse(p.mulai) : Math.floor(now / 60000) * 60000;
  if (!(mulai > now - 10 * 60000 && mulai < now + 30 * 86400000)) throw new Error('waktu harus antara sekarang dan 30 hari ke depan');
  var kunci = LockService.getScriptLock();
  kunci.waitLock(20000);
  try {
    var cache = CacheService.getScriptCache(), sudah = cache.get('b:' + pembuat + p.reqId);
    if (sudah) return JSON.parse(sudah); // dikirim ulang -> jangan dibuat dua kali
    var iso = function (t) { return new Date(t).toISOString(); };
    var isi = {
      summary: judul,
      start: { dateTime: iso(mulai), timeZone: 'Asia/Jakarta' },
      end: { dateTime: iso(mulai + 3600000), timeZone: 'Asia/Jakarta' },
      attendees: tamu.map(function (e) { return { email: e }; }),
      extendedProperties: { shared: { vaApp: '1' } }, // tanda dibuat dari app: tampil walau judulnya bebas
      conferenceData: { createRequest: { requestId: p.reqId, conferenceSolutionKey: { type: 'hangoutsMeet' } } }
    };
    if (info) {
      // Disimpan di jadwal itu sendiri (ikut terbaca di kalender para tamu)
      isi.extendedProperties.shared.va = JSON.stringify(info);
      isi.description = 'Kandidat: ' + info.kandidat + '\nPosisi: ' + info.posisi + '\nPenempatan: ' + info.penempatan
        + '\nPewawancara: ' + info.pewawancara.concat(info.lain ? [info.lain] : []).join(', ') + (info.catatan ? '\nCatatan: ' + info.catatan : '');
    }
    var ev = Calendar.Events.insert(isi, kalender, { conferenceDataVersion: 1, sendUpdates: 'all' });
    for (var i = 0; i < 4 && !ev.hangoutLink; i++) { Utilities.sleep(1000); ev = Calendar.Events.get(kalender, ev.id); }
    var out = { success: true, meeting: { judul: judul, mulai: iso(mulai), selesai: iso(mulai + 3600000), link: ev.hangoutLink || '', info: info } };
    cache.put('b:' + pembuat + p.reqId, JSON.stringify(out), 600);
    Object.keys(KALENDER).forEach(function (r) { if (KALENDER[r]) cache.remove('k:' + KALENDER[r]); });
    return out;
  } finally {
    kunci.releaseLock();
  }
}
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
      hasil[m.link + '|' + Date.parse(m.mulai)] = { judul: m.judul, mulai: m.mulai, selesai: m.selesai, link: m.link, info: m.info, org: m.org };
    });
  });
  var out = Object.keys(hasil).map(function (k) { return hasil[k]; });
  return (terbaca || out.length) ? out : null;
}

// 11 Des 2026: pembuat jadwal (email kalender) -> nama jabatan, untuk interview yang dibuat langsung di Google Calendar
function peranDariEmail_(email) {
  email = String(email || '').toLowerCase();
  if (!email) return '';
  var p = Object.keys(KALENDER).filter(function (k) { return KALENDER[k] && KALENDER[k].toLowerCase() === email; })[0];
  return p || '';
}

// Semua interview dari kalender tim, digabung, dengan daftar pewawancara
function interviewTim_() {
  var gabung = {};
  Object.keys(KALENDER).forEach(function (peran) {
    (ambil_(peran) || []).forEach(function (m) {
      if (!/interview|wawancara/i.test(m.judul)) return;
      var k = m.link + '|' + Date.parse(m.mulai);
      if (!gabung[k]) gabung[k] = { judul: m.judul, mulai: m.mulai, selesai: m.selesai, link: m.link, info: m.info, oleh: [], pembuat: peranDariEmail_(m.org) };
      gabung[k].oleh.push(peran);
    });
  });
  return Object.keys(gabung).map(function (k) { return gabung[k]; });
}

function tes() {
  Object.keys(KALENDER).forEach(function (p) { var l = ambil_(p); Logger.log(p + ': ' + (l === null ? 'BELUM TERSAMBUNG' : l.length + ' jadwal')); });
}
