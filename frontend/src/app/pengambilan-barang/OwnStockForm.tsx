'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase-browser'

export type Warehouse = { id: number; name: string; code: string }
export type ProductStock = { warehouse_id: number; stock: number }

const fmt = (n: number) => Math.round(n).toLocaleString('id-ID')
const fmtQty = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 2 })

// Friendlier text for RPC errors, incl. the migration not being applied yet.
export function rpcErrorText(message: string) {
  if (/could not find the function|does not exist/i.test(message)) {
    return 'Fungsi database belum dipasang. Jalankan migration 20261223000002_pengambilan_barang_gudang_sendiri.sql dulu.'
  }
  return message
}

type Props = {
  itemIds: number[]
  productName: string
  abbr: string
  basePrice: number | null
  lastCost?: number | null // last purchase price, used when the product has no base_price
  qtyNeeded: number
  warehouses: Warehouse[]
  stocks: ProductStock[]
  opnamed: boolean
  appUserId: number | null
  submitLabel?: string
  onSaved: () => void | Promise<void>
}

// "Ada di gudang sendiri": the goods were in the store's own warehouse, system stock was
// simply wrong. Closes the items as a stock correction (no bill) and optionally records
// the remaining physical count — every warehouse counted = a real stock opname.
export default function OwnStockForm({
  itemIds, productName, abbr, basePrice, lastCost, qtyNeeded, warehouses, stocks, opnamed, appUserId, submitLabel, onSaved,
}: Props) {
  const supabase = createClient()
  const linkedIds = stocks.map(s => s.warehouse_id)
  const bestWarehouse = [...stocks].sort((a, b) => b.stock - a.stock)[0]?.warehouse_id
  // null = not picked yet: follow the warehouse with the most recorded stock (stocks load async)
  const [picked, setPicked] = useState<number | '' | null>(null)
  const warehouseId: number | '' = picked ?? bestWarehouse ?? ''
  // null = not typed yet: follow the automatic cost (modal biasa, else last purchase price),
  // which may arrive after mount
  const autoCost = basePrice && basePrice > 0 ? basePrice : lastCost && lastCost > 0 ? lastCost : null
  const [typedCost, setTypedCost] = useState<string | null>(null)
  const unitCost = typedCost ?? (autoCost ? String(autoCost) : '')
  const [countOn, setCountOn] = useState(false)
  const [counts, setCounts] = useState<Record<number, string>>({})
  const [extraIds, setExtraIds] = useState<number[]>([])
  const [addingWarehouse, setAddingWarehouse] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const whName = (id: number) => {
    const w = warehouses.find(x => x.id === id)
    return w ? `${w.name} (${w.code})` : `Gudang #${id}`
  }

  // Warehouses to count: those the product is linked to, the origin warehouse, and any added
  const rowIds = Array.from(new Set([
    ...linkedIds,
    ...(warehouseId && !linkedIds.includes(warehouseId) ? [warehouseId] : []),
    ...extraIds,
  ]))
  const filled = rowIds.filter(id => (counts[id] ?? '').trim() !== '')
  const missing = rowIds.filter(id => (counts[id] ?? '').trim() === '')
  const fullOpname = countOn && rowIds.length > 0 && missing.length === 0
  const cost = parseFloat(unitCost) || 0
  const addable = warehouses.filter(w => !rowIds.includes(w.id))

  const handleSave = async () => {
    setError(null)
    if (!warehouseId) return setError('Pilih gudang asal.')
    if (!(cost > 0)) return setError('Isi harga modal.')
    if (countOn && filled.length === 0) return setError('Isi hitungan fisik minimal satu gudang, atau hilangkan centang hitung sisa stok.')
    if (countOn && filled.some(id => !(Number(counts[id]) >= 0))) return setError('Hitungan fisik tidak boleh negatif.')

    setSaving(true)
    const { error: rpcErr } = await supabase.rpc('resolve_external_own_stock', {
      p_transaction_item_ids: itemIds,
      p_warehouse_id: warehouseId,
      p_unit_cost: cost,
      p_counts: countOn ? filled.map(id => ({ warehouse_id: id, counted_stock: Number(counts[id]) })) : null,
      p_full_opname: fullOpname,
      p_created_by: appUserId,
    })
    setSaving(false)
    if (rpcErr) return setError(rpcErrorText(rpcErr.message))
    await onSaved()
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-[11px] text-gray-500 mb-1">Gudang asal <span className="text-red-500">*</span></label>
          <select
            value={warehouseId}
            onChange={e => setPicked(e.target.value ? Number(e.target.value) : '')}
            className="w-full border border-gray-300 rounded-lg px-2 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#121358]"
          >
            <option value="">Pilih gudang...</option>
            {warehouses.map(w => {
              const s = stocks.find(x => x.warehouse_id === w.id)
              return <option key={w.id} value={w.id}>{w.name} ({w.code}){s ? ` · tercatat ${fmtQty(s.stock)}` : ''}</option>
            })}
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-gray-500 mb-1">Harga modal per {abbr} <span className="text-red-500">*</span></label>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            value={unitCost}
            onChange={e => setTypedCost(e.target.value)}
            placeholder="0"
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
          />
        </div>
      </div>
      <p className="text-[11px] text-gray-400 -mt-1">
        {basePrice && basePrice > 0
          ? 'Terisi otomatis dari modal biasa. Bisa diubah.'
          : autoCost
            ? 'Terisi otomatis dari harga beli terakhir (produk ini belum punya modal biasa). Bisa diubah.'
            : 'Produk ini belum pernah dibeli dan belum punya modal biasa — isi harga modalnya.'}
      </p>

      <div className={`rounded-xl overflow-hidden ${countOn ? 'border-2 border-[#121358]' : 'border border-dashed border-gray-300'}`}>
        <label className={`flex gap-2.5 items-start px-3 py-2.5 cursor-pointer ${countOn ? 'bg-[#EEF0FF]' : 'bg-gray-50'}`}>
          <input
            type="checkbox"
            checked={countOn}
            onChange={e => setCountOn(e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-[#121358]"
          />
          <span>
            <span className={`block text-xs font-semibold ${countOn ? 'text-[#121358]' : 'text-gray-800'}`}>Sekalian hitung sisa stok (stok opname)</span>
            <span className="block text-[11px] text-gray-500 mt-0.5 leading-snug">
              {countOn
                ? <>Sisa fisik <b>setelah</b> barang untuk pelanggan diambil.</>
                : 'Isi sisa fisik di setiap gudang. Kalau semua gudang diisi, produk tercatat sudah opname.'}
            </span>
          </span>
        </label>

        {countOn && (
          <div className="px-3 pb-3 pt-2 space-y-2">
            <div className="grid grid-cols-[minmax(0,1fr)_64px_96px] gap-2 text-[10px] font-semibold text-gray-500 uppercase tracking-wide">
              <span>Gudang</span><span className="text-right">Tercatat</span><span>Hitungan fisik</span>
            </div>
            {rowIds.map(id => {
              const s = stocks.find(x => x.warehouse_id === id)
              const empty = (counts[id] ?? '').trim() === ''
              return (
                <div key={id} className="grid grid-cols-[minmax(0,1fr)_64px_96px] gap-2 items-center">
                  <label htmlFor={`cnt-${itemIds[0]}-${id}`} className="text-xs text-gray-800 truncate">{whName(id)}</label>
                  <span className="text-xs text-gray-500 text-right">{s ? fmtQty(s.stock) : '-'}</span>
                  <input
                    id={`cnt-${itemIds[0]}-${id}`}
                    type="number"
                    inputMode="decimal"
                    min="0"
                    value={counts[id] ?? ''}
                    onChange={e => setCounts(prev => ({ ...prev, [id]: e.target.value }))}
                    placeholder="Belum dihitung"
                    className={`w-full border rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358] ${empty ? 'border-amber-400' : 'border-gray-300'}`}
                  />
                </div>
              )
            })}
            {addable.length > 0 && (addingWarehouse ? (
              <select
                autoFocus
                defaultValue=""
                onChange={e => { if (e.target.value) setExtraIds(prev => [...prev, Number(e.target.value)]); setAddingWarehouse(false) }}
                onBlur={() => setAddingWarehouse(false)}
                className="w-full border border-gray-300 rounded-lg px-2 py-1.5 text-xs bg-white"
              >
                <option value="">Pilih gudang lain...</option>
                {addable.map(w => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
              </select>
            ) : (
              <button type="button" onClick={() => setAddingWarehouse(true)} className="text-xs font-semibold text-[#121358]">
                + Ada di gudang lain
              </button>
            ))}
          </div>
        )}
      </div>

      {countOn && missing.length > 0 && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
          <b>{missing.length} gudang belum dihitung.</b>{' '}
          {filled.length > 0 ? 'Stok gudang yang diisi akan diperbarui, tapi' : 'Kalau begini,'} produk tetap <i>belum opname</i>.
          Isi semua gudang (boleh 0) supaya tercatat sebagai stok opname.
        </div>
      )}

      <div className={`rounded-lg px-3 py-2 text-[11px] leading-relaxed ${fullOpname ? 'bg-green-50 border border-green-200 text-green-900' : 'bg-gray-50 text-gray-600'}`}>
        <b className={fullOpname ? '' : 'text-gray-800'}>Yang akan terjadi:</b>
        <br />• {itemIds.length > 1 ? `${itemIds.length} transaksi · ` : ''}stok sistem dikoreksi {fmtQty(qtyNeeded)} {abbr} {productName} lalu langsung terpakai untuk penjualan
        {cost > 0 && <><br />• HPP Rp {fmt(cost)}/{abbr} · nilai koreksi Rp {fmt(cost * qtyNeeded)}</>}
        <br />• Tanpa tagihan
        {fullOpname
          ? <><br />• Dibuat sesi stok opname untuk produk ini · stok sistem = total hitungan fisik · produk <b>sudah opname</b></>
          : <> · produk {opnamed ? 'tetap tercatat sudah opname sebelumnya' : <>tetap <i>belum opname</i></>}</>}
      </div>

      {error && <p className="text-xs text-red-500">{error}</p>}

      <button
        onClick={handleSave}
        disabled={saving}
        className="w-full py-2.5 rounded-lg bg-[#121358] hover:bg-[#1a1c6e] disabled:opacity-40 text-white text-sm font-semibold transition"
      >
        {saving ? 'Menyimpan...' : (submitLabel ?? 'Simpan')}
      </button>
    </div>
  )
}
