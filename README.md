# Telegram Inline PDF Viewer

Chrome/Edge extension (Manifest V3) untuk menampilkan file **PDF langsung di dalam Telegram Web** tanpa mengunduhnya ke perangkat. Cukup **klik kanan** pada file/link PDF lalu pilih **"Lihat PDF"**.

## Cara kerja

Klik kiri tetap berperilaku normal (Telegram). Viewing bersifat opt-in lewat **menu klik-kanan**: pada file PDF (`.document.ext-pdf` di Web K) atau pada link `.pdf`, muncul menu **👁️ Lihat PDF** / **⤓ Unduh**.

### "Lihat" pada file attachment

1. `content.js` coba baca file dari **Cache Storage** Telegram (`cachedFiles`, key `https://web.telegram.org/document_{docId}` dari `data-doc-id`). Kalau file sudah pernah di-download, byte langsung dipakai — **tanpa download ulang**.
2. Kalau belum ada di cache: `content.js` memberi tahu `injected.js` untuk masuk *view mode*, lalu memicu download Telegram sekali.
3. `injected.js` (MAIN world) menangkap objek `Blob` saat `URL.createObjectURL` (sehingga byte tetap ada walau Telegram memanggil `URL.revokeObjectURL`), **men-suppress** simpan-ke-disk untuk view itu, dan mengirim byte ke `content.js`.
4. `content.js` me-render PDF dengan **PDF.js** ke overlay layar penuh (zoom in/out, tombol unduh manual, tutup dengan Esc).

### "Lihat" pada PDF yang dikirim sebagai link

1. `content.js` minta `background.js` (service worker) men-fetch byte PDF — lewat sini supaya `host_permissions` bisa melewati CORS (content script tidak bisa fetch lintas-origin di MV3).
2. Byte dikirim balik (base64) lalu di-render di overlay yang sama. Kalau fetch gagal, otomatis fallback membuka link di tab baru.

## Cara install (mode developer)

1. Buka `chrome://extensions` (atau `edge://extensions`).
2. Aktifkan **Developer mode**.
3. Klik **Load unpacked**, pilih folder proyek ini.
4. Buka `web.telegram.org`, **klik kanan** file/link PDF → **Lihat PDF**.

## Struktur file

```
manifest.json     # konfigurasi extension (MV3)
injected.js       # MAIN world: hook createObjectURL + suppress save (view mode)
background.js     # service worker: fetch PDF dari link (lewati CORS)
content.js        # ISOLATED world: menu klik-kanan, baca cache, render PDF.js
viewer.css        # tampilan overlay + menu
pdfjs/pdf.js      # library PDF.js (UMD, v3.11.174)
pdfjs/pdf.worker.js
icons/            # ikon extension
```

## Catatan

- **Web A**: deteksi attachment saat ini memakai selector Web K (`.document.ext-pdf`). Untuk Web A perlu penyesuaian selector DOM-nya. Link `.pdf` sudah jalan di kedua versi.
- Tombol ⤓ di overlay (dan di menu) tetap memungkinkan unduh normal ke perangkat.
