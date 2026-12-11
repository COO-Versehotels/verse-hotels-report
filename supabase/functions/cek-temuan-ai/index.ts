// 11 Des 2026 — Cek jawaban HM pada "Temuan Laporan FO" memakai Claude API (bayar per pemakaian, tanpa langganan).
// Dipanggil pg_cron tiap jam 09.00–21.00 WIB. Tidak mengirim notifikasi apa pun; hasil hanya ditulis ke database.
const SB = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MODEL = "claude-sonnet-5-5";
const HARGA_IN = 2 / 1e6, HARGA_OUT = 10 / 1e6;   // USD per token (Sonnet 5.5)
const MAKS_PER_JALAN = 12;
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
Pakai HANYA data yang diberikan. Jangan menebak. Kalau data tidak cukup untuk memutuskan, hasil = "ragu".
Hasil:
- "sesuai": penjelasan HM didukung data
- "sistem": temuan muncul karena sistem salah baca data, HM benar
- "tidak": penjelasan tidak cocok dengan data (mis. disalin dari kasus lain, nama/kamar/nominal beda)
- "ragu": data tidak cukup
Jawab HANYA dengan JSON satu baris, tanpa teks lain:
{"hasil":"sesuai|sistem|tidak|ragu","cek":"1–3 kalimat: fakta kunci + kesimpulan","saran":["1–3 tindakan konkret untuk HM, hanya bila hasil tidak/ragu"],"pola":"bila hasil sistem: pola salah baca sistem, singkat; selain itu kosong"}`;

async function utama(req: Request): Promise<Response> {
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* kosong */ }
  const auth = await rahasia("push_system");
  if (!auth || body.auth !== auth) return json({ ok: false }, 403);

  const key = await rahasia("anthropic_api_key");
  if (!key) { await setStatus("belum", "API key belum dipasang"); return json({ ok: false, alasan: "tanpa key" }); }

  // uji: cek 1 jawaban HM yang sudah pernah dicek, TANPA menulis hasil ke temuan (memastikan API key & saldo jalan)
  const uji = body.uji === true;
  const rows = uji
    ? await rest("temuan_fo?select=kunci,hotel,tgl,sumber,kamar,jenis,teks,cara,karyawan,nominal_ganti,keterangan,alasan_tolak,data_cek,diajukan_at,cek_ai_at,cek_ai_hasil&cara=not.is.null&cek_ai_at=not.is.null&order=diajukan_at.desc&limit=1")
    : await rest("temuan_fo?select=kunci,hotel,tgl,sumber,kamar,jenis,teks,cara,karyawan,nominal_ganti,keterangan,alasan_tolak,data_cek,diajukan_at,cek_ai_at&status=eq.diajukan&order=diajukan_at.asc&limit=60");
  const antre = uji ? (rows || []) : (rows || []).filter((x: any) => !x.cek_ai_at || x.cek_ai_at < x.diajukan_at).slice(0, MAKS_PER_JALAN);
  if (!antre.length) return json({ ok: true, dicek: 0 });

  let tin = 0, tout = 0, n = 0, gagal = "";
  const rekap: Record<string, number> = {}, pola: string[] = [];
  for (const t of antre) {
    const isi = { hotel: t.hotel, tgl: t.tgl, sumber: t.sumber, kamar: t.kamar, jenis: t.jenis, temuan: t.teks,
      penjelasan_hm: { cara: t.cara, keterangan: t.keterangan, karyawan: t.karyawan, nominal_ganti: t.nominal_ganti },
      alasan_tolak_sebelumnya: t.alasan_tolak, data_cek: t.data_cek };
    let r: Response;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL, max_tokens: 700, system: SISTEM, messages: [{ role: "user", content: JSON.stringify(isi) }] }),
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
    if (uji) { n++; rekap[hasil] = 1; (rekap as any).__uji = { hasil, cek, lama: t.cek_ai_hasil }; continue; }
    await rest("temuan_fo?kunci=eq." + encodeURIComponent(t.kunci) + "&status=eq.diajukan", {
      method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ cek_ai: cek, cek_ai_hasil: hasil, cek_ai_saran: saran, cek_ai_at: new Date().toISOString() }),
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
