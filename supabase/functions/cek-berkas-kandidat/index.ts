// 21 Des 2026 — Cek certificate / paklaring kandidat (Verse Recruitment) memakai Claude API.
// Dipanggil oleh database Recruitment (pg_net) dengan token rahasia bersama:
//   {aksi:'ekstrak', id}  -> baca CV, tulis daftar pengalaman kerja ke pelamar.berkas.pengalaman
//   {aksi:'cek', id}      -> cocokkan certificate yang di-upload kandidat dengan CV, tulis pelamar.berkas.cek
// Tidak mengirim notifikasi apa pun.
const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const REC = "https://bfqxsbyqaewdjstkrmsb.supabase.co";
const REC_KEY = "sb_publishable_d2HGQ_kntjoQC9G4XtIFWA_XT0_IDw1";
const MODEL = "claude-sonnet-5-5";
const HAIKU = "claude-haiku-4-5-20251001";
const HARGA: Record<string, [number, number]> = { [MODEL]: [2 / 1e6, 10 / 1e6], [HAIKU]: [1 / 1e6, 5 / 1e6] };
let modelPakai = MODEL;
const MAKS_TOTAL = 26 * 1024 * 1024, MAKS_FILE = 12 * 1024 * 1024;
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });

async function rahasia(n: string) {
  const r = await fetch(SB + "/rest/v1/app_secrets?select=value&name=eq." + n, { headers: { apikey: SR, Authorization: "Bearer " + SR } });
  const d = await r.json().catch(() => []);
  return (d && d[0] && d[0].value) || "";
}
async function rec(fn: string, body: unknown) {
  const r = await fetch(REC + "/rest/v1/rpc/" + fn, { method: "POST", headers: { apikey: REC_KEY, Authorization: "Bearer " + REC_KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error("rec " + fn + " " + r.status + " " + (await r.text()).slice(0, 150));
  return r.json();
}
function b64(buf: Uint8Array): string {
  let s = ""; const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) s += String.fromCharCode(...buf.subarray(i, i + CH));
  return btoa(s);
}
// Cloudinary: gambar diperkecil dulu (lebih cepat & murah, tetap terbaca)
function urlKecil(u: string) {
  if (/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(u) && !/\.pdf(\?|$)/i.test(u)) return u.replace("/image/upload/", "/image/upload/w_1600,q_80,f_jpg/");
  return u;
}
let total = 0;
async function blok(u: string, label: string): Promise<any[]> {
  try {
    const r = await fetch(urlKecil(u), { redirect: "follow" });
    if (!r.ok) return [{ type: "text", text: label + ": (file tidak bisa diunduh)" }];
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > MAKS_FILE || total + buf.length > MAKS_TOTAL) return [{ type: "text", text: label + ": (file terlalu besar, tidak dibaca)" }];
    total += buf.length;
    const pdf = buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46;
    if (pdf) return [{ type: "text", text: label + " (PDF):" }, { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(buf) } }];
    const ct = (r.headers.get("content-type") || "").split(";")[0];
    const mt = /^image\/(jpeg|png|webp|gif)$/.test(ct) ? ct : (buf[0] === 0x89 ? "image/png" : "image/jpeg");
    if (!/^image\//.test(ct) && !(buf[0] === 0xff || buf[0] === 0x89)) return [{ type: "text", text: label + ": (format file tidak bisa dibaca)" }];
    return [{ type: "text", text: label + " (foto):" }, { type: "image", source: { type: "base64", media_type: mt, data: b64(buf) } }];
  } catch { return [{ type: "text", text: label + ": (file gagal dibaca)" }]; }
}
async function claude(key: string, system: string, content: any[], maxTok: number) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: modelPakai, max_tokens: maxTok, system, messages: [{ role: "user", content }] }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Claude API: " + String(d?.error?.message || r.status).slice(0, 150));
  const teks = (d?.content || []).map((c: any) => c.text || "").join("");
  let h: any = null;
  try { h = JSON.parse((teks.match(/\{[\s\S]*\}/) || ["{}"])[0]); } catch { h = null; }
  const [hi, ho] = HARGA[modelPakai] || HARGA[MODEL];
  const biaya = (d?.usage?.input_tokens || 0) * hi + (d?.usage?.output_tokens || 0) * ho;
  return { h, biaya: Number(biaya.toFixed(4)), raw: teks.slice(0, 300) + " … " + teks.slice(-200) + " [stop: " + d?.stop_reason + "]" };
}

