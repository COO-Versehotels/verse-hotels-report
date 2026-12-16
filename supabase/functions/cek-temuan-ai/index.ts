// 11 Des 2026 — Cek jawaban HM pada "Temuan Laporan FO" memakai Claude API (bayar per pemakaian, tanpa langganan).
// Dipanggil pg_cron tiap jam 09.00–21.00 WIB. Tidak mengirim notifikasi apa pun; hasil hanya ditulis ke database.
const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MODEL = "claude-sonnet-5-5";
const HARGA_IN = 2 / 1e6, HARGA_OUT = 10 / 1e6;   // USD per token (Sonnet 5.5)
const MAKS_PER_JALAN = 12;
const MAKS_LAMPIRAN = 6, MAKS_PDF = 15 * 1024 * 1024, MAKS_TOTAL = 24 * 1024 * 1024;
const H = { apikey: SR, Authorization: "Bearer " + SR, "Content-Type": "application/json" };

async function rest(path: string, opt: RequestInit = {}) {
  const r = await fetch(SB + "/rest/v1/" + path, { ...opt, headers: { ...H, ...(opt.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error("db " + r.status + " " + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}
async function rahasia(n: string) {
  const r = await rest("app_secrets?select=value&name=eq." + encodeURIComponent(n));
  return (r && r[0] && r[0].value) || "";
}
async function setStatus(status: string, pesan: string) {
  await rest("ai_cek_status?id=eq.1", { method: "PATCH", body: JSON.stringify({ status, pesan, waktu: new Date().toISOString() }) });
}
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });

const SISTEM = `Kamu memeriksa penjelasan Hotel Manager (HM) atas "Temuan Laporan Transaksi FO" di jaringan hotel Verse Hotels. Bahasa Indonesia, singkat, faktual.
Cocokkan penjelasan HM (cara + keterangan + karyawan/nominal) dengan data_cek, yaitu data pendukung dari sistem:
- vhp = baris VHP (PMS) termasuk comment FO & laporan arrival/inhouse/departed
- voucher = data voucher OTA
- jurnal_bill = baris Jurnal FO bill tsb [tgl, kamar, art, deskripsi, keterangan/voucher, amount, penerima, tamu, ci, co]
- tipe/harga = hasil cek sistem
LAMPIRAN HM (foto / PDF, bisa beberapa halaman) ikut dikirim sesudah data. BACA SEMUA halaman lampiran: formulir perubahan tipe kamar + tanda tangan, screenshot room availability / extranet, guest folio, bukti transfer, dll. Bukti yang ada di lampiran dihitung ADA — jangan menulis "tidak ada bukti" bila bukti itu ada di lampiran. Sebut halaman lampiran bila relevan (mis. "PDF hal. 2: availability Superior 0").
Pakai HANYA data yang diberikan (data_cek + lampiran). Jangan menebak. Kalau data tidak cukup untuk memutuskan, hasil = "ragu".
Hasil:
- "sesuai": penjelasan HM didukung data
- "sistem": temuan muncul karena sistem salah baca data, HM benar
- "tidak": penjelasan tidak cocok dengan data (mis. disalin dari kasus lain, nama/kamar/nominal beda)
- "ragu": data tidak cukup
Jawab HANYA dengan JSON satu baris (maks. 120 kata), tanpa teks lain, tanpa pembuka/penutup, tanpa markdown:
{"hasil":"sesuai|sistem|tidak|ragu","cek":"1–3 kalimat: fakta kunci + kesimpulan","saran":["1–3 tindakan konkret untuk HM, hanya bila hasil tidak/ragu"],"pola":"bila hasil sistem: pola salah baca sistem, singkat; selain itu kosong"}`;

// ---- lampiran HM: foto (jpg) & PDF dari Drive ----
function idDrive(u: string): string | null {
  const m = String(u || "").match(/\/f\/\d{4}-\d{2}-\d{2}\/([\w-]{20,})\.(jpg|jpeg|png|pdf)/i) || String(u || "").match(/drive\.google\.com\/file\/d\/([\w-]{20,})/);
  return m ? m[1] : null;
}
function b64(buf: Uint8Array): string {
  let s = ""; const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) s += String.fromCharCode(...buf.subarray(i, i + CH));
  return btoa(s);
}
function hitungHalaman(buf: Uint8Array): number {
  const t = new TextDecoder("latin1").decode(buf);
  const n = (t.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
  return n || 1;
}
async function ambilLampiran(urls: string[]) {
  const blok: any[] = [], hal: Record<string, number> = {}, gagal: string[] = [];
  let total = 0;
  for (const u of (urls || []).slice(0, MAKS_LAMPIRAN)) {
    const id = idDrive(u); if (!id) { gagal.push(u); continue; }
    const pdf = /\.pdf(\?|#|$)/i.test(u);
    try {
      const r = await fetch(pdf ? "https://drive.google.com/uc?export=download&id=" + id : "https://lh3.googleusercontent.com/d/" + id + "=w1600", { redirect: "follow" });
      if (!r.ok) { gagal.push(u); continue; }
      const buf = new Uint8Array(await r.arrayBuffer());
      if (pdf) {
        if (!(buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46)) { gagal.push(u); continue; }   // bukan %PDF
        hal[u] = hitungHalaman(buf);
        if (buf.length > MAKS_PDF || total + buf.length > MAKS_TOTAL) { gagal.push(u); continue; }
        total += buf.length;
        blok.push({ type: "text", text: "Lampiran " + (blok.filter(b => b.type !== "text").length + 1) + ": PDF " + hal[u] + " halaman" });
        blok.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(buf) } });
      } else {
        const ct = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
        if (!/^image\/(jpeg|png|webp|gif)$/.test(ct) || total + buf.length > MAKS_TOTAL) { gagal.push(u); continue; }
        total += buf.length;
        blok.push({ type: "text", text: "Lampiran " + (blok.filter(b => b.type !== "text").length + 1) + ": foto" });
        blok.push({ type: "image", source: { type: "base64", media_type: ct, data: b64(buf) } });
      }
    } catch { gagal.push(u); }
  }
  return { blok, hal, gagal };
}

// isi jumlah halaman PDF lampiran (untuk tanda "PDF · N hal" di kartu temuan) — tanpa memanggil Claude
async function isiHalaman(batas = 40) {
  const rows = await rest("temuan_fo?select=kunci,bukti,bukti_hal&bukti=not.is.null&bukti_hal=is.null&order=diajukan_at.desc.nullslast&limit=" + batas);
  let n = 0;
  for (const t of rows || []) {
    const pdfs = (t.bukti || []).filter((u: string) => /\.pdf(\?|#|$)/i.test(u));
    const hal: Record<string, number> = {};
    for (const u of pdfs) {
      const id = idDrive(u); if (!id) continue;
      try {
        const r = await fetch("https://drive.google.com/uc?export=download&id=" + id, { redirect: "follow" });
        if (!r.ok) continue;
        const buf = new Uint8Array(await r.arrayBuffer());
        if (buf[0] === 0x25 && buf[1] === 0x50) hal[u] = hitungHalaman(buf);
      } catch { /* lewati */ }
    }
    await rest("temuan_fo?kunci=eq." + encodeURIComponent(t.kunci), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ bukti_hal: hal }) });
    n++;
  }
  return n;
}

