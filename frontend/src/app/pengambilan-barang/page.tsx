'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase-browser'
import { useAuth } from '@/context/AuthContext'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faChevronRight, faPrint, faXmark } from '@fortawesome/free-solid-svg-icons'
import { localDateStr } from '@/lib/date'
import { toTitleCase } from '@/lib/utils'
import OwnStockForm, { rpcErrorText, type ProductStock, type Warehouse } from './OwnStockForm'
import BulkCloseModal from './BulkCloseModal'

// Transaction items sold while system stock was 0 (the uncovered qty is external_qty).
// Each is resolved by where the goods actually came from:
//  - "Toko lain": bought from another store via receive_external_stock (purchase + optional bill)
//  - "Gudang sendiri": the goods were in our own warehouse, system stock was wrong ->
//    resolve_external_own_stock (stock correction, no bill, optional stock opname)
// Old backlog can be closed in bulk as "gudang sendiri" (close_external_backlog).
type ExternalItem = {
  id: number
  product_id: number
  qty: number
  price_sold: number
  cogs: number
  external_qty: number
  external_purchasing_id: number | null
  transactions: { code: string; date: string } | null
  products: { name: string; base_price: number | null; unit_of_measurements: { abbreviation: string } | null } | null
  purchasing: {
    code: string
    total: number
    due_date: string | null
    suppliers: { name: string } | null
    purchasing_items: { product_id: number; qty: number; entered_qty: number | null; base_price: number; warehouse_id: number | null }[]
  } | null
}

type Supplier = { id: number; name: string }
type Tab = 'pending' | 'product' | 'done'
type Source = 'toko' | 'gudang'
type Payment = 'cash' | 'bon'
type DoneKind = 'toko' | 'gudang' | 'massal'

type FormState = {
  source: Source
  supplierId: number | ''
  supplierQuery: string
  totalQty: string
  unitCost: string
  warehouseId: number | ''
  payment: Payment
  dueDate: string
}

type ProductGroup = {
  productId: number
  name: string
  abbr: string
  basePrice: number | null
  items: ExternalItem[]
  totalQty: number
  firstDate: string
  lastDate: string
}

const fmt = (n: number) => Math.round(n).toLocaleString('id-ID')
const fmtQty = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 2 })
const plusDays = (days: number) => localDateStr(new Date(Date.now() + days * 24 * 60 * 60 * 1000))

const doneKindOf = (item: ExternalItem): DoneKind => {
  const code = item.purchasing?.code ?? ''
  if (code.startsWith('TUTUP-MASSAL-')) return 'massal'
  if (code.startsWith('KOREKSI-')) return 'gudang'
  return 'toko'
}

const DONE_LABEL: Record<DoneKind, { label: string; cls: string }> = {
  toko: { label: 'Toko lain', cls: 'bg-orange-100 text-orange-800' },
  gudang: { label: 'Gudang sendiri', cls: 'bg-indigo-100 text-[#121358]' },
  massal: { label: 'Tutup massal', cls: 'bg-gray-100 text-gray-700' },
}

