/**
 * VERSE FOTO TASKLIST — penerima foto Tasklist ke Google Drive (9 Des 2026)
 * Akun: coo.versehotels@gmail.com
 *
 * Kenapa: setiap upload ke Cloudinary dihitung 1 kredit transformasi (paket gratis 25/30 hari).
 * Foto Tasklist (±250/hari) sekarang disimpan di Drive; Room Check, Defect, video, PDF, CV tetap di Cloudinary.
 *
 * Alur:
 *  - App Tasklist POST {k, tgl, nama, b64}  → simpan ke "Verse Foto Tasklist/<tgl>/", link publik (lihat saja) → {ok, id}
 *  - Foto ditampilkan lewat https://verse-hotels-report.vercel.app/f/<tgl>/<id>.jpg (Vercel meneruskan ke Drive)
 *  - Supabase (cleanup_foto_tasklist_14hari, tiap malam) POST {k, aksi:'hapus', tgl} → folder tanggal itu dibuang ke Sampah.
 *    Pengaman: tanggal yang umurnya < 14 hari DITOLAK.
 */
var KUNCI = 'vft0560c4afb71464d8c355cf84';
var NAMA_INDUK = 'Verse Foto Tasklist';
var MAKS_BYTE = 5 * 1024 * 1024;
var MIN_UMUR_HAPUS = 14;   // hari

function doGet() { return keluar_({ ok: true, layanan: 'verse-foto-tasklist' }); }

function doPost(e) {
  try {
    var d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (d.k !== KUNCI) return keluar_({ ok: false, err: 'akses ditolak' });
    if (d.aksi === 'hapus') return keluar_(hapusTanggal_(d.tgl));
    return keluar_(simpan_(d));
  } catch (err) {
    return keluar_({ ok: false, err: String((err && err.message) || err) });
  }
}

function simpan_(d) {
  var tgl = String(d.tgl || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) throw new Error('tanggal tidak valid');
  var nama = String(d.nama || 'foto').replace(/\.[A-Za-z0-9]+$/, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 150) || 'foto';
  var bytes = Utilities.base64Decode(String(d.b64 || ''));
  if (!bytes.length) throw new Error('file kosong');
  if (bytes.length > MAKS_BYTE) throw new Error('file terlalu besar');
  var mime = jenisGambar_(bytes);
  if (!mime) throw new Error('bukan file foto');
  var folder = folderTanggal_(tgl);
  var f = folder.createFile(Utilities.newBlob(bytes, mime, nama + (mime === 'image/png' ? '.png' : (mime === 'image/webp' ? '.webp' : '.jpg'))));
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { ok: true, id: f.getId(), bytes: bytes.length };
}

// Cek isi file (bukan sekadar nama): JPEG / PNG / WEBP saja
function jenisGambar_(b) {
  var u = function (i) { return b[i] & 255; };
  if (b.length > 3 && u(0) === 0xFF && u(1) === 0xD8 && u(2) === 0xFF) return 'image/jpeg';
  if (b.length > 8 && u(0) === 0x89 && u(1) === 0x50 && u(2) === 0x4E && u(3) === 0x47) return 'image/png';
  if (b.length > 12 && u(0) === 0x52 && u(1) === 0x49 && u(2) === 0x46 && u(3) === 0x46 && u(8) === 0x57 && u(9) === 0x45 && u(10) === 0x42 && u(11) === 0x50) return 'image/webp';
  return null;
}

function folderInduk_() {
  var p = PropertiesService.getScriptProperties();
  var id = p.getProperty('ID_INDUK');
  if (id) { try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  var it = DriveApp.getRootFolder().getFoldersByName(NAMA_INDUK);
  var induk = it.hasNext() ? it.next() : DriveApp.getRootFolder().createFolder(NAMA_INDUK);
  p.setProperty('ID_INDUK', induk.getId());
  return induk;
}

// Folder per tanggal. Dikunci supaya 2 upload bersamaan tidak membuat folder kembar.
function folderTanggal_(tgl) {
  var c = CacheService.getScriptCache();
  var id = c.get('F_' + tgl);
  if (id) { try { var f0 = DriveApp.getFolderById(id); if (!f0.isTrashed()) return f0; } catch (e) {} }
  var kunci = LockService.getScriptLock();
  kunci.waitLock(30000);
  try {
    id = c.get('F_' + tgl);
    if (id) { try { var f1 = DriveApp.getFolderById(id); if (!f1.isTrashed()) return f1; } catch (e) {} }
    var induk = folderInduk_();
    var it = induk.getFoldersByName(tgl);
    var f = it.hasNext() ? it.next() : induk.createFolder(tgl);
    c.put('F_' + tgl, f.getId(), 21600);
    return f;
  } finally { kunci.releaseLock(); }
}

function hapusTanggal_(tgl) {
  tgl = String(tgl || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tgl)) return { ok: false, err: 'tanggal tidak valid' };
  var hariIni = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
  var umur = (Date.parse(hariIni + 'T00:00:00Z') - Date.parse(tgl + 'T00:00:00Z')) / 86400000;
  if (!(umur >= MIN_UMUR_HAPUS)) return { ok: false, err: 'ditolak: foto tanggal ' + tgl + ' baru ' + umur + ' hari (min ' + MIN_UMUR_HAPUS + ')' };
  var it = folderInduk_().getFoldersByName(tgl), n = 0;
  while (it.hasNext()) { it.next().setTrashed(true); n++; }
  CacheService.getScriptCache().remove('F_' + tgl);
  return { ok: true, tgl: tgl, folder: n };
}

function keluar_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// Jalankan sekali dari editor untuk memberi izin Drive + membuat folder induk
function siapkan() {
  var f = folderInduk_();
  Logger.log('Folder induk: ' + f.getName() + ' ' + f.getUrl());
}