// Celah kerja dihitung kode dari tanggal CV (gratis & pasti)
const BLN = ["jan","feb","mar","apr","mei","jun","jul","agu","sep","okt","nov","des"];
const BLN_EN: Record<string, number> = { may: 4, aug: 7, oct: 9, dec: 11 };
function keBulan(t: string, akhir: boolean): number | null {
  const s = String(t || "").toLowerCase().trim();
  if (!s) return null;
  if (/sekarang|now|present|kini/.test(s)) { const d = new Date(); return d.getFullYear() * 12 + d.getMonth(); }
  const th = s.match(/(19|20)\d{2}/); if (!th) return null;
  const m3 = s.match(/[a-z]{3}/); let b = -1;
  if (m3) { b = BLN.indexOf(m3[0]); if (b < 0 && m3[0] in BLN_EN) b = BLN_EN[m3[0]]; }
  if (b < 0) b = akhir ? 11 : 0;
  return Number(th[0]) * 12 + b;
}
function tulisBulan(n: number) { const b = BLN[n % 12]; return b[0].toUpperCase() + b.slice(1) + " " + Math.floor(n / 12); }
function hitungCelah(peng: any[]) {
  const r = peng.map(x => [keBulan(x.mulai, false), keBulan(x.selesai, true)]).filter(x => x[0] != null && x[1] != null && x[1]! >= x[0]!) as number[][];
  r.sort((a, b) => a[0] - b[0]);
  const out: any[] = []; let akhir = -1;
  for (const [m, s] of r) {
    if (akhir >= 0 && m - akhir - 1 > 3) out.push({ dari: tulisBulan(akhir + 1), sampai: tulisBulan(m - 1) });
    akhir = Math.max(akhir, s);
  }
  return out.reverse().slice(0, 10);
}
// Jabatan: singkatan disamakan dulu (FO SPV = Front Office Supervisor)
const SINGKAT: Record<string, string> = { fo: "front office", spv: "supervisor", sup: "supervisor", supv: "supervisor", asst: "assistant", ass: "assistant", ast: "assistant", mgr: "manager", mngr: "manager", gm: "general manager", agm: "assistant general manager", hk: "housekeeping", fb: "food beverage", gsa: "guest service agent", gro: "guest relation officer", dm: "duty manager", fom: "front office manager", afom: "assistant front office manager", exec: "executive", sr: "senior", jr: "junior", rm: "room", rdm: "room division manager" };
function normJab(s: string) { return String(s || "").toLowerCase().replace(/&/g, " ").replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean).map(w => SINGKAT[w] || w).join(" ").replace(/\b(and|dan|of)\b/g, " ").replace(/\s+/g, " ").trim(); }
function jabSama(cv: string, cert: string) { const c = normJab(cert); if (!c) return false; return String(cv || "").split(/\/|,| or | atau /i).some(x => normJab(x) === c); }
// Nama di data pelamar vs nama di CV
function normNama(s: string) { return String(s || "").toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(w => w.length > 2 && !["bapak","ibu","tes","sistem"].includes(w)); }
function namaBeda(a: string, b: string) { const A = normNama(a), B = normNama(b); if (!A.length || !B.length) return false; return !A.some(w => B.includes(w)) || A.filter(w => B.includes(w)).length < Math.min(2, A.length, B.length); }

const SIS_EKSTRAK = `Kamu membaca CV kandidat hotel. Tulis SEMUA pengalaman kerja yang tercantum, urut dari yang terbaru.
Jawab HANYA JSON satu baris tanpa teks lain:
{"pengalaman":[{"perusahaan":"nama hotel/perusahaan singkat","jabatan":"jabatan terakhir di sana","mulai":"Mmm YYYY","selesai":"Mmm YYYY atau sekarang"}]}
Bulan pakai singkatan Indonesia: Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des. Bila hanya tahun yang ada, tulis tahunnya saja.
Jangan masukkan pendidikan, training, atau magang sekolah kecuali tertulis sebagai pengalaman kerja.`;

