'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase-browser'
import { localDateStr } from '@/lib/date'
import { rpcErrorText } from './OwnStockForm'

type PendingRow = { id: number; date: string; name: string; qty: number; basePrice: number | null }

const fmt = (n: number) => Math.round(n).toLocaleString('id-ID')

// Owner tool: close old pending items nobody remembers as "gudang sendiri" at the
// product's base_price (close_external_backlog). Items without a base_price are skipped.
export default function BulkCloseModal({ pending, appUserId, onClose, onDone }: {
  pending: PendingRow[]
  appUserId: number | null
  onClose: () => void
  onDone: (closed: number) => void | Promise<void>
}) {
  const supabase = createClient()
  const [before, setBefore] = useState(() => localDateStr(new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)))
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const inRange = pending.filter(p => p.date && p.date < before)
  const withPrice = inRange.filter(p => (p.basePrice ?? 0) > 0)
  const noPrice = inRange.filter(p => !((p.basePrice ?? 0) > 0))
  const noPriceNames = Array.from(new Set(noPrice.map(p => p.name)))
  const value = withPrice.reduce((s, p) => s + p.qty * (p.basePrice ?? 0), 0)

  const handleClose = async () => {
    setError(null)
    setSaving(true)
    const { data, error: rpcErr } = await supabase.rpc('close_external_backlog', {
      p_before: before,
      p_created_by: appUserId,
    })
    setSaving(false)
    if (rpcErr) return setError(rpcErrorText(rpcErr.message))
    await onDone((data as { closed?: number } | null)?.closed ?? withPrice.length)
  }

  const step = (n: number) => (
    <span className="inline-flex w-5 h-5 rounded-full bg-[#121358] text-white text-[10px] items-center justify-center mr-1.5">{n}</span>
  )

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-gray-50 w-full max-w-xl rounded-t-2xl sm:rounded-2xl shadow-xl overflow-y-auto p-4 space-y-3" style={{ maxHeight: '90vh' }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2">
          <p className="text-base font-bold text-gray-800">Tutup massal item lama</p>
          <span className="text-[10px] font-bold bg-[#FCB7C7] text-[#121358] rounded-full px-2 py-0.5">Owner</span>
        </div>
        <p className="text-xs text-gray-600 leading-relaxed">
          Untuk item lama yang sumbernya sudah tidak diingat. Item ini ditutup sebagai <b>gudang sendiri</b> dengan
          harga modal biasa (atau harga beli terakhir kalau belum ada modal biasa), tanpa tagihan.
        </p>

        <div className="bg-white rounded-xl shadow-sm p-3 space-y-1.5">
          <p className="text-xs font-bold text-gray-800">{step(1)}Tandai dulu yang dari toko lain</p>
          <p className="text-xs text-gray-600 leading-relaxed">
            Yang ada bon atau nota dari toko lain, selesaikan lewat pilihan <b>Toko lain</b> di tab Per transaksi
            supaya tagihannya tercatat. Setelah itu baru tutup sisanya di sini.
          </p>
        </div>

        <div className="bg-white rounded-xl shadow-sm p-3 space-y-1.5">
          <label htmlFor="bulk-before" className="block text-xs font-bold text-gray-800">{step(2)}Tutup semua item dengan transaksi sebelum</label>
          <input
            id="bulk-before"
            type="date"
            value={before}
            onChange={e => { setBefore(e.target.value); setConfirmed(false) }}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
          />
          <p className="text-[11px] text-gray-500">Item setelah tanggal ini tetap di antrean untuk dicek satu per satu.</p>
        </div>

        <div className="bg-white rounded-xl shadow-sm p-3 space-y-2">
          <p className="text-xs font-bold text-gray-800">{step(3)}Periksa ringkasan</p>
          <div className="grid grid-cols-2 gap-2">
            <div className="bg-gray-100 rounded-lg p-2.5">
              <p className="text-[11px] text-gray-600">Item ditutup</p>
              <p className="text-lg font-bold text-[#121358]">{withPrice.length}</p>
              <p className="text-[11px] text-gray-600">dari {pending.length} di antrean</p>
            </div>
            <div className="bg-gray-100 rounded-lg p-2.5">
              <p className="text-[11px] text-gray-600">Nilai koreksi stok</p>
              <p className="text-lg font-bold text-[#121358]">Rp {fmt(value)}</p>
              <p className="text-[11px] text-gray-600">modal biasa / beli terakhir</p>
            </div>
          </div>
          {noPrice.length > 0 && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
              <b>{noPrice.length} item ({noPriceNames.length} produk) belum punya harga modal sama sekali</b>, mis.{' '}
              {noPriceNames.slice(0, 3).join(', ')}{noPriceNames.length > 3 ? ', …' : ''}. Item ini <u>tidak</u> ikut ditutup
              sampai harga modalnya diisi.
            </div>
          )}
          <p className="text-[11px] text-gray-500">Laporan laba periode itu akan berubah karena HPP yang tadinya 0 sekarang terisi.</p>
        </div>

        <label className="flex gap-2.5 items-start text-xs text-gray-700 leading-snug cursor-pointer">
          <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} className="mt-0.5 w-4 h-4 accent-[#121358]" />
          Saya sudah menandai item dari toko lain. Sisanya ditutup sebagai gudang sendiri.
        </label>

        {error && <p className="text-xs text-red-500">{error}</p>}

        <div className="flex gap-2">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-gray-200 bg-white text-sm font-semibold text-gray-600 hover:bg-gray-50 transition">
            Batal
          </button>
          <button
            onClick={handleClose}
            disabled={!confirmed || withPrice.length === 0 || saving}
            className="flex-[2] py-2.5 rounded-xl bg-[#121358] hover:bg-[#1a1c6e] disabled:opacity-40 text-white text-sm font-semibold transition"
          >
            {saving ? 'Menutup...' : `Tutup ${withPrice.length} item`}
          </button>
        </div>
        <p className="text-[11px] text-gray-500 text-center">Setiap item tetap bisa dibatalkan dari tab Sudah diisi.</p>
      </div>
    </div>
  )
}