export default function PengambilanBarangPage() {
  const supabase = createClient()
  const { appUser } = useAuth()
  const [items, setItems] = useState<ExternalItem[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [stocks, setStocks] = useState<Record<number, ProductStock[]>>({})
  const [opnamed, setOpnamed] = useState<Set<number>>(new Set())
  const [lastCosts, setLastCosts] = useState<Record<number, number>>({})
  const [fetching, setFetching] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('pending')
  const [forms, setForms] = useState<Record<number, FormState>>({})
  const [supplierDropdown, setSupplierDropdown] = useState<number | null>(null)
  const [savingId, setSavingId] = useState<number | null>(null)
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [printItem, setPrintItem] = useState<ExternalItem | null>(null)
  const [printing, setPrinting] = useState(false)
  const [printError, setPrintError] = useState<string | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const [productSearch, setProductSearch] = useState('')
  const [onlyWithStock, setOnlyWithStock] = useState(false)
  const [onlyNotOpnamed, setOnlyNotOpnamed] = useState(false)
  const [sheetProductId, setSheetProductId] = useState<number | null>(null)
  const [sheetChecked, setSheetChecked] = useState<Set<number>>(new Set())
  const [showBulk, setShowBulk] = useState(false)
  const [doneFilter, setDoneFilter] = useState<DoneKind | 'all'>('all')
  const [undoingId, setUndoingId] = useState<number | null>(null)

  const queryItems = () => supabase
    .from('transaction_items')
    .select('id, product_id, qty, price_sold, cogs, external_qty, external_purchasing_id, transactions(code, date), products(name, base_price, unit_of_measurements(abbreviation)), purchasing:external_purchasing_id(code, total, due_date, suppliers(name), purchasing_items(product_id, qty, entered_qty, base_price, warehouse_id))')
    .or('external_qty.gt.0,external_purchasing_id.not.is.null')
    .order('id', { ascending: false })

  // Recorded warehouse stock + opname status for the products still pending
  const loadProductInfo = async (rows: ExternalItem[]) => {
    const ids = Array.from(new Set(rows.filter(r => r.external_qty > 0).map(r => r.product_id)))
    if (ids.length === 0) { setStocks({}); setOpnamed(new Set()); setLastCosts({}); return }
    const [{ data: pw }, { data: op }] = await Promise.all([
      supabase.from('product_warehouse').select('product_id, warehouse_id, stock').in('product_id', ids),
      supabase.from('stock_opname_items').select('product_id, stock_opname_sessions!inner(status)')
        .eq('stock_opname_sessions.status', 'confirmed').in('product_id', ids),
    ])
    const map: Record<number, ProductStock[]> = {}
    for (const r of (pw ?? []) as { product_id: number; warehouse_id: number; stock: number }[]) {
      (map[r.product_id] ??= []).push({ warehouse_id: r.warehouse_id, stock: Number(r.stock) || 0 })
    }
    setStocks(map)
    setOpnamed(new Set(((op ?? []) as { product_id: number }[]).map(r => r.product_id)))

    // Products without modal biasa: fall back to their last purchase price
    const noPrice = Array.from(new Set(rows
      .filter(r => r.external_qty > 0 && !((r.products?.base_price ?? 0) > 0))
      .map(r => r.product_id)))
    if (noPrice.length === 0) { setLastCosts({}); return }
    const { data: pis } = await supabase.from('purchasing_items')
      .select('product_id, base_price')
      .in('product_id', noPrice)
      .gt('base_price', 0)
      .order('id', { ascending: false })
      .limit(5000)
    const costs: Record<number, number> = {}
    for (const r of (pis ?? []) as { product_id: number; base_price: number }[]) {
      if (costs[r.product_id] === undefined) costs[r.product_id] = Number(r.base_price)
    }
    setLastCosts(costs)
  }

  const applyItems = (data: unknown, error?: { message: string } | null) => {
    setLoadError(error?.message ?? null)
    const rows = ((data ?? []) as ExternalItem[])
      .sort((a, b) => (b.transactions?.date ?? '').localeCompare(a.transactions?.date ?? ''))
    setItems(rows)
    setFetching(false)
    loadProductInfo(rows)
  }

  const reload = async () => {
    const { data, error } = await queryItems()
    applyItems(data, error)
  }

  const showFlash = (msg: string) => {
    setFlash(msg)
    setTimeout(() => setFlash(null), 4000)
  }

  useEffect(() => {
    queryItems().then(({ data, error }: { data: unknown; error: { message: string } | null }) => applyItems(data, error))
    supabase.from('suppliers').select('id, name').order('name')
      .then(({ data }: { data: Supplier[] | null }) => setSuppliers(data ?? []))
    supabase.from('warehouses').select('id, name, code').eq('is_active', true).order('name')
      .then(({ data }: { data: Warehouse[] | null }) => setWarehouses(data ?? []))
  }, [])

  const pending = items.filter(i => i.external_qty > 0)
  const done = items.filter(i => i.external_qty <= 0 && i.external_purchasing_id !== null)
  const doneShown = doneFilter === 'all' ? done : done.filter(i => doneKindOf(i) === doneFilter)

  const groups: ProductGroup[] = Object.values(pending.reduce<Record<number, ProductGroup>>((acc, it) => {
    const g = acc[it.product_id] ??= {
      productId: it.product_id,
      name: it.products?.name ?? '-',
      abbr: it.products?.unit_of_measurements?.abbreviation ?? 'unit',
      basePrice: it.products?.base_price ?? null,
      items: [], totalQty: 0, firstDate: '9999', lastDate: '',
    }
    g.items.push(it)
    g.totalQty += it.external_qty
    const d = it.transactions?.date ?? ''
    if (d && d < g.firstDate) g.firstDate = d
    if (d > g.lastDate) g.lastDate = d
    return acc
  }, {})).sort((a, b) => b.items.length - a.items.length || b.totalQty - a.totalQty)

  const stockTotal = (productId: number) => (stocks[productId] ?? []).reduce((s, r) => s + r.stock, 0)
  const groupsShown = groups.filter(g =>
    (!productSearch.trim() || g.name.toLowerCase().includes(productSearch.trim().toLowerCase())) &&
    (!onlyWithStock || stockTotal(g.productId) > 0) &&
    (!onlyNotOpnamed || !opnamed.has(g.productId)))

  const sheetGroup = sheetProductId !== null ? groups.find(g => g.productId === sheetProductId) ?? null : null

  const openSheet = (g: ProductGroup) => {
    setSheetProductId(g.productId)
    setSheetChecked(new Set(g.items.map(i => i.id)))
  }

  const formFor = (item: ExternalItem): FormState => forms[item.id] ?? {
    source: stockTotal(item.product_id) > 0 ? 'gudang' : 'toko',
    supplierId: '',
    supplierQuery: '',
    totalQty: String(Math.ceil(item.external_qty)),
    unitCost: '',
    warehouseId: '',
    payment: 'cash',
    dueDate: plusDays(7),
  }

  const updateForm = (item: ExternalItem, patch: Partial<FormState>) => {
    setForms(prev => ({ ...prev, [item.id]: { ...formFor(item), ...patch } }))
    setErrors(prev => ({ ...prev, [item.id]: '' }))
  }

  const addSupplier = async (item: ExternalItem, name: string) => {
    const { data, error } = await supabase.from('suppliers').insert({ name: toTitleCase(name.trim()) }).select('id, name').single()
    if (error || !data) { setErrors(prev => ({ ...prev, [item.id]: error?.message ?? 'Gagal menambah toko.' })); return }
    setSuppliers(prev => [...prev, data as Supplier].sort((a, b) => a.name.localeCompare(b.name)))
    updateForm(item, { supplierId: (data as Supplier).id, supplierQuery: '' })
  }

  const handleSave = async (item: ExternalItem) => {
    const f = formFor(item)
    const total = Number(f.totalQty)
    const cost = parseFloat(f.unitCost)
    const leftover = total - item.external_qty
    const fail = (msg: string) => setErrors(prev => ({ ...prev, [item.id]: msg }))
    if (!f.supplierId) return fail('Pilih toko asal.')
    if (!Number.isInteger(total) || total < item.external_qty) return fail(`Total diambil minimal ${Math.ceil(item.external_qty)} dan harus bilangan bulat.`)
    if (!(cost > 0)) return fail('Isi harga modal.')
    if (leftover > 0 && !f.warehouseId) return fail('Pilih warehouse untuk sisa barang.')
    if (f.payment === 'bon' && !f.dueDate) return fail('Isi jatuh tempo tagihan.')

    setSavingId(item.id)
    const { error } = await supabase.rpc('receive_external_stock', {
      p_transaction_item_id: item.id,
      p_total_qty: total,
      p_unit_cost: cost,
      p_supplier_id: f.supplierId,
      p_warehouse_id: leftover > 0 ? f.warehouseId : null,
      p_due_date: f.payment === 'bon' ? f.dueDate : null,
      p_created_by: appUser?.id ?? null,
    })
    setSavingId(null)
    if (error) return fail(error.message)
    await reload()
  }

  const handleUndo = async (item: ExternalItem) => {
    if (!window.confirm(`Batalkan penyelesaian ${item.products?.name ?? 'item ini'}? Item akan kembali ke daftar belum diisi.`)) return
    setUndoingId(item.id)
    const { error } = await supabase.rpc('undo_external_resolution', { p_transaction_item_id: item.id })
    setUndoingId(null)
    if (error) { setErrors(prev => ({ ...prev, [item.id]: rpcErrorText(error.message) })); return }
    await reload()
    showFlash(`${item.products?.name ?? 'Item'} dikembalikan ke daftar belum diisi.`)
  }

  // Payload for print_jobs 'surat_jalan' — the thermal printer listeners
  // (printer-listener/listener.js, /api/print) render it.
  const suratJalanFor = (item: ExternalItem) => {
    const f = formFor(item)
    return {
      no: `SJ-${localDateStr().replace(/-/g, '')}-${item.id}`,
      date: localDateStr(),
      store: suppliers.find(s => s.id === f.supplierId)?.name ?? '',
      items: [{
        name: item.products?.name ?? '-',
        qty: Number(f.totalQty) || Math.ceil(item.external_qty),
        unit: item.products?.unit_of_measurements?.abbreviation ?? '',
      }],
    }
  }

  const openPrintPreview = (item: ExternalItem) => {
    if (!formFor(item).supplierId) {
      setErrors(prev => ({ ...prev, [item.id]: 'Pilih toko asal dulu sebelum cetak surat jalan.' }))
      return
    }
    setPrintError(null)
    setPrintItem(item)
  }

  const handlePrint = async () => {
    if (!printItem) return
    setPrinting(true)
    setPrintError(null)
    const { error } = await supabase.from('print_jobs').insert({
      type: 'surat_jalan',
      payload: suratJalanFor(printItem),
      created_by: appUser?.id ?? null,
    })
    setPrinting(false)
    if (error) { setPrintError(error.message); return }
    showFlash(`Surat jalan ${printItem.products?.name ?? ''} dikirim ke printer.`)
    setPrintItem(null)
  }

  const formatDate = (d: string) =>
    new Date(d + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
  const formatShort = (d: string) =>
    new Date(d + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })

  const whName = (id: number) => warehouses.find(w => w.id === id)?.name ?? `Gudang #${id}`

  const stockChips = (productId: number) => {
    const rows = (stocks[productId] ?? []).filter(r => r.stock > 0)
    return rows.length === 0
      ? <span className="px-2 py-1 rounded-lg bg-gray-100 text-gray-600">Stok gudang tercatat: 0</span>
      : rows.map(r => (
        <span key={r.warehouse_id} className="px-2 py-1 rounded-lg bg-indigo-50 text-[#121358] font-medium">
          {whName(r.warehouse_id)}: {fmtQty(r.stock)}
        </span>
      ))
  }

  const opnameBadge = (productId: number) => opnamed.has(productId)
    ? <span className="px-2 py-1 rounded-lg bg-green-100 text-green-800 font-medium">Sudah opname</span>
    : <span className="px-2 py-1 rounded-lg bg-gray-100 text-gray-600">Belum opname</span>

  const sj = printItem ? suratJalanFor(printItem) : null

  const tabs: [Tab, string, number][] = [
    ['pending', 'Per transaksi', pending.length],
    ['product', 'Per produk', groups.length],
    ['done', 'Sudah diisi', done.length],
  ]

  const sheetItems = sheetGroup ? sheetGroup.items.filter(i => sheetChecked.has(i.id)) : []

  return (
    <>
    <div className="min-h-screen bg-gray-50">
      <div className="px-4 pt-3 pb-10 max-w-2xl mx-auto space-y-4">

        <div>
          <h2 className="text-lg font-bold text-gray-800">Pengambilan Barang</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            Barang terjual saat stok sistem kosong. Pilih dari mana barangnya diambil — dari toko lain, atau ternyata
            ada di gudang sendiri — supaya stok dan laba tercatat benar.
          </p>
        </div>

        {flash && (
          <div className="p-3 rounded-xl bg-green-50 border border-green-200 text-green-700 text-sm">✓ {flash}</div>
        )}

        <div className="bg-white rounded-2xl shadow-sm p-1 flex gap-1">
          {tabs.map(([key, label, count]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`flex-1 text-xs sm:text-sm font-medium py-2 rounded-xl transition-colors flex items-center justify-center gap-1.5 ${
                tab === key ? 'bg-[#121358] text-white' : 'text-gray-500 hover:bg-gray-100'
              }`}
            >
              {label}
              {count > 0 && (
                <span className={`min-w-[18px] h-[18px] text-[10px] font-bold rounded-full flex items-center justify-center px-1 ${
                  key === 'pending' ? 'bg-red-500 text-white' : tab === key ? 'bg-white/20 text-white' : 'bg-gray-200 text-gray-600'
                }`}>
                  {count}
                </span>
              )}
            </button>
          ))}
        </div>

        {tab !== 'done' && pending.length > 0 && (
          <button
            onClick={() => setShowBulk(true)}
            className="w-full flex items-center justify-between gap-3 bg-orange-50 border border-orange-200 rounded-xl px-3 py-2.5 text-left text-xs text-orange-900"
          >
            <span>Ada item lama yang sudah tidak diingat sumbernya? <b>Tutup massal</b></span>
            <FontAwesomeIcon icon={faChevronRight} className="w-3 h-3 shrink-0" />
          </button>
        )}

        {fetching ? (
          <div className="text-center text-sm text-gray-400 py-10">Memuat data...</div>
        ) : loadError ? (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">⚠️ Gagal memuat data: {loadError}</div>
        ) : tab === 'product' ? (
          <div className="space-y-3">
            <input
              type="search"
              value={productSearch}
              onChange={e => setProductSearch(e.target.value)}
              placeholder="Cari produk, mis. paku, kuas, pipa..."
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#121358]"
            />
            <div className="flex flex-wrap gap-1.5">
              {([['stock', 'Stok gudang tercatat > 0', onlyWithStock, setOnlyWithStock], ['opname', 'Belum opname', onlyNotOpnamed, setOnlyNotOpnamed]] as const).map(([key, label, on, set]) => (
                <button key={key} aria-pressed={on} onClick={() => set(!on)}
                  className={`px-3 py-1.5 rounded-full text-xs border transition ${on ? 'bg-[#121358] text-white border-[#121358] font-semibold' : 'bg-white text-gray-600 border-gray-300'}`}>
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-gray-500">
              Produk dengan stok gudang tercatat kemungkinan besar diambil dari gudang sendiri. Urut dari yang paling sering kurang.
            </p>
            {groupsShown.length === 0 ? (
              <div className="text-center text-sm text-gray-400 py-10">Tidak ada produk yang cocok.</div>
            ) : groupsShown.map(g => (
              <div key={g.productId} className="bg-white rounded-xl shadow-sm p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-800">{g.name}</p>
                    <p className="text-xs text-gray-700 mt-0.5">Kurang <b>{fmtQty(g.totalQty)} {g.abbr}</b> dari {g.items.length} transaksi</p>
                    <p className="text-[11px] text-gray-400 mt-0.5">
                      {g.firstDate === g.lastDate ? formatDate(g.lastDate) : `${formatShort(g.firstDate)} – ${formatDate(g.lastDate)}`}
                      {g.basePrice ? ` · modal biasa Rp ${fmt(g.basePrice)}` : ' · belum ada modal biasa'}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {stockChips(g.productId)}
                  {opnameBadge(g.productId)}
                </div>
                <button
                  onClick={() => openSheet(g)}
                  className={`w-full py-2.5 rounded-lg text-sm font-semibold transition ${stockTotal(g.productId) > 0 ? 'bg-[#121358] hover:bg-[#1a1c6e] text-white' : 'border border-[#121358] text-[#121358] hover:bg-[#121358]/5'}`}
                >
                  Selesaikan {g.items.length} transaksi
                </button>
              </div>
            ))}
          </div>
        ) : tab === 'done' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {([['all', 'Semua'], ['toko', 'Toko lain'], ['gudang', 'Gudang sendiri'], ['massal', 'Tutup massal']] as [DoneKind | 'all', string][]).map(([key, label]) => (
                <button key={key} onClick={() => setDoneFilter(key)}
                  className={`px-3 py-1.5 rounded-full text-xs border transition ${doneFilter === key ? 'bg-[#121358] text-white border-[#121358] font-semibold' : 'bg-white text-gray-600 border-gray-300'}`}>
                  {label}
                </button>
              ))}
            </div>
            {doneShown.length === 0 ? (
              <div className="text-center text-sm text-gray-400 py-10">Belum ada yang dicatat.</div>
            ) : doneShown.map(item => {
              const abbr = item.products?.unit_of_measurements?.abbreviation ?? 'unit'
              const kind = doneKindOf(item)
              const profit = item.price_sold - item.cogs
              return (
                <div key={item.id} className="bg-white rounded-xl shadow-sm p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-800 truncate">{item.products?.name ?? '-'}</p>
                      <p className="text-[11px] text-gray-400 mt-0.5">
                        {item.transactions?.code ?? '-'} · {item.transactions?.date ? formatDate(item.transactions.date) : '-'}
                      </p>
                    </div>
                    <span className={`shrink-0 text-[10px] font-bold rounded-full px-2 py-0.5 ${DONE_LABEL[kind].cls}`}>{DONE_LABEL[kind].label}</span>
                  </div>
                  {kind === 'toko' ? (() => {
                    const pi = item.purchasing?.purchasing_items?.[0]
                    const taken = pi?.qty ?? 0
                    return (
                      <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 border-t border-gray-100 pt-2">
                        <p>Toko asal: <span className="font-semibold">{item.purchasing?.suppliers?.name ?? '-'}</span></p>
                        <p>Diambil: <span className="font-semibold">{taken} {abbr}</span></p>
                        <p>Modal: <span className="font-semibold">Rp {fmt(pi?.base_price ?? 0)}/{abbr}</span></p>
                        <p>Masuk stok: <span className="font-semibold">{Math.max(0, taken - item.qty)} {abbr}</span></p>
                        <p>Pembelian: <span className="font-semibold">{item.purchasing?.code ?? '-'}</span></p>
                        <p>
                          {item.purchasing?.due_date
                            ? <>Bon · jatuh tempo <span className="font-semibold">{formatDate(item.purchasing.due_date)}</span></>
                            : <>Cash</>}
                          {' '}· Rp {fmt(item.purchasing?.total ?? 0)}
                        </p>
                        <p className="col-span-2">
                          Laba item: <span className={`font-semibold ${profit < 0 ? 'text-red-500' : 'text-green-600'}`}>Rp {fmt(profit)}</span>
                        </p>
                      </div>
                    )
                  })() : (() => {
                    const pi = item.purchasing?.purchasing_items?.find(p => p.product_id === item.product_id)
                    return (
                      <div className="text-xs text-gray-600 border-t border-gray-100 pt-2 space-y-1">
                        <p>
                          {kind === 'massal' ? 'Dianggap dari gudang sendiri' : `Dari ${pi?.warehouse_id ? whName(pi.warehouse_id) : 'gudang sendiri'}`}
                          {' '}· HPP <span className="font-semibold">Rp {fmt(item.cogs)}</span> · tanpa tagihan
                        </p>
                        <p>Laba item: <span className={`font-semibold ${profit < 0 ? 'text-red-500' : 'text-green-600'}`}>Rp {fmt(profit)}</span></p>
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[11px] text-gray-400">Koreksi: {item.purchasing?.code ?? '-'}</p>
                          <button
                            onClick={() => handleUndo(item)}
                            disabled={undoingId === item.id}
                            className="text-[11px] font-semibold text-red-500 hover:text-red-600 disabled:opacity-40"
                          >
                            {undoingId === item.id ? 'Membatalkan...' : 'Batalkan'}
                          </button>
                        </div>
                        {errors[item.id] && <p className="text-xs text-red-500">{errors[item.id]}</p>}
                      </div>
                    )
                  })()}
                </div>
              )
            })}
          </div>
        ) : pending.length === 0 ? (
          <div className="text-center text-sm text-gray-400 py-10">Tidak ada barang yang menunggu diisi.</div>
        ) : (
          <div className="space-y-3">
            {pending.map(item => {
              const abbr = item.products?.unit_of_measurements?.abbreviation ?? 'unit'
              const f = formFor(item)
              return (
                <div key={item.id} className="bg-white rounded-xl shadow-sm p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-800 truncate">{item.products?.name ?? '-'}</p>
                      <p className="text-[11px] text-gray-400 mt-0.5">
                        {item.transactions?.code ?? '-'} · {item.transactions?.date ? formatDate(item.transactions.date) : '-'}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-[11px] text-gray-400">Harga jual</p>
                      <p className="text-sm font-bold text-[#121358]">Rp {fmt(item.price_sold)}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="px-2 py-1 rounded-lg bg-amber-50 text-amber-700 font-medium">
                      Kurang stok: {fmtQty(item.external_qty)} {abbr}
                      {item.qty !== item.external_qty && <span className="text-amber-500"> dari {fmtQty(item.qty)} {abbr} terjual</span>}
                    </span>
                    {stockChips(item.product_id)}
                    {opnameBadge(item.product_id)}
                  </div>

                  <fieldset>
                    <legend className="text-xs font-semibold text-gray-700 mb-2">Barang diambil dari mana?</legend>
                    <div className="grid grid-cols-2 gap-2">
                      {([
                        ['toko', 'Toko lain', 'Dibeli dari toko lain · bisa bon'],
                        ['gudang', 'Gudang sendiri', 'Barangnya ada, stok sistem salah'],
                      ] as [Source, string, string][]).map(([key, label, hint]) => (
                        <label key={key} className={`flex gap-2 items-start rounded-xl px-3 py-2 cursor-pointer transition ${
                          f.source === key ? 'border-2 border-[#121358] bg-[#EEF0FF]' : 'border border-gray-200 hover:bg-gray-50'
                        }`}>
                          <input
                            type="radio"
                            name={`src-${item.id}`}
                            checked={f.source === key}
                            onChange={() => updateForm(item, { source: key })}
                            className="mt-0.5 accent-[#121358]"
                          />
                          <span>
                            <span className={`block text-xs font-semibold ${f.source === key ? 'text-[#121358]' : 'text-gray-800'}`}>{label}</span>
                            <span className="block text-[10px] text-gray-500 mt-0.5 leading-snug">{hint}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  {f.source === 'gudang' ? (
                    <OwnStockForm
                      itemIds={[item.id]}
                      productName={item.products?.name ?? ''}
                      abbr={abbr}
                      basePrice={item.products?.base_price ?? null}
                      lastCost={lastCosts[item.product_id] ?? null}
                      qtyNeeded={item.external_qty}
                      warehouses={warehouses}
                      stocks={stocks[item.product_id] ?? []}
                      opnamed={opnamed.has(item.product_id)}
                      appUserId={appUser?.id ?? null}
                      onSaved={async () => { await reload(); showFlash(`${item.products?.name ?? 'Item'} dicatat dari gudang sendiri.`) }}
                    />
                  ) : (
                    <ExternalStoreForm
                      item={item}
                      abbr={abbr}
                      f={f}
                      suppliers={suppliers}
                      warehouses={warehouses}
                      supplierDropdown={supplierDropdown}
                      setSupplierDropdown={setSupplierDropdown}
                      updateForm={patch => updateForm(item, patch)}
                      addSupplier={name => addSupplier(item, name)}
                      onPrint={() => openPrintPreview(item)}
                      onSave={() => handleSave(item)}
                      saving={savingId === item.id}
                      error={errors[item.id]}
                    />
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>

    {/* Per produk: resolve several transactions of one product at once */}
    {sheetGroup && (
      <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center" onClick={() => setSheetProductId(null)}>
        <div className="bg-white w-full max-w-xl rounded-t-2xl sm:rounded-2xl shadow-xl overflow-y-auto p-4 space-y-3" style={{ maxHeight: '90vh' }} onClick={e => e.stopPropagation()}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-base font-bold text-gray-800">{sheetGroup.name}</p>
              <p className="text-xs text-gray-600 mt-0.5">Kurang {fmtQty(sheetGroup.totalQty)} {sheetGroup.abbr} dari {sheetGroup.items.length} transaksi</p>
            </div>
            <button aria-label="Tutup" onClick={() => setSheetProductId(null)} className="w-9 h-9 rounded-full bg-gray-100 text-gray-600 flex items-center justify-center shrink-0">
              <FontAwesomeIcon icon={faXmark} className="w-3.5 h-3.5" />
            </button>
          </div>

          <fieldset className="border border-gray-200 rounded-xl px-3 py-1">
            <legend className="text-[11px] font-semibold text-gray-500 px-1">Transaksi yang diselesaikan</legend>
            <div className="max-h-56 overflow-y-auto divide-y divide-gray-100">
              {sheetGroup.items.map(it => (
                <label key={it.id} className="flex items-center gap-2.5 py-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sheetChecked.has(it.id)}
                    onChange={e => setSheetChecked(prev => {
                      const next = new Set(prev)
                      if (e.target.checked) next.add(it.id); else next.delete(it.id)
                      return next
                    })}
                    className="w-4 h-4 accent-[#121358]"
                  />
                  <span className="flex-1 min-w-0 truncate">
                    {it.transactions?.code ?? '-'} · {it.transactions?.date ? formatShort(it.transactions.date) : '-'}
                  </span>
                  <b>{fmtQty(it.external_qty)}</b>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-[11px] text-gray-500 -mt-1">
            Hilangkan centang transaksi yang dibeli dari toko lain — selesaikan itu di tab Per transaksi.
          </p>

          {sheetItems.length === 0 ? (
            <p className="text-xs text-gray-400 text-center py-4">Centang minimal satu transaksi.</p>
          ) : (
            <OwnStockForm
              key={sheetItems.map(i => i.id).join(',')}
              itemIds={sheetItems.map(i => i.id)}
              productName={sheetGroup.name}
              abbr={sheetGroup.abbr}
              basePrice={sheetGroup.basePrice}
              lastCost={lastCosts[sheetGroup.productId] ?? null}
              qtyNeeded={sheetItems.reduce((s, i) => s + i.external_qty, 0)}
              warehouses={warehouses}
              stocks={stocks[sheetGroup.productId] ?? []}
              opnamed={opnamed.has(sheetGroup.productId)}
              appUserId={appUser?.id ?? null}
              submitLabel={`Selesaikan ${sheetItems.length} transaksi`}
              onSaved={async () => {
                const n = sheetItems.length
                setSheetProductId(null)
                await reload()
                showFlash(`${n} transaksi ${sheetGroup.name} dicatat dari gudang sendiri.`)
              }}
            />
          )}
        </div>
      </div>
    )}

    {showBulk && (
      <BulkCloseModal
        pending={pending.map(i => ({
          id: i.id,
          date: i.transactions?.date ?? '',
          name: i.products?.name ?? '-',
          qty: i.external_qty,
          basePrice: (i.products?.base_price ?? 0) > 0 ? i.products!.base_price : lastCosts[i.product_id] ?? null,
        }))}
        appUserId={appUser?.id ?? null}
        onClose={() => setShowBulk(false)}
        onDone={async (closed) => {
          setShowBulk(false)
          await reload()
          showFlash(`${closed} item lama ditutup sebagai gudang sendiri.`)
        }}
      />
    )}

    {/* Surat jalan preview — same receipt layout the thermal printer prints */}
    {printItem && sj && (
      <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center px-4" onClick={() => setPrintItem(null)}>
        <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl overflow-hidden" style={{ maxHeight: '85vh' }} onClick={e => e.stopPropagation()}>
          <div className="px-4 py-3 border-b border-gray-100">
            <p className="text-sm font-bold text-gray-800">Cetak Surat Jalan</p>
            <p className="text-[10px] text-gray-400 mt-0.5">Dicetak otomatis di printer thermal toko.</p>
          </div>
          <div className="overflow-y-auto px-4 py-3" style={{ maxHeight: 'calc(85vh - 120px)' }}>
            <div className="bg-white border border-dashed border-gray-300 rounded-xl px-3 py-3 font-mono text-[10px] text-gray-800 leading-relaxed">
              <p className="text-center">{'================================'}</p>
              <p className="text-center font-bold">TB. NURBETI</p>
              <p className="text-center">Jl. KS. Tubun No. 46</p>
              <p className="text-center">Tegal</p>
              <p className="text-center">HP Admin: 0815-4806-4220</p>
              <p className="text-center">{'================================'}</p>
              <p className="text-center font-bold">SURAT JALAN</p>
              <p>No. SJ&nbsp;&nbsp;: {sj.no}</p>
              <p>Tanggal : {new Date(sj.date + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
              <p>Toko&nbsp;&nbsp;&nbsp;&nbsp;: {sj.store}</p>
              <p>{'--------------------------------'}</p>
              <p className="whitespace-pre">{'Nama Barang                 Qty'}</p>
              <p>{'--------------------------------'}</p>
              {sj.items.map((it, i) => (
                <div key={i}>
                  <p className="font-semibold">{it.name}</p>
                  <p className="pl-2">{it.qty} {it.unit}</p>
                </div>
              ))}
              <p>{'--------------------------------'}</p>
              <p>&nbsp;</p>
              <p className="whitespace-pre">{'Pengambil         Toko Pemberi'}</p>
              <p>&nbsp;</p>
              <p>&nbsp;</p>
              <p className="whitespace-pre">{'(__________)      (__________)'}</p>
              <p>{'================================'}</p>
            </div>
            {printError && <p className="text-xs text-red-500 mt-2">{printError}</p>}
          </div>
          <div className="flex gap-2 px-4 py-3 border-t border-gray-100">
            <button onClick={() => setPrintItem(null)}
              className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-semibold text-gray-600 hover:bg-gray-50 transition">
              Batal
            </button>
            <button onClick={handlePrint} disabled={printing}
              className="flex-1 py-2.5 rounded-xl bg-[#121358] text-white text-sm font-semibold hover:bg-[#1a1c6e] disabled:opacity-40 transition">
              {printing ? 'Mengirim...' : 'Cetak'}
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  )
}

// "Toko lain": the original form — bought from another store via receive_external_stock.
function ExternalStoreForm({
  item, abbr, f, suppliers, warehouses, supplierDropdown, setSupplierDropdown,
  updateForm, addSupplier, onPrint, onSave, saving, error,
}: {
  item: ExternalItem
  abbr: string
  f: FormState
  suppliers: Supplier[]
  warehouses: Warehouse[]
  supplierDropdown: number | null
  setSupplierDropdown: (fn: number | null | ((d: number | null) => number | null)) => void
  updateForm: (patch: Partial<FormState>) => void
  addSupplier: (name: string) => void
  onPrint: () => void
  onSave: () => void
  saving: boolean
  error?: string
}) {
  const total = Number(f.totalQty) || 0
  const cost = parseFloat(f.unitCost) || 0
  const leftover = Math.max(0, total - item.external_qty)
  const selectedSupplier = suppliers.find(s => s.id === f.supplierId)
  const supplierMatches = suppliers.filter(s => s.name.toLowerCase().includes(f.supplierQuery.toLowerCase())).slice(0, 8)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        {item.products?.base_price ? (
          <span className="px-2 py-1 rounded-lg bg-gray-50 text-gray-500">
            Modal biasa: Rp {fmt(item.products.base_price)}/{abbr}
          </span>
        ) : null}
        <button
          onClick={onPrint}
          className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#121358]/30 text-[#121358] font-semibold hover:bg-[#121358]/5 transition"
        >
          <FontAwesomeIcon icon={faPrint} className="w-3 h-3" />
          Cetak Surat Jalan
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2 relative">
          <label className="block text-[11px] text-gray-500 mb-1">Toko asal <span className="text-red-500">*</span></label>
          {selectedSupplier ? (
            <div className="flex items-center justify-between border border-[#121358]/40 rounded-lg px-3 py-2 text-sm">
              <span className="font-medium text-gray-800">{selectedSupplier.name}</span>
              <button onClick={() => updateForm({ supplierId: '' })} className="text-xs text-gray-400 hover:text-red-500">Ganti</button>
            </div>
          ) : (
            <>
              <input
                type="text"
                value={f.supplierQuery}
                onChange={e => { updateForm({ supplierQuery: e.target.value }); setSupplierDropdown(item.id) }}
                onFocus={() => setSupplierDropdown(item.id)}
                onBlur={() => setTimeout(() => setSupplierDropdown(d => d === item.id ? null : d), 150)}
                placeholder="Cari toko / supplier..."
                autoComplete="off"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
              />
              {supplierDropdown === item.id && (
                <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-56 overflow-y-auto">
                  {supplierMatches.map(s => (
                    <button key={s.id} type="button"
                      onMouseDown={() => updateForm({ supplierId: s.id, supplierQuery: '' })}
                      className="w-full text-left px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">
                      {s.name}
                    </button>
                  ))}
                  {f.supplierQuery.trim() && !suppliers.some(s => s.name.toLowerCase() === f.supplierQuery.trim().toLowerCase()) && (
                    <button type="button"
                      onMouseDown={() => addSupplier(f.supplierQuery)}
                      className="w-full text-left px-3 py-2 text-sm font-semibold text-[#121358] hover:bg-gray-50 border-t border-gray-100">
                      + Tambah &quot;{toTitleCase(f.supplierQuery.trim())}&quot;
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        <div>
          <label className="block text-[11px] text-gray-500 mb-1">Total diambil ({abbr}) <span className="text-red-500">*</span></label>
          <input
            type="number"
            inputMode="numeric"
            min={Math.ceil(item.external_qty)}
            step="1"
            value={f.totalQty}
            onChange={e => updateForm({ totalQty: e.target.value })}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
          />
        </div>
        <div>
          <label className="block text-[11px] text-gray-500 mb-1">Harga modal per {abbr} <span className="text-red-500">*</span></label>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            value={f.unitCost}
            onChange={e => updateForm({ unitCost: e.target.value })}
            placeholder="0"
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
          />
        </div>
        {leftover > 0 && (
          <div className="col-span-2">
            <label className="block text-[11px] text-gray-500 mb-1">
              Warehouse untuk sisa {leftover} {abbr} <span className="text-red-500">*</span>
            </label>
            <select
              value={f.warehouseId}
              onChange={e => updateForm({ warehouseId: e.target.value ? Number(e.target.value) : '' })}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#121358]"
            >
              <option value="">Pilih warehouse...</option>
              {warehouses.map(w => (
                <option key={w.id} value={w.id}>{w.name} ({w.code})</option>
              ))}
            </select>
          </div>
        )}
        <div className="col-span-2">
          <label className="block text-[11px] text-gray-500 mb-1">Pembayaran ke toko asal</label>
          <div className="grid grid-cols-2 gap-1.5">
            {(['cash', 'bon'] as Payment[]).map(p => (
              <button key={p} type="button"
                onClick={() => updateForm({ payment: p })}
                className={`py-2 rounded-lg text-xs font-semibold border transition ${
                  f.payment === p ? 'bg-[#121358] text-white border-[#121358]' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                }`}>
                {p === 'cash' ? 'Cash (tanpa tagihan)' : 'Bon (masuk Tagihan Dagang)'}
              </button>
            ))}
          </div>
        </div>
        {f.payment === 'bon' && (
          <div className="col-span-2">
            <label className="block text-[11px] text-gray-500 mb-1">Jatuh tempo tagihan <span className="text-red-500">*</span></label>
            <input
              type="date"
              value={f.dueDate}
              onChange={e => updateForm({ dueDate: e.target.value })}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
            />
          </div>
        )}
      </div>

      {total > 0 && cost > 0 && (
        <div className="rounded-lg bg-gray-50 px-3 py-2 text-[11px] text-gray-600 space-y-0.5">
          <p>Total pembelian: <span className="font-semibold">Rp {fmt(total * cost)}</span> ({total} {abbr} × Rp {fmt(cost)})</p>
          <p>Untuk pelanggan: {item.external_qty} {abbr}{leftover > 0 && <> · Masuk stok: <span className="font-semibold">{leftover} {abbr}</span></>}</p>
          <p>{f.payment === 'bon' ? 'Masuk Tagihan Dagang' : 'Dibayar cash — tidak ada tagihan'}</p>
        </div>
      )}

      {error && <p className="text-xs text-red-500">{error}</p>}

      <button
        onClick={onSave}
        disabled={saving}
        className="w-full py-2.5 rounded-lg bg-[#121358] hover:bg-[#1a1c6e] disabled:opacity-40 text-white text-sm font-semibold transition"
      >
        {saving ? 'Menyimpan...' : 'Simpan'}
      </button>
    </div>
  )
}