async function utama(req: Request): Promise<Response> {
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* kosong */ }
  const auth = await rahasia("push_system");
  if (!auth || body.auth !== auth) return json({ ok: false }, 403);

  if (body.hal === true) return json({ ok: true, hal: await isiHalaman(Number(body.batas) || 40) });
  const key = await rahasia("anthropic_api_key");
  if (!key) { await setStatus("belum", "API key belum dipasang"); return json({ ok: false, alasan: "tanpa key" }); }

  // uji: cek 1 jawaban HM yang sudah pernah dicek, TANPA menulis hasil ke temuan (memastikan API key & saldo jalan)
  const uji = body.uji === true;
  const ujiKunci = uji && Array.isArray(body.kunci) ? (body.kunci as string[]).slice(0, 5) : null;
  const rows = ujiKunci
    ? await rest("temuan_fo?select=kunci,hotel,tgl,sumber,kamar,jenis,teks,cara,karyawan,nominal_ganti,keterangan,alasan_tolak,data_cek,diajukan_at,cek_ai_at,cek_ai_hasil,bukti&kunci=in.(" + ujiKunci.map(k => '"' + k.replace(/"/g, '') + '"').map(encodeURIComponent).join(",") + ")")
    : uji
    ? await rest("temuan_fo?select=kunci,hotel,tgl,sumber,kamar,jenis,teks,cara,karyawan,nominal_ganti,keterangan,alasan_tolak,data_cek,diajukan_at,cek_ai_at,cek_ai_hasil,bukti&cara=not.is.null&cek_ai_at=not.is.null&order=diajukan_at.desc&limit=1")
    : await rest("temuan_fo?select=kunci,hotel,tgl,sumber,kamar,jenis,teks,cara,karyawan,nominal_ganti,keterangan,alasan_tolak,data_cek,diajukan_at,cek_ai_at,bukti&status=eq.diajukan&order=diajukan_at.asc&limit=60");
  const antre = uji ? (rows || []) : (rows || []).filter((x: any) => (!x.cek_ai_at || x.cek_ai_at < x.diajukan_at) && (!x.diajukan_at || Date.parse(x.diajukan_at) < Date.now() - 90000)).slice(0, MAKS_PER_JALAN);
  if (!uji) { try { await isiHalaman(15); } catch { /* abaikan */ } }
  if (!antre.length) return json({ ok: true, dicek: 0 });

  let tin = 0, tout = 0, n = 0, gagal = "";
  const rekap: Record<string, number> = {}, pola: string[] = [];
  for (const t of antre) {
    const isi = { hotel: t.hotel, tgl: t.tgl, sumber: t.sumber, kamar: t.kamar, jenis: t.jenis, temuan: t.teks,
      penjelasan_hm: { cara: t.cara, keterangan: t.keterangan, karyawan: t.karyawan, nominal_ganti: t.nominal_ganti },
      alasan_tolak_sebelumnya: t.alasan_tolak, data_cek: t.data_cek };
    const lamp = await ambilLampiran(Array.isArray(t.bukti) ? t.bukti : []);
    if (!lamp.blok.length && (t.bukti || []).length) (isi as any).catatan_lampiran = "Lampiran HM ada " + t.bukti.length + " file tetapi tidak bisa dibaca sistem — nilai 'ragu' bila keputusan bergantung pada lampiran.";
    else if (lamp.gagal.length) (isi as any).catatan_lampiran = lamp.gagal.length + " lampiran tidak bisa dibaca (terlalu besar / rusak).";
    let r: Response;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL, max_tokens: 2000, system: SISTEM, messages: [{ role: "user", content: [{ type: "text", text: JSON.stringify(isi) }, ...lamp.blok] }] }),
      });
    } catch (e) { gagal = "koneksi ke Claude API gagal"; break; }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const m = String(d?.error?.message || r.status);
      if (r.status === 401 || r.status === 403) { await setStatus("kunci_salah", "API key ditolak — pasang ulang API key"); return json({ ok: false, alasan: "kunci" }); }
      if (/credit balance|billing|insufficient/i.test(m)) { await setStatus("saldo_habis", "Saldo Claude API habis — isi ulang di console.anthropic.com"); return json({ ok: false, alasan: "saldo" }); }
      gagal = "Claude API: " + m.slice(0, 120); break;   // 429/529 dll: coba lagi jam berikutnya
    }
    tin += d?.usage?.input_tokens || 0; tout += d?.usage?.output_tokens || 0;
    const teks = (d?.content || []).map((c: any) => c.text || "").join("");
    let h: any = null;
    try { h = JSON.parse((teks.match(/\{[\s\S]*\}/) || ["{}"])[0]); } catch { h = null; }
    const hasil = h && ["sesuai", "sistem", "tidak", "ragu"].includes(h.hasil) ? h.hasil : "ragu";
    const cek = String((h && h.cek) || "Jawaban Claude tidak terbaca — periksa manual.").slice(0, 600);
    const saran = (hasil === "tidak" || hasil === "ragu") && h && Array.isArray(h.saran) && h.saran.length ? h.saran.slice(0, 3).map((s: unknown) => String(s).slice(0, 200)).join("\n") : null;
    if (hasil === "sistem" && h && h.pola) pola.push(String(h.pola).slice(0, 120));
    if (uji) { n++; rekap[hasil] = (rekap[hasil] || 0) + 1; ((rekap as any).__uji ||= []).push({ kunci: t.kunci, hasil, cek, saran, lama: t.cek_ai_hasil, halaman: lamp.hal, gagal: lamp.gagal.length, tin: d?.usage?.input_tokens, tout: d?.usage?.output_tokens, stop: d?.stop_reason, raw: teks.slice(0, 700) }); continue; }
    await rest("temuan_fo?kunci=eq." + encodeURIComponent(t.kunci) + "&status=eq.diajukan", {
      method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ cek_ai: cek, cek_ai_hasil: hasil, cek_ai_saran: saran, cek_ai_at: new Date().toISOString(), ...(Object.keys(lamp.hal).length ? { bukti_hal: lamp.hal } : {}) }),
    });
    n++; rekap[hasil] = (rekap[hasil] || 0) + 1;
  }
  const biaya = tin * HARGA_IN + tout * HARGA_OUT;
  const hasilUji = (rekap as any).__uji; delete (rekap as any).__uji;
  const catatan = (uji ? "uji API: " : "") + Object.entries(rekap).map(([k, v]) => k + " " + v).join(", ") + (pola.length ? " · pola sistem: " + pola.join("; ") : "") + (gagal ? " · berhenti: " + gagal : "");
  if (n) await rest("cek_claude_run", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ dicek: uji ? 0 : n, catatan: catatan.slice(0, 500), token_in: tin, token_out: tout, biaya_usd: Number(biaya.toFixed(5)), sumber: "api" }) });
  await setStatus(gagal ? "gangguan" : "aktif", gagal || ("Terakhir dicek " + n + " jawaban"));
  return json({ ok: !gagal, dicek: n, biaya_usd: biaya, gagal, token_in: tin, token_out: tout, uji: hasilUji || null });
}

// Penjaga Robot: catat detak tiap jalan (berhasil / gagal) — dibaca Dashboard COO
async function detak(ok: boolean, pesan: string) {
  const now = new Date().toISOString();
  const isi = ok ? { terakhir_ok: now, pesan, diubah: now } : { terakhir_gagal: now, pesan, diubah: now };
  try { await rest("robot_detak?nama=eq.cek_temuan_ai", { method: "PATCH", body: JSON.stringify(isi) }); } catch { /* abaikan */ }
}
Deno.serve(async (req) => {
  let res: Response;
  try { res = await utama(req); }
  catch (e) { await detak(false, "Error: " + String((e as Error)?.message || e).slice(0, 200)); return json({ ok: false }, 500); }
  if (res.status === 403) return res;
  const d = await res.clone().json().catch(() => ({}));
  if (d?.uji) return res;
  if (d?.ok) await detak(true, "Dicek " + (d.dicek || 0) + " jawaban");
  else await detak(false, String(d?.gagal || d?.alasan || "gagal"));
  return res;
});