const SIS_CEK = `Kamu membantu COO Verse Hotels memeriksa certificate / paklaring (surat keterangan kerja) kandidat.
Bandingkan setiap pengalaman kerja di CV dengan certificate yang di-upload kandidat untuk pengalaman itu.
Periksa satu per satu:
1. Nama hotel/perusahaan — properti berbeda dalam satu grup = BEDA (mis. "Plataran Borobudur" vs "Plataran Bromo").
2. Jabatan — HARUS sama dengan yang tertulis di CV. Bila jabatan di certificate berbeda dari CV (walau mirip/setara, mis. CV "Guest Service Agent" vs certificate "Receptionist") = BEDA, tulis "Jabatan beda: CV ... vs certificate ...". Singkatan yang artinya sama TETAP COCOK (FO = Front Office, SPV/Spv = Supervisor, Asst = Assistant, Mgr = Manager, GM = General Manager, dll.). Bila certificate hanya menyebut departemen tanpa jabatan (mis. "Front Office" saja) sedangkan CV menyebut jabatan = BEDA, tulis "Jabatan tidak disebut jelas di certificate".
3. Tanggal mulai & selesai — selisih lebih dari 1 bulan = BEDA. Bila bulan & tahun sama, itu COCOK (jangan tandai beda).
4. Nama orang di certificate — harus orang yang sama dengan nama di CV.
Bila semua sama → "cocok" dan catatan dikosongkan.
Status per pengalaman:
- "cocok": certificate ada dan sesuai
- "beda": certificate ada tetapi hotel / jabatan / periode berbeda dari CV, atau atas nama orang lain, atau bukan surat keterangan kerja
- "kurang": tidak ada certificate (kandidat memberi alasan)
- "wajar": tidak ada certificate karena masih bekerja di sana
- "tidak_terbaca": file ada tetapi tidak bisa dibaca
Juga sebutkan di "lain": certificate yang atas nama orang lain, dan certificate yang tidak cocok dengan pengalaman mana pun.
Bahasa Indonesia, singkat, faktual. Tulis tanggal sebagai "Mmm YYYY" (Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des).
Jawab HANYA JSON satu baris tanpa teks lain:
{"nama_cv":"nama lengkap kandidat seperti tertulis di CV","item":[{"i":0,"status":"cocok|beda|kurang|wajar|tidak_terbaca","cert":"isi certificate ringkas: hotel · jabatan · periode (kosong bila tidak ada)","jabatan_cert":"jabatan persis seperti tertulis di certificate","mulai_cert":"Mmm YYYY","selesai_cert":"Mmm YYYY","beda_hotel":false,"beda_jabatan":false,"beda_tanggal":false,"beda_nama":false,"catatan":"bila beda/kurang: apa bedanya / alasan kandidat, maks 20 kata"}],"lain":["temuan lain singkat"],"ringkas":"1 kalimat kesimpulan"}`;

async function utama(req: Request): Promise<Response> {
  let body: any = {};
  try { body = await req.json(); } catch { /* kosong */ }
  const tok = await rahasia("rec_berkas_token");
  if (!tok || body.token !== tok) return json({ ok: false }, 403);
  const key = await rahasia("anthropic_api_key");
  const id = String(body.id || "");
  if (!key || !id) return json({ ok: false, alasan: "tanpa key/id" });
  const d = await rec("berkas_data", { p_token: tok, p_id: id });
  if (!d || !d.id) return json({ ok: false, alasan: "pelamar tidak ada" });
  const b = d.berkas || {};
  total = 0;
  modelPakai = body.model === "sonnet" ? MODEL : HAIKU;   // default Haiku (murah); celah & nama dicek kode

  if (body.aksi === "ekstrak") {
    const isi: any[] = d.cv_url ? await blok(d.cv_url, "CV") : [];
    if (!isi.some(x => x.type !== "text") && d.cv_teks) isi.push({ type: "text", text: "Teks CV:\n" + String(d.cv_teks).slice(0, 12000) });
    if (!isi.length) { await rec("berkas_tulis", { p_token: tok, p_id: id, p_patch: { ekstrak_status: "gagal", ekstrak_pesan: "CV tidak ada" } }); return json({ ok: false }); }
    try {
      const { h, biaya } = await claude(key, SIS_EKSTRAK, isi, 1500);
      const list = (h && Array.isArray(h.pengalaman) ? h.pengalaman : []).slice(0, 25).map((x: any, i: number) => ({
        i, perusahaan: String(x.perusahaan || "").slice(0, 120), jabatan: String(x.jabatan || "").slice(0, 120),
        mulai: String(x.mulai || "").slice(0, 40), selesai: String(x.selesai || "").slice(0, 40), sumber: "cv" })).filter((x: any) => x.perusahaan);
      if (body.uji) return json({ ok: true, uji: true, model: modelPakai, list, biaya });
      // pengalaman yang ditambahkan kandidat sendiri tetap dipertahankan
      const tambahan = (b.pengalaman || []).filter((x: any) => x.sumber === "kandidat").map((x: any, k: number) => ({ ...x, i: list.length + k }));
      await rec("berkas_tulis", { p_token: tok, p_id: id, p_patch: { pengalaman: list.concat(tambahan), ekstrak_status: list.length ? "ok" : "gagal", ekstrak_at: new Date().toISOString(), biaya_ekstrak: biaya } });
      return json({ ok: true, n: list.length, biaya });
    } catch (e) {
      if (body.uji) return json({ ok: false, uji: true, gagal: String(e) });
      await rec("berkas_tulis", { p_token: tok, p_id: id, p_patch: { ekstrak_status: "gagal", ekstrak_pesan: String((e as Error).message).slice(0, 150) } });
      return json({ ok: false, gagal: String(e) });
    }
  }

  if (body.aksi === "cek") {
    const peng = b.pengalaman || [];
    const isi: any[] = [];
    isi.push(...(d.cv_url ? await blok(d.cv_url, "CV kandidat") : []));
    if (!isi.some(x => x.type !== "text") && d.cv_teks) isi.push({ type: "text", text: "Teks CV:\n" + String(d.cv_teks).slice(0, 12000) });
    isi.push({ type: "text", text: "Kandidat: " + d.nama + " — melamar " + (d.posisi || "") + "\nDaftar pengalaman (dari CV / ditambah kandidat):\n" +
      peng.map((x: any) => `#${x.i} ${x.perusahaan} · ${x.jabatan} · ${x.mulai} – ${x.selesai}`).join("\n") });
    for (const x of peng) {
      const files = (b.file && b.file[String(x.i)]) || [];
      const al = b.alasan && b.alasan[String(x.i)];
      if (!files.length) { isi.push({ type: "text", text: `#${x.i} ${x.perusahaan}: TIDAK ADA certificate. Alasan kandidat: ${al ? al.alasan + (al.ket ? " — " + al.ket : "") : "-"}` }); continue; }
      let k = 0;
      for (const f of files.slice(0, 4)) isi.push(...await blok(f.url, `Certificate untuk #${x.i} ${x.perusahaan} (file ${++k})`));
    }
    try {
      const { h, biaya, raw } = await claude(key, SIS_CEK, isi, 8000);
      if (!h || !Array.isArray(h.item)) throw new Error("Jawaban Claude tidak terbaca: " + raw);
      const item = h.item.map((x: any) => {
        let status = String(x.status || ""), catatan = String(x.catatan || "");
        const p = peng.find((q: any) => Number(q.i) === Number(x.i));
        // AI kadang menandai jabatan beda padahal hanya singkatan (FO SPV = Front Office Supervisor) → dicek ulang oleh kode
        // Jabatan & tanggal dicek ulang oleh kode: singkatan (FO SPV = Front Office Supervisor) dan selisih ≤ 1 bulan bukan masalah
        if (status === "beda" && p) {
          const bj = x.beda_jabatan && !jabSama(p.jabatan, x.jabatan_cert);
          const m1 = keBulan(p.mulai, false), m2 = keBulan(x.mulai_cert, false), s1 = keBulan(p.selesai, true), s2 = keBulan(x.selesai_cert, true);
          const tglOk = m1 != null && m2 != null && s1 != null && s2 != null && Math.abs(m1 - m2) <= 1 && Math.abs(s1 - s2) <= 1;
          const bt = x.beda_tanggal && !tglOk;
          if (!x.beda_hotel && !x.beda_nama && !bj && !bt && (x.beda_jabatan || x.beda_tanggal)) { status = "cocok"; catatan = ""; }
        }
        return { i: Number(x.i), status, cert: String(x.cert || "").slice(0, 200), catatan: catatan.slice(0, 200) };
      });
      const celah = hitungCelah(peng);
      const lain: string[] = Array.isArray(h.lain) ? h.lain.slice(0, 8).map((s: any) => String(s).slice(0, 200)) : [];
      if (h.nama_cv && namaBeda(d.nama, h.nama_cv)) lain.unshift(`Nama di data pelamar "${d.nama}" berbeda dengan nama di CV "${String(h.nama_cv).slice(0, 80)}" — perlu konfirmasi identitas.`);
      if (body.uji) return json({ ok: true, uji: true, model: modelPakai, item, celah, lain, nama_cv: h.nama_cv, ringkas: h.ringkas, biaya });
      const cek = { item, celah, lain,
        ringkas: String(h.ringkas || "").slice(0, 300), at: new Date().toISOString(), biaya };
      await rec("berkas_tulis", { p_token: tok, p_id: id, p_patch: { cek, cek_status: "ok", cek_pesan: null } });
      return json({ ok: true, cek });
    } catch (e) {
      if (body.uji) return json({ ok: false, uji: true, gagal: String(e) });
      await rec("berkas_tulis", { p_token: tok, p_id: id, p_patch: { cek_status: "gagal", cek_pesan: String((e as Error).message).slice(0, 700), cek_gagal_at: new Date().toISOString() } });
      return json({ ok: false, gagal: String(e) });
    }
  }
  return json({ ok: false, alasan: "aksi?" });
}
Deno.serve(async (req) => { try { return await utama(req); } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 200) }, 500); } });
