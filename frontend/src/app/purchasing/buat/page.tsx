'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase-browser'
import { useAuth } from '@/context/AuthContext'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPlus, faTrash } from '@fortawesome/free-solid-svg-icons'
import { useRouter } from 'next/navigation'
import { toTitleCase } from '@/lib/utils'
import type { PurchasingStatus } from '@/lib/purchasingStatus'
import { logActivity, USER_ACTIVITY } from '@/lib/userActivity'
import { localDateStr, nowWIB } from '@/lib/date'
import DiscountInput from '@/components/DiscountInput'
import { parseDiscount, discountOf, netPrice } from '@/lib/discount'
import { BANK_ACCOUNT_OPTIONS } from '@/lib/debtLoanOptions'

type Supplier = { id: number; name: string }
type Category = { id: number; name: string }
type Product = { id: number; name: string; categories: { name: string } | null; unit_of_measurement_id: number | null }
type ItemRow = { product_id: number | ''; query: string; qty: string; base_price: string; unit_id: number | ''; discount: string }
type PaymentMethod = 'tunai' | 'transfer' | 'tempo' | 'giro'

const PAYMENT_METHODS: { id: PaymentMethod; label: string; hint: string }[] = [
  { id: 'tunai', label: 'Tunai', hint: 'Lunas, dari kas toko' },
  { id: 'transfer', label: 'Transfer', hint: 'Lunas, lewat bank' },
  { id: 'tempo', label: 'Tempo', hint: 'Bayar nanti, jadi tagihan' },
  { id: 'giro', label: 'Giro', hint: 'Cek mundur ke supplier' },
]
type Warehouse = { id: number; name: string; code: string }
type UnitOfMeasurement = { id: number; name: string; abbreviation: string }
type UnitConversion = { product_id: number; unit_of_measurement_id: number; factor_to_base: number; context: 'purchase' | 'sale' | 'both' }
type AutocompleteState = { open: boolean; focused: number }

const emptyItem = (): ItemRow => ({ product_id: '', query: '', qty: '', base_price: '', unit_id: '', discount: '' })

// Row total after the (possibly stacked) supplier discount, in the unit the staff typed.
const lineGross = (r: ItemRow) => (parseFloat(r.qty) || 0) * (parseFloat(r.base_price) || 0)
const lineNet = (r: ItemRow) => netPrice(lineGross(r), discountOf(r.discount))

const fmt = (n: number) => n.toLocaleString('id-ID')

function generateCode(supplierName: string, date: string) {
  const d = date.replace(/-/g, '')
  const s = supplierName.toUpperCase().replace(/\s+/g, '').slice(0, 8)
  return `PUR-${s}-${d}`
}

export default function BuatPurchasingPage() {
  const supabase = createClient()
  const { appUser } = useAuth()
  const router = useRouter()

  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [unitOfMeasurements, setUnitOfMeasurements] = useState<UnitOfMeasurement[]>([])
  const [conversions, setConversions] = useState<UnitConversion[]>([])
  const [warehouseId, setWarehouseId] = useState<number | ''>('')
  // New product inline
  const [newProductIdx, setNewProductIdx] = useState<number | null>(null)
  const [newProductName, setNewProductName] = useState('')
  const [newProductCategoryId, setNewProductCategoryId] = useState<number | ''>('')
  const [newProductPrice, setNewProductPrice] = useState('')
  const [addingProduct, setAddingProduct] = useState(false)
  // Inline "add unit" (e.g. 1 Dus = 12 Biji) for a product row
  const [unitFormIdx, setUnitFormIdx] = useState<number | null>(null)
  const [unitFormBaseId, setUnitFormBaseId] = useState<number | ''>('')
  const [unitFormAltId, setUnitFormAltId] = useState<number | ''>('')
  const [unitFormFactor, setUnitFormFactor] = useState('')
  const [unitFormSaving, setUnitFormSaving] = useState(false)
  const [unitFormError, setUnitFormError] = useState<string | null>(null)
  const [supplierId, setSupplierId] = useState<number | ''>('')
  const [date, setDate] = useState(localDateStr())
  const [notes, setNotes] = useState('')
  const [jatuhTempo, setJatuhTempo] = useState('')
  const [items, setItems] = useState<ItemRow[]>([emptyItem()])
  const [autocomplete, setAutocomplete] = useState<AutocompleteState[]>([{ open: false, focused: -1 }])
  const [transformationPhase, setTransformationPhase] = useState(false)
  const [barangReady, setBarangReady] = useState<boolean | null>(false)
  // Payment — only asked when the goods are already in the store ("Ya, sudah")
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | ''>('')
  const [paymentDate, setPaymentDate] = useState('')
  const [paymentAccount, setPaymentAccount] = useState<string>(BANK_ACCOUNT_OPTIONS[0])
  const [paymentRef, setPaymentRef] = useState('')
  const [giroNo, setGiroNo] = useState('')
  const [giroDate, setGiroDate] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  // Duplicate detection
  const [dupModal, setDupModal] = useState<{
    purchasing: { id: number; code: string; date: string; total: number; due_date: string | null; suppliers: { name: string } | null }
    items: { id: number; qty: number; base_price: number; products: { name: string } | null }[]
  } | null>(null)
  const [skipDupCheck, setSkipDupCheck] = useState(false)

  // New supplier inline
  const [newSupplierName, setNewSupplierName] = useState('')
  const [addingSupplier, setAddingSupplier] = useState(false)
  const [showNewSupplier, setShowNewSupplier] = useState(false)
  // Supplier autocomplete
  const [supplierQuery, setSupplierQuery] = useState('')
  const [supplierDropdown, setSupplierDropdown] = useState(false)

  useEffect(() => {
    if (skipDupCheck) {
      const syntheticEvent = { preventDefault: () => {} } as React.FormEvent
      handleSubmit(syntheticEvent)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skipDupCheck])

  useEffect(() => {
    supabase.from('suppliers').select('id, name').order('name')
      .then(({ data }: { data: Supplier[] | null }) => setSuppliers(data ?? []))
    supabase.from('categories').select('id, name').order('name')
      .then(({ data }: { data: Category[] | null }) => setCategories(data ?? []))
    supabase.from('warehouses').select('id, name, code').eq('is_active', true).order('name')
      .then(({ data }: { data: Warehouse[] | null }) => setWarehouses(data ?? []))
    supabase.from('unit_of_measurements').select('id, name, abbreviation').order('name')
      .then(({ data }: { data: UnitOfMeasurement[] | null }) => setUnitOfMeasurements(data ?? []))
    supabase.from('product_unit_conversions').select('product_id, unit_of_measurement_id, factor_to_base, context')
      .then(({ data }: { data: UnitConversion[] | null }) => setConversions(data ?? []))
    // Chunked fetch to bypass Supabase's 1000-row default limit
    ;(async () => {
      const chunkSize = 1000
      let from = 0
      let all: Product[] = []
      while (true) {
        const { data, error } = await supabase
          .from('products')
          .select('id, name, categories(name), unit_of_measurement_id')
          .eq('is_deleted', false)
          .order('name')
          .range(from, from + chunkSize - 1)
        if (error || !data || data.length === 0) break
        all = [...all, ...(data as Product[])]
        if (data.length < chunkSize) break
        from += chunkSize
      }
      setProducts(all)
    })()
  }, [])

  // Unit options for a product: base unit (factor 1) + every conversion, one per unit
  // (purchase/both rows preferred over sale-only when the same unit appears twice)
  const unitOptionsFor = (productId: number | ''): { id: number; label: string; factor: number }[] => {
    if (!productId) return []
    const product = products.find(p => p.id === productId)
    const options: { id: number; label: string; factor: number }[] = []
    if (product?.unit_of_measurement_id) {
      const base = unitOfMeasurements.find(u => u.id === product.unit_of_measurement_id)
      if (base) options.push({ id: base.id, label: `${base.name} (${base.abbreviation})`, factor: 1 })
    }
    const productConversions = conversions
      .filter(c => c.product_id === productId)
      .sort((a, b) => Number(a.context === 'sale') - Number(b.context === 'sale'))
    for (const c of productConversions) {
      if (options.some(o => o.id === c.unit_of_measurement_id)) continue
      const u = unitOfMeasurements.find(u => u.id === c.unit_of_measurement_id)
      if (u) options.push({ id: u.id, label: `${u.name} (${u.abbreviation})`, factor: c.factor_to_base })
    }
    return options
  }

  const factorFor = (row: ItemRow): number => {
    if (!row.unit_id) return 1
    const opts = unitOptionsFor(row.product_id)
    return opts.find(o => o.id === row.unit_id)?.factor ?? 1
  }

  // Base-unit qty actually persisted to purchasing_items/stock_batches
  const baseQty = (row: ItemRow): number => (parseFloat(row.qty) || 0) * factorFor(row)

  const updateItem = (i: number, field: keyof ItemRow, value: string | number) => {
    setItems(prev => prev.map((row, idx) => idx === i ? { ...row, [field]: value } : row))
  }

  const addItem = () => {
    setItems(prev => [...prev, emptyItem()])
    setAutocomplete(prev => [...prev, { open: false, focused: -1 }])
  }
  const removeItem = (i: number) => {
    setItems(prev => prev.filter((_, idx) => idx !== i))
    setAutocomplete(prev => prev.filter((_, idx) => idx !== i))
    setUnitFormIdx(null)
  }

  const selectProduct = (i: number, product: Product) => {
    setItems(prev => prev.map((row, idx) => idx === i
      ? { ...row, product_id: product.id, query: product.name, unit_id: product.unit_of_measurement_id ?? '' }
      : row
    ))
    setAutocomplete(prev => prev.map((s, idx) => idx === i ? { open: false, focused: -1 } : s))
  }

  const filteredProducts = (query: string) =>
    query.trim() === ''
      ? products
      : products.filter(p =>
          p.name.toLowerCase().includes(query.toLowerCase()) ||
          (p.categories?.name ?? '').toLowerCase().includes(query.toLowerCase())
        )

  const handleAddNewProduct = async (i: number) => {
    const name = items[i]?.query?.trim()
    if (!name) return
    setAddingProduct(true)
    const { data, error } = await supabase.from('products').insert({
      name: toTitleCase(name),
      category_id: newProductCategoryId || null,
      base_price: 0,
      price: parseFloat(newProductPrice) || 0,
    }).select('id, name, categories(name)').single()
    setAddingProduct(false)
    if (error || !data) return
    const newProduct = data as Product
    setProducts(prev => [...prev, newProduct].sort((a, b) => a.name.localeCompare(b.name)))
    selectProduct(i, newProduct)
    setNewProductIdx(null)
    setNewProductName('')
    setNewProductCategoryId('')
    setNewProductPrice('')
  }

  const openUnitForm = (i: number) => {
    const product = products.find(p => p.id === items[i]?.product_id)
    setUnitFormIdx(i)
    setUnitFormBaseId(product?.unit_of_measurement_id ?? '')
    setUnitFormAltId('')
    setUnitFormFactor('')
    setUnitFormError(null)
  }

  // Saves the product's base unit (when it has none yet) + a purchase conversion,
  // then switches the row to the new unit so qty can be entered in it right away.
  const handleAddUnit = async (i: number) => {
    const product = products.find(p => p.id === items[i]?.product_id)
    if (!product) return
    const factor = parseFloat(unitFormFactor)
    if (!unitFormBaseId) { setUnitFormError('Pilih satuan dasar (satuan jual terkecil).'); return }
    if (!unitFormAltId) { setUnitFormError('Pilih satuan beli.'); return }
    if (unitFormAltId === unitFormBaseId) { setUnitFormError('Satuan beli harus berbeda dari satuan dasar.'); return }
    if (!(factor > 0) || !Number.isInteger(factor)) { setUnitFormError('Isi berapa satuan dasar per satuan beli (bilangan bulat).'); return }
    if (unitOptionsFor(product.id).some(o => o.id === unitFormAltId)) { setUnitFormError('Satuan ini sudah ada untuk produk ini.'); return }

    setUnitFormSaving(true)
    setUnitFormError(null)
    if (!product.unit_of_measurement_id) {
      const { error: baseErr } = await supabase.from('products')
        .update({ unit_of_measurement_id: unitFormBaseId }).eq('id', product.id)
      if (baseErr) { setUnitFormSaving(false); setUnitFormError(baseErr.message); return }
    }
    const newConv: UnitConversion = { product_id: product.id, unit_of_measurement_id: unitFormAltId, factor_to_base: factor, context: 'purchase' }
    const { error: convErr } = await supabase.from('product_unit_conversions').insert({ ...newConv, price_override: null })
    setUnitFormSaving(false)
    if (convErr) { setUnitFormError(convErr.message); return }

    setProducts(prev => prev.map(p => p.id === product.id ? { ...p, unit_of_measurement_id: unitFormBaseId } : p))
    setConversions(prev => [...prev, newConv])
    updateItem(i, 'unit_id', unitFormAltId)
    setUnitFormIdx(null)
  }

  const handleAddSupplier = async () => {
    if (!newSupplierName.trim()) return
    setAddingSupplier(true)
    const { data, error } = await supabase.from('suppliers')
      .insert({ name: toTitleCase(newSupplierName.trim()) })
      .select('id, name').single()
    setAddingSupplier(false)
    if (error) { setError(error.message); return }
    setSuppliers(prev => [...prev, data].sort((a, b) => a.name.localeCompare(b.name)))
    setSupplierId(data.id)
    setNewSupplierName('')
    setShowNewSupplier(false)
  }

  const selectedSupplier = suppliers.find(s => s.id === supplierId)
  const previewCode = selectedSupplier
    ? `PUR-${selectedSupplier.name.toUpperCase().replace(/\s+/g, '').slice(0, 8)}-N-${date.replace(/-/g, '')}`
    : 'PUR-...'

  // Calculate period from date → jatuhTempo
  const calcPeriod = (): { weeks: number; months: number } | null => {
    if (!date || !jatuhTempo) return null
    const start = new Date(date)
    const end = new Date(jatuhTempo)
    if (end <= start) return null
    const diffMs = end.getTime() - start.getTime()
    const weeks = Math.round(diffMs / (1000 * 60 * 60 * 24 * 7))
    const months = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth())
    return { weeks, months }
  }
  const periodCalc = calcPeriod()
  const periodWeeks = periodCalc?.weeks ?? 0

  // Default flow: record a Delivery Order (date + supplier + products/qty only, no price yet).
  // Price is filled in later by whoever confirms receipt ("Barang Diterima").
  const isDeliveryOrderMode = !transformationPhase && barangReady === false
  // Goods already in the store: price, discount and how it was paid are known now.
  const isPaymentMode = !transformationPhase && barangReady === true

  const validItems = items.filter(r => r.product_id && r.qty && (isDeliveryOrderMode || r.base_price))
  // "Harga Beli" is entered per the unit the staff picked (e.g. per Dus), matching
  // how a supplier invoice states it — so total cost is just displayQty × displayPrice,
  // minus the row's discount. Only when persisting to purchasing_items/stock_batches
  // (always per base unit) does the price get divided by the conversion factor.
  const grossTotal = validItems.reduce((sum, r) => sum + lineGross(r), 0)
  const total = validItems.reduce((sum, r) => sum + lineNet(r), 0)
  const discountTotal = grossTotal - total

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSuccess(null)

    if (!supplierId) { setError('Pilih supplier terlebih dahulu.'); return }
    if (validItems.length === 0) { setError('Isi minimal satu produk.'); return }

    // Unit conversion must land on a whole number of base units (purchasing_items.qty is integer)
    const fractionalRow = validItems.find(r => {
      const bq = baseQty(r)
      return Math.abs(bq - Math.round(bq)) > 1e-6
    })
    if (fractionalRow) {
      const p = products.find(pr => pr.id === fractionalRow.product_id)
      setError(`Qty ${p?.name ?? 'produk'} menghasilkan pecahan (${baseQty(fractionalRow)}) setelah dikonversi ke unit dasar. Ubah qty atau unit-nya.`)
      return
    }

    if (!isDeliveryOrderMode) {
      const badDiscount = validItems.find(r => parseDiscount(r.discount) === null)
      if (badDiscount) {
        const p = products.find(pr => pr.id === badDiscount.product_id)
        setError(`Diskon ${p?.name ?? 'produk'} tidak valid. Tulis angka 0–100, pisahkan dengan + untuk diskon bertingkat (mis. 15+3).`)
        return
      }
    }

    if (isPaymentMode) {
      if (!paymentMethod) { setError('Pilih metode pembayaran.'); return }
      if (paymentMethod === 'tempo' && !jatuhTempo) { setError('Isi tanggal Jatuh Tempo.'); return }
      if (paymentMethod === 'giro' && (!giroNo.trim() || !giroDate)) { setError('Isi No. Giro dan Tanggal cair.'); return }
    }

    const totalValue = Math.round(validItems.reduce((sum, r) => sum + lineNet(r), 0) * 100) / 100

    // Check for duplicate (skip if user confirmed, or in Delivery Order mode where total is always 0)
    if (!skipDupCheck && !isDeliveryOrderMode) {
      let dupQuery = supabase
        .from('purchasing')
        .select('id, code, date, total, due_date, suppliers(name)')
        .eq('supplier_id', Number(supplierId))
        .eq('date', date)
        .eq('total', totalValue)
      const dupDue = (!isPaymentMode || paymentMethod === 'tempo') ? jatuhTempo : ''
      if (dupDue) dupQuery = dupQuery.eq('due_date', dupDue)
      else dupQuery = dupQuery.is('due_date', null)

      const { data: dupData } = await dupQuery.limit(1).single()
      if (dupData) {
        const { data: dupItems } = await supabase
          .from('purchasing_items')
          .select('id, qty, base_price, products(name)')
          .eq('purchasing_id', (dupData as { id: number }).id)
        setDupModal({
          purchasing: dupData as { id: number; code: string; date: string; total: number; due_date: string | null; suppliers: { name: string } | null },
          items: (dupItems ?? []) as { id: number; qty: number; base_price: number; products: { name: string } | null }[]
        })
        return
      }
    }

    setSkipDupCheck(false)
    setSubmitting(true)

    // Generate unique code with increment: PUR-SUPPLIER-1-DATE, 2, 3...
    const d = date.replace(/-/g, '')
    const s = selectedSupplier!.name.toUpperCase().replace(/\s+/g, '').slice(0, 8)
    let code = ''
    let increment = 1
    while (true) {
      code = `PUR-${s}-${increment}-${d}`
      const { data: existing } = await supabase
        .from('purchasing').select('id').eq('code', code).limit(1).single()
      if (!existing) break
      increment++
    }

    // 1. Insert purchasing header

    const status: PurchasingStatus = transformationPhase ? 'init' : barangReady ? 'completed' : 'created'

    // A due date only creates bills when paying later: either the transformation
    // override, or "Ya, sudah" with Tempo chosen.
    const effectiveDue = (!isPaymentMode || paymentMethod === 'tempo') ? jatuhTempo : ''
    const dueTolerance = effectiveDue
      ? localDateStr(new Date(new Date(effectiveDue).getTime() + 21 * 24 * 60 * 60 * 1000))
      : null
    const paidNow = isPaymentMode && (paymentMethod === 'tunai' || paymentMethod === 'transfer')
    const payDate = paymentDate || date

    const header = { code, supplier_id: supplierId, date, notes: notes.trim() || null, total: totalValue, created_by: appUser?.id, status, due_date: effectiveDue || null, due_tolerance: dueTolerance }
    const paymentCols = isPaymentMode ? {
      payment_method: paymentMethod,
      payment_account: paymentMethod === 'transfer' || paymentMethod === 'giro' ? paymentAccount : null,
      payment_ref: paymentMethod === 'transfer' ? (paymentRef.trim() || null) : paymentMethod === 'giro' ? giroNo.trim() : null,
      payment_date: paidNow ? payDate : paymentMethod === 'giro' ? giroDate : null,
    } : {}

    let paymentColsSaved = true
    let { data: pur, error: purErr } = await supabase.from('purchasing')
      .insert({ ...header, ...paymentCols }).select('id').single()
    // Migration 20261223000003 not applied yet: save without the payment columns
    // so the purchase itself isn't blocked; outflow/giro/bills below still record it.
    if (purErr && isPaymentMode && /payment_|schema cache|column/i.test(purErr.message)) {
      paymentColsSaved = false
      ;({ data: pur, error: purErr } = await supabase.from('purchasing').insert(header).select('id').single())
    }

    if (purErr || !pur) { setError(purErr?.message ?? 'Gagal menyimpan.'); setSubmitting(false); return }

    // 2. Insert purchasing_items
    const purItems = validItems.map(r => {
      // Convert the per-selected-unit price down to per-base-unit for storage,
      // since stock_batches.base_price (and later COGS) always operate in base units.
      const grossBase = (parseFloat(r.base_price) || 0) / factorFor(r)
      const disc = Math.round(discountOf(r.discount) * 100) / 100
      return {
      purchasing_id: pur.id,
      product_id: Number(r.product_id),
      qty: Math.round(baseQty(r)),
      // Net (after discount) cost flows into stock/COGS; gross + percent kept for audit,
      // same columns the Order "Barang Diterima" step fills.
      base_price: netPrice(grossBase, disc),
      gross_base_price: disc > 0 ? grossBase : null,
      discount_percent: disc,
      // Keep the originally-selected unit + qty so a later Delivery Order
      // receive step can show/re-enter amounts in the same unit as the
      // supplier's invoice instead of only the converted base-unit number.
      unit_of_measurement_id: r.unit_id || null,
      entered_qty: parseFloat(r.qty) || null,
    }})

    const { data: insertedItems, error: itemsErr } = await supabase
      .from('purchasing_items').insert(purItems).select('id, product_id, qty, base_price')

    if (itemsErr || !insertedItems) { setError(itemsErr?.message ?? 'Gagal menyimpan items.'); setSubmitting(false); return }

    // 3. Insert stock_batches only when toggle OFF and barang ready = Yes
    if (!transformationPhase && barangReady) {
      const batches = insertedItems.map((item: { id: number; product_id: number; qty: number; base_price: number }) => ({
        purchasing_item_id: item.id,
        product_id: item.product_id,
        qty_remaining: item.qty,
        base_price: item.base_price,
        received_at: date,
        is_available: true,
      }))

      const { error: batchErr } = await supabase.from('stock_batches').insert(batches)
      if (batchErr) { setError(batchErr.message); setSubmitting(false); return }

      // Update products.base_price with latest purchase price
      for (const item of insertedItems as { id: number; product_id: number; qty: number; base_price: number }[]) {
        if (item.base_price > 0) {
          await supabase.from('products')
            .update({ base_price: item.base_price, updated_at: nowWIB() })
            .eq('id', item.product_id)
        }
      }

      // Increment product_warehouse.stock for selected warehouse
      if (warehouseId) {
        for (const item of insertedItems as { id: number; product_id: number; qty: number; base_price: number }[]) {
          await supabase.rpc('add_to_warehouse_stock', {
            p_product_id: item.product_id,
            p_warehouse_id: Number(warehouseId),
            p_qty: item.qty,
          })
        }
      }
    }

    // 4. Generate bills if period > 0 (period = weeks), extended by 3 weeks via due_tolerance
    const periodVal = effectiveDue ? periodWeeks : 0
    if (periodVal > 0 && effectiveDue && dueTolerance) {
      const totalBills = periodVal + 3
      const installment = Math.floor(totalValue / totalBills)
      const purchaseDate = new Date(date)
      const finalMonth = new Date(dueTolerance).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
      const bills = Array.from({ length: totalBills }, (_, i) => {
        const installmentDue = new Date(purchaseDate)
        installmentDue.setDate(installmentDue.getDate() + (i + 1) * 7)
        const isLast = i === totalBills - 1
        return {
          purchasing_id: pur.id,
          supplier_id: Number(supplierId),
          due_date: dueTolerance,
          installment_due_date: localDateStr(installmentDue),
          month: finalMonth,
          // last bill absorbs rounding remainder
          installment: isLast ? totalValue - installment * (totalBills - 1) : installment,
          paid_amount: 0,
          bill_no: `BILL-${code}-${i + 1}/${totalBills}`,
        }
      })

      const { error: billErr } = await supabase.from('bills').insert(bills)
      if (billErr) { setError(billErr.message); setSubmitting(false); return }
    }

    // 5. Payment record for "Ya, sudah"
    if (paidNow && totalValue > 0) {
      // Paid on the spot: one purchasing outflow row (shows under Laporan Pengeluaran › Purchasing
      // and Arus Keuangan; purchasing_id keeps it out of the daily cash-drawer list).
      const { error: outErr } = await supabase.from('outflow').insert({
        date: payDate,
        category: paymentMethod === 'tunai' ? 'Pembelian · Tunai' : `Pembelian · Transfer ${paymentAccount}`,
        amount: totalValue,
        description: `${code} · ${selectedSupplier!.name}${paymentMethod === 'transfer' && paymentRef.trim() ? ` · Ref ${paymentRef.trim()}` : ''}`,
        purchasing_id: pur.id,
        paid_by: appUser?.id ?? null,
      })
      if (outErr) { setError(`Purchasing tersimpan, tapi pembayaran gagal dicatat: ${outErr.message}`); setSubmitting(false); return }
    }
    if (isPaymentMode && paymentMethod === 'giro') {
      // Same shape the Tagihan Giro page creates: one debt_loan + one installment due on the clearing date.
      const { data: giro, error: giroErr } = await supabase.from('debt_loan').insert({
        bank_account: paymentAccount, debt_type: 'Giro', date,
        debt_amount: totalValue, installment_type: 'monthly', installment_amount: totalValue,
        due_date: giroDate, period: null, supplier_id: Number(supplierId),
      }).select('id').single()
      if (giroErr || !giro) { setError(`Purchasing tersimpan, tapi giro gagal dicatat: ${giroErr?.message ?? ''}`); setSubmitting(false); return }
      const { error: detErr } = await supabase.from('debt_loan_detail').insert({
        debt_loan_id: giro.id, code: giroNo.trim(), date, due_date: giroDate,
        installment_amount: totalValue, installment_due_date: giroDate, is_paid: false,
      })
      if (detErr) { setError(`Purchasing tersimpan, tapi giro gagal dicatat: ${detErr.message}`); setSubmitting(false); return }
      if (paymentColsSaved) await supabase.from('purchasing').update({ debt_loan_id: giro.id }).eq('id', pur.id)
    }

    setSubmitting(false)
    if (isDeliveryOrderMode) {
      setSuccess(`Delivery Order ${code} berhasil disimpan. Menunggu barang diterima.`)
      await logActivity(supabase, appUser?.id,
        USER_ACTIVITY.CREATE_DELIVERY_ORDER(appUser?.name ?? 'User', selectedSupplier!.name))
    } else {
      const payNote = !isPaymentMode ? ''
        : paymentMethod === 'giro' ? ' Giro dicatat di Tagihan Giro.'
        : paidNow ? ' Pembayaran dicatat lunas.' : ''
      const migNote = paymentColsSaved ? '' : ' (Metode pembayaran belum tersimpan di purchasing — jalankan migration 20261223000003.)'
      setSuccess(`Purchasing ${code} berhasil disimpan.${periodVal > 0 ? ` ${periodVal + 3} tagihan dibuat.` : ''}${payNote}${migNote}`)
      await logActivity(supabase, appUser?.id,
        USER_ACTIVITY.ADD_NEW_PURCHASING(appUser?.name ?? 'User', selectedSupplier!.name, totalValue))
    }
    setSupplierId('')
    setNotes('')
    setJatuhTempo('')
    setItems([emptyItem()])
    setWarehouseId('')
    setPaymentMethod('')
    setPaymentDate('')
    setPaymentRef('')
    setGiroNo('')
    setGiroDate('')
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="px-4 pt-3 pb-10 max-w-xl mx-auto space-y-4">
        <button onClick={() => router.back()} className="flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-[#121358] transition">
          ‹ Kembali ke Riwayat Purchasing
        </button>

        <div>
          <h2 className="text-lg font-bold text-gray-800">{isDeliveryOrderMode ? 'Buat Delivery Order' : 'Buat Purchasing'}</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            {isDeliveryOrderMode
              ? 'Catat pesanan ke supplier. Harga diisi nanti saat barang diterima.'
              : 'Catat pembelian stok dari supplier.'}
          </p>
        </div>

        {success && (
          <div className="p-3 rounded-xl bg-green-50 border border-green-200 text-green-700 text-sm">✅ {success}</div>
        )}
        {error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">⚠️ {error}</div>
        )}

        {/* Transformation Phase Toggle */}
        <div className="rounded-xl border-2 overflow-hidden" style={{ backgroundColor: '#B5BAFF', borderColor: '#9FA1FF' }}>
          <div className="p-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-[#121358]">
                Transformation Phase (Override)
              </p>
              <p className="text-xs mt-0.5 text-[#121358]/70">
                {transformationPhase
                  ? 'ON — hanya mencatat tagihan langsung, tanpa Delivery Order.'
                  : 'OFF — alur normal: buat Delivery Order, atau tandai barang sudah ready untuk update stok langsung.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => { setTransformationPhase(v => !v); setBarangReady(null) }}
              className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${transformationPhase ? '' : 'bg-gray-300'}`}
              style={transformationPhase ? { backgroundColor: '#AEE2FF' } : {}}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${transformationPhase ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
          </div>

          {!transformationPhase && (
            <div className="px-3 pb-3 pt-2 border-t border-[#9FA1FF]/30 space-y-3">
              <div>
                <p className="text-xs font-semibold text-[#121358] mb-2">Apakah barang sudah ready di toko?</p>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setBarangReady(true)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition ${barangReady === true ? 'bg-[#121358] text-white' : 'bg-white/60 text-[#121358] hover:bg-white/80'}`}>
                    Ya, sudah
                  </button>
                  <button type="button" onClick={() => setBarangReady(false)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition ${barangReady === false ? 'bg-[#121358] text-white' : 'bg-white/60 text-[#121358] hover:bg-white/80'}`}>
                    Belum (Delivery Order)
                  </button>
                </div>
              </div>
              {barangReady === true && (
                <div>
                  <p className="text-xs font-semibold text-[#121358] mb-1.5">Simpan ke warehouse mana?</p>
                  <select
                    value={warehouseId}
                    onChange={e => setWarehouseId(e.target.value ? Number(e.target.value) : '')}
                    className="w-full border border-[#9FA1FF] rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#121358]"
                  >
                    <option value="">-- Pilih Warehouse --</option>
                    {warehouses.map(w => (
                      <option key={w.id} value={w.id}>{w.name} ({w.code})</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">

          {/* Header card */}
          <div className="bg-white rounded-xl shadow-sm p-4 space-y-3">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Info Purchasing</p>

            {/* Supplier */}
            <div className="relative">
              <label className="block text-xs text-gray-500 mb-1">Supplier <span className="text-red-500">*</span></label>
              <input
                type="text"
                value={supplierQuery}
                onChange={e => { setSupplierQuery(e.target.value); setSupplierId(''); setSupplierDropdown(true) }}
                onFocus={() => setSupplierDropdown(true)}
                onBlur={() => setTimeout(() => setSupplierDropdown(false), 150)}
                placeholder="Cari supplier..."
                autoComplete="off"
                className={`w-full border rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358] ${supplierId ? 'border-[#121358]/40 bg-[#121358]/5' : 'border-gray-300'}`}
              />
              {supplierDropdown && (
                <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto">
                  {suppliers
                    .filter(s => s.name.toLowerCase().includes(supplierQuery.toLowerCase()))
                    .map(s => (
                      <button key={s.id} type="button"
                        onMouseDown={() => { setSupplierId(s.id); setSupplierQuery(s.name); setSupplierDropdown(false) }}
                        className={`w-full text-left px-4 py-2.5 text-sm transition ${supplierId === s.id ? 'bg-[#121358] text-white' : 'text-gray-700 hover:bg-gray-50'}`}>
                        {s.name}
                      </button>
                    ))}
                  {supplierQuery.trim() && !suppliers.some(s => s.name.toLowerCase() === supplierQuery.toLowerCase()) && (
                    <button type="button"
                      onMouseDown={async () => {
                        setAddingSupplier(true)
                        const { data } = await supabase.from('suppliers')
                          .insert({ name: toTitleCase(supplierQuery.trim()) })
                          .select('id, name').single()
                        setAddingSupplier(false)
                        if (data) {
                          setSuppliers(prev => [...prev, data].sort((a, b) => a.name.localeCompare(b.name)))
                          setSupplierId(data.id)
                          setSupplierQuery(data.name)
                        }
                        setSupplierDropdown(false)
                      }}
                      className="w-full text-left px-4 py-2.5 text-sm font-semibold text-[#121358] hover:bg-[#121358]/5 transition border-t border-gray-100">
                      {addingSupplier ? 'Menyimpan...' : `+ Supplier Baru: "${toTitleCase(supplierQuery.trim())}"`}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Date */}
            <div>
              <label className="block text-xs text-gray-500 mb-1">Tanggal <span className="text-red-500">*</span></label>
              <input
                type="date"
                value={date}
                onChange={e => setDate(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
                required
              />
            </div>

            {/* Jatuh Tempo — entered later at receipt for Delivery Orders; under "Tempo" when barang ready */}
            {!isDeliveryOrderMode && !isPaymentMode && (
              <div>
                <label className="block text-xs text-gray-500 mb-1">Jatuh Tempo</label>
                <input
                  type="date"
                  value={jatuhTempo}
                  min={date}
                  onChange={e => setJatuhTempo(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
                />
                {periodCalc && (
                  <p className="text-xs text-gray-400 mt-1">
                    {periodCalc.weeks} minggu&nbsp;|&nbsp;{periodCalc.months} bulan
                  </p>
                )}
              </div>
            )}

            {/* Notes */}
            <div>
              <label className="block text-xs text-gray-500 mb-1">Catatan</label>
              <input
                type="text"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="Opsional"
                className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
              />
            </div>

            {/* Preview code */}
            <div className="pt-1 border-t border-gray-100">
              <p className="text-xs text-gray-400">Kode: <span className="font-mono font-semibold text-gray-700">{previewCode}</span></p>
            </div>
          </div>

          {/* Product rows */}
          <div className="space-y-3">
            {items.map((row, i) => (
              <div key={i} className="bg-white rounded-xl shadow-sm p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-gray-400">Produk {i + 1}</span>
                  <button
                    type="button"
                    onClick={() => removeItem(i)}
                    disabled={items.length === 1}
                    className="w-6 h-6 flex items-center justify-center rounded-full bg-red-50 hover:bg-red-100 text-red-400 hover:text-red-600 disabled:opacity-20 transition"
                  >
                    <FontAwesomeIcon icon={faTrash} className="w-3 h-3" />
                  </button>
                </div>

                <div className="relative">
                  <label className="block text-xs text-gray-500 mb-1">Produk <span className="text-red-500">*</span></label>
                  <input
                    type="text"
                    value={row.query}
                    onChange={e => {
                      setItems(prev => prev.map((r, idx) => idx === i ? { ...r, product_id: '', query: e.target.value } : r))
                      setAutocomplete(prev => prev.map((s, idx) => idx === i ? { open: true, focused: -1 } : s))
                    }}
                    onFocus={() => setAutocomplete(prev => prev.map((s, idx) => idx === i ? { ...s, open: true } : s))}
                    onBlur={() => setTimeout(() => setAutocomplete(prev => prev.map((s, idx) => idx === i ? { open: false, focused: -1 } : s)), 150)}
                    onKeyDown={e => {
                      const opts = filteredProducts(row.query)
                      const ac = autocomplete[i]
                      if (e.key === 'ArrowDown') {
                        e.preventDefault()
                        setAutocomplete(prev => prev.map((s, idx) => idx === i ? { open: true, focused: Math.min(s.focused + 1, opts.length - 1) } : s))
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault()
                        setAutocomplete(prev => prev.map((s, idx) => idx === i ? { ...s, focused: Math.max(s.focused - 1, 0) } : s))
                      } else if (e.key === 'Enter' && ac.focused >= 0) {
                        e.preventDefault()
                        selectProduct(i, opts[ac.focused])
                      } else if (e.key === 'Escape') {
                        setAutocomplete(prev => prev.map((s, idx) => idx === i ? { open: false, focused: -1 } : s))
                      }
                    }}
                    placeholder="Cari produk..."
                    autoComplete="off"
                    className={`w-full border rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358] ${row.product_id ? 'border-[#121358]/40 bg-[#121358]/5' : 'border-gray-300'}`}
                  />
                  {autocomplete[i]?.open && (
                    <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-52 overflow-y-auto">
                      {filteredProducts(row.query).map((p, optIdx) => (
                        <button
                          key={p.id}
                          type="button"
                          onMouseDown={() => selectProduct(i, p)}
                          className={`w-full text-left px-4 py-2.5 text-sm transition flex items-center justify-between gap-3 ${
                            autocomplete[i].focused === optIdx ? 'bg-[#121358] text-white' : 'hover:bg-gray-50 text-gray-700'
                          }`}
                        >
                          <span className="font-medium">{p.name}</span>
                          {p.categories?.name && (
                            <span className={`text-xs shrink-0 ${autocomplete[i].focused === optIdx ? 'text-white/70' : 'text-gray-400'}`}>
                              {p.categories.name}
                            </span>
                          )}
                        </button>
                      ))}
                      {row.query.trim() && !products.some(p => p.name.toLowerCase() === row.query.toLowerCase()) && (
                        <button
                          type="button"
                          onMouseDown={() => { setNewProductIdx(i); setNewProductName(toTitleCase(row.query.trim())); setNewProductCategoryId(''); setAutocomplete(prev => prev.map((s, idx) => idx === i ? { open: false, focused: -1 } : s)) }}
                          className="w-full text-left px-4 py-2.5 text-sm font-semibold text-[#121358] hover:bg-[#121358]/5 transition border-t border-gray-100"
                        >
                          + Produk Baru: "{toTitleCase(row.query.trim())}"
                        </button>
                      )}
                    </div>
                  )}

                  {/* Inline new product form */}
                  {newProductIdx === i && (
                    <div className="mt-2 p-3 rounded-xl space-y-2" style={{ backgroundColor: '#AEE2FF', border: '1.5px solid #9FA1FF' }}>
                      <p className="text-xs font-bold text-[#121358]">+ Produk Baru: <span className="font-semibold">"{toTitleCase(row.query.trim())}"</span></p>
                      <select
                        value={newProductCategoryId}
                        onChange={e => setNewProductCategoryId(e.target.value ? Number(e.target.value) : '')}
                        className="w-full border border-[#9FA1FF] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358] bg-white"
                      >
                        <option value="">-- Pilih Kategori --</option>
                        {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                      <input
                        type="number"
                        value={newProductPrice}
                        onChange={e => setNewProductPrice(e.target.value)}
                        placeholder="Harga Jual"
                        min="0"
                        className="w-full border border-[#9FA1FF] rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358] bg-white"
                      />
                      <div className="flex gap-2">
                        <button type="button" onClick={() => setNewProductIdx(null)}
                          className="flex-1 py-1.5 rounded-lg border border-[#9FA1FF] text-xs text-[#121358] hover:bg-white/50 transition">
                          Batal
                        </button>
                        <button type="button" onClick={() => handleAddNewProduct(i)} disabled={addingProduct}
                          className="flex-1 py-1.5 rounded-lg bg-[#121358] text-white text-xs font-semibold disabled:opacity-40 transition">
                          {addingProduct ? '...' : 'Simpan & Pilih'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className={isDeliveryOrderMode ? '' : 'grid grid-cols-2 gap-3'}>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Qty <span className="text-red-500">*</span></label>
                    <div className="flex gap-1.5">
                      <input
                        type="number"
                        value={row.qty}
                        onChange={e => updateItem(i, 'qty', e.target.value)}
                        placeholder="0"
                        min="1"
                        step="any"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
                      />
                      {unitOptionsFor(row.product_id).length > 1 && (
                        <select
                          value={row.unit_id}
                          onChange={e => updateItem(i, 'unit_id', e.target.value ? Number(e.target.value) : '')}
                          className="border border-gray-300 rounded-lg px-2 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-[#121358] shrink-0"
                        >
                          {unitOptionsFor(row.product_id).map(o => (
                            <option key={o.id} value={o.id}>{o.label}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    {factorFor(row) !== 1 && row.qty && (
                      <p className="text-[11px] text-gray-400 mt-1">= {baseQty(row)} {unitOfMeasurements.find(u => u.id === products.find(p => p.id === row.product_id)?.unit_of_measurement_id)?.abbreviation}</p>
                    )}
                    {row.product_id && unitFormIdx !== i && unitOptionsFor(row.product_id).length <= 1 && (
                      <button type="button" onClick={() => openUnitForm(i)}
                        className="mt-1 text-[11px] font-semibold text-[#121358] hover:underline">
                        + Tambah satuan beli (mis. Dus)
                      </button>
                    )}
                    {unitFormIdx === i && (() => {
                      const product = products.find(p => p.id === row.product_id)
                      const baseAbbr = unitOfMeasurements.find(u => u.id === unitFormBaseId)?.abbreviation ?? 'satuan dasar'
                      const altAbbr = unitOfMeasurements.find(u => u.id === unitFormAltId)?.abbreviation ?? 'satuan beli'
                      return (
                        <div className="mt-2 p-3 rounded-xl space-y-2" style={{ backgroundColor: '#AEE2FF', border: '1.5px solid #9FA1FF' }}>
                          <p className="text-xs font-bold text-[#121358]">+ Satuan Beli untuk {product?.name}</p>
                          <div>
                            <label className="block text-[11px] text-[#121358] mb-0.5">Satuan dasar (satuan jual terkecil)</label>
                            <select
                              value={unitFormBaseId}
                              disabled={!!product?.unit_of_measurement_id}
                              onChange={e => setUnitFormBaseId(e.target.value ? Number(e.target.value) : '')}
                              className="w-full border border-[#9FA1FF] rounded-lg px-3 py-2 text-sm bg-white disabled:bg-gray-100 disabled:text-gray-500 focus:outline-none focus:ring-2 focus:ring-[#121358]"
                            >
                              <option value="">-- Pilih (mis. Biji) --</option>
                              {unitOfMeasurements.map(u => <option key={u.id} value={u.id}>{u.name} ({u.abbreviation})</option>)}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#121358] mb-0.5">Satuan beli dari supplier</label>
                            <select
                              value={unitFormAltId}
                              onChange={e => setUnitFormAltId(e.target.value ? Number(e.target.value) : '')}
                              className="w-full border border-[#9FA1FF] rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#121358]"
                            >
                              <option value="">-- Pilih (mis. Dus) --</option>
                              {unitOfMeasurements.filter(u => u.id !== unitFormBaseId).map(u => <option key={u.id} value={u.id}>{u.name} ({u.abbreviation})</option>)}
                            </select>
                          </div>
                          <div className="flex items-center gap-2 text-sm text-[#121358]">
                            <span className="shrink-0">1 {altAbbr} =</span>
                            <input
                              type="number"
                              value={unitFormFactor}
                              onChange={e => setUnitFormFactor(e.target.value)}
                              placeholder="12"
                              min="1"
                              step="1"
                              className="w-full border border-[#9FA1FF] rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#121358]"
                            />
                            <span className="shrink-0">{baseAbbr}</span>
                          </div>
                          {unitFormError && <p className="text-[11px] text-red-600">{unitFormError}</p>}
                          <div className="flex gap-2">
                            <button type="button" onClick={() => setUnitFormIdx(null)}
                              className="flex-1 py-1.5 rounded-lg border border-[#9FA1FF] text-xs text-[#121358] hover:bg-white/50 transition">
                              Batal
                            </button>
                            <button type="button" onClick={() => handleAddUnit(i)} disabled={unitFormSaving}
                              className="flex-1 py-1.5 rounded-lg bg-[#121358] text-white text-xs font-semibold disabled:opacity-40 transition">
                              {unitFormSaving ? '...' : 'Simpan Satuan'}
                            </button>
                          </div>
                        </div>
                      )
                    })()}
                  </div>
                  {!isDeliveryOrderMode && (
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">
                        Harga Beli {unitOptionsFor(row.product_id).length > 1 && (
                          <span className="text-gray-400 font-normal">(per {unitOptionsFor(row.product_id).find(o => o.id === row.unit_id)?.label ?? 'unit'})</span>
                        )} <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="number"
                        value={row.base_price}
                        onChange={e => updateItem(i, 'base_price', e.target.value)}
                        placeholder="0"
                        min="0"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]"
                      />
                      {factorFor(row) !== 1 && row.base_price && (
                        <p className="text-[11px] text-gray-400 mt-1">
                          = Rp {fmt((parseFloat(row.base_price) || 0) / factorFor(row))} / {unitOfMeasurements.find(u => u.id === products.find(p => p.id === row.product_id)?.unit_of_measurement_id)?.abbreviation}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {!isDeliveryOrderMode && (() => {
                  const parsed = parseDiscount(row.discount)
                  const disc = parsed?.effective ?? 0
                  const unitNet = netPrice(parseFloat(row.base_price) || 0, disc)
                  const unitAbbr = unitOptionsFor(row.product_id).find(o => o.id === row.unit_id)?.label.match(/\(([^)]+)\)/)?.[1]
                  return (
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">Diskon (%) <span className="text-gray-400 font-normal">— opsional</span></label>
                      <DiscountInput value={row.discount} placeholder="0 atau 15+3+6" invalid={!parsed}
                        onChange={v => updateItem(i, 'discount', v)} />
                      {!parsed ? (
                        <p className="text-[11px] text-red-600 mt-1">Tulis angka 0–100, pisahkan dengan + (mis. 15+3).</p>
                      ) : disc > 0 && (
                        <p className="text-[11px] text-gray-500 mt-1">
                          {parsed.steps.length > 1 ? `${parsed.steps.join('% lalu ')}% · efektif ${fmt(Math.round(disc * 100) / 100)}%` : `${fmt(Math.round(disc * 100) / 100)}%`}
                          {row.base_price && ` · Rp ${fmt(unitNet)}${unitAbbr ? ` / ${unitAbbr}` : ''}`}
                        </p>
                      )}
                    </div>
                  )
                })()}

                {!isDeliveryOrderMode && row.qty && row.base_price && (
                  <p className="text-xs text-gray-400 text-right">
                    Subtotal:{' '}
                    {lineNet(row) !== lineGross(row) && <span className="line-through mr-1">Rp {fmt(lineGross(row))}</span>}
                    <span className="font-semibold text-gray-700">Rp {fmt(lineNet(row))}</span>
                  </p>
                )}
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={addItem}
            className="w-full border-2 border-dashed border-gray-200 rounded-xl py-3 text-sm text-[#121358] hover:border-[#121358]/30 hover:bg-[#121358]/5 transition font-medium"
          >
            + Tambah Produk
          </button>

          {/* Total */}
          {total > 0 && (
            <div className="bg-white rounded-xl shadow-sm px-4 py-3 space-y-1.5">
              {discountTotal > 0.005 && (
                <>
                  <div className="flex justify-between text-sm text-gray-500">
                    <span>Subtotal sebelum diskon</span><span>Rp {fmt(grossTotal)}</span>
                  </div>
                  <div className="flex justify-between text-sm text-red-700">
                    <span>Diskon barang</span><span>− Rp {fmt(Math.round(discountTotal * 100) / 100)}</span>
                  </div>
                </>
              )}
              <div className={`flex justify-between items-center ${discountTotal > 0.005 ? 'pt-1.5 border-t border-gray-100' : ''}`}>
                <span className="text-sm text-gray-500">Total Pembelian</span>
                <span className="text-base font-bold text-[#121358]">Rp {fmt(total)}</span>
              </div>
            </div>
          )}

          {isPaymentMode && (
            <div className="bg-white rounded-xl shadow-sm p-4 space-y-3">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Metode Pembayaran <span className="text-red-500">*</span></p>
              <div className="grid grid-cols-2 gap-2">
                {PAYMENT_METHODS.map(m => {
                  const active = paymentMethod === m.id
                  return (
                    <button key={m.id} type="button" aria-pressed={active} onClick={() => setPaymentMethod(m.id)}
                      className={`min-h-16 text-left px-3 py-2.5 rounded-xl border-[1.5px] transition ${active ? 'bg-[#121358] border-[#121358] text-white' : 'bg-white border-gray-200 text-[#121358] hover:border-[#121358]/40'}`}>
                      <span className="block text-sm font-semibold">{m.label}</span>
                      <span className={`block text-[11px] ${active ? 'text-white/80' : 'text-gray-500'}`}>{m.hint}</span>
                    </button>
                  )
                })}
              </div>

              {(paymentMethod === 'tunai' || paymentMethod === 'transfer') && (
                <div className="space-y-3">
                  {paymentMethod === 'transfer' && (
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">Rekening asal</label>
                      <select value={paymentAccount} onChange={e => setPaymentAccount(e.target.value)}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#121358]">
                        {BANK_ACCOUNT_OPTIONS.map(b => <option key={b} value={b}>{b}</option>)}
                      </select>
                    </div>
                  )}
                  <div className={paymentMethod === 'transfer' ? 'grid grid-cols-2 gap-3' : ''}>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">{paymentMethod === 'tunai' ? 'Tanggal bayar' : 'Tanggal transfer'}</label>
                      <input type="date" value={paymentDate || date} onChange={e => setPaymentDate(e.target.value)}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]" />
                    </div>
                    {paymentMethod === 'transfer' && (
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">No. referensi</label>
                        <input type="text" value={paymentRef} onChange={e => setPaymentRef(e.target.value)} placeholder="Opsional"
                          className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]" />
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-[#121358] bg-[#EEF0FF] rounded-lg px-3 py-2">
                    Langsung <b>lunas</b>. {total > 0 ? `Rp ${fmt(total)}` : 'Totalnya'} tercatat sebagai pengeluaran Purchasing{paymentMethod === 'transfer' ? ' (transfer)' : ''}. Tidak ada tagihan dibuat.
                  </p>
                </div>
              )}

              {paymentMethod === 'tempo' && (
                <div className="space-y-2">
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Jatuh Tempo <span className="text-red-500">*</span></label>
                    <input type="date" value={jatuhTempo} min={date} onChange={e => setJatuhTempo(e.target.value)}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]" />
                    {periodCalc && (
                      <p className="text-xs text-gray-400 mt-1">{periodCalc.weeks} minggu&nbsp;|&nbsp;{periodCalc.months} bulan</p>
                    )}
                  </div>
                  {periodWeeks > 0 && total > 0 && (
                    <p className="text-xs text-[#121358] bg-[#EEF0FF] rounded-lg px-3 py-2">
                      Dibuat <b>{periodWeeks + 3} tagihan mingguan</b> ({periodWeeks} minggu + 3 minggu toleransi), ± Rp {fmt(Math.floor(total / (periodWeeks + 3)))} / minggu. Bayar lewat menu Tagihan.
                    </p>
                  )}
                </div>
              )}

              {paymentMethod === 'giro' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">No. Giro <span className="text-red-500">*</span></label>
                      <input type="text" value={giroNo} onChange={e => setGiroNo(e.target.value)} placeholder="mis. BG 123456"
                        className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]" />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">Bank <span className="text-red-500">*</span></label>
                      <select value={paymentAccount} onChange={e => setPaymentAccount(e.target.value)}
                        className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#121358]">
                        {BANK_ACCOUNT_OPTIONS.map(b => <option key={b} value={b}>{b}</option>)}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Tanggal cair <span className="text-red-500">*</span></label>
                    <input type="date" value={giroDate} min={date} onChange={e => setGiroDate(e.target.value)}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#121358]" />
                  </div>
                  <p className="text-xs text-[#121358] bg-[#EEF0FF] rounded-lg px-3 py-2">
                    Masuk ke menu <b>Tagihan Giro</b> dan ditandai lunas saat giro cair.
                  </p>
                </div>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-[#121358] hover:bg-[#1a1c6e] disabled:bg-[#121358]/40 text-white font-semibold py-3 rounded-xl transition text-sm"
          >
            {submitting ? 'Menyimpan...' : isDeliveryOrderMode ? 'Simpan Delivery Order' : `Simpan Purchasing${total > 0 ? ` · Rp ${fmt(total)}` : ''}`}
          </button>
        </form>
      </div>

      {/* Duplicate modal */}
      {dupModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 px-4 pb-4 sm:pb-0">
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100 bg-amber-50">
              <p className="text-sm font-bold text-amber-700">⚠ Data Serupa Ditemukan</p>
              <p className="text-xs text-amber-600 mt-0.5">Purchasing dengan data berikut sudah ada.</p>
            </div>
            <div className="px-5 py-4 space-y-2 max-h-60 overflow-y-auto">
              <div className="flex justify-between text-xs">
                <span className="text-gray-500">Kode</span>
                <span className="font-mono font-semibold text-gray-700">{dupModal.purchasing.code}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-gray-500">Supplier</span>
                <span className="font-semibold text-gray-700">{dupModal.purchasing.suppliers?.name ?? '-'}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-gray-500">Tanggal</span>
                <span className="text-gray-700">{dupModal.purchasing.date}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-gray-500">Total</span>
                <span className="font-semibold text-gray-700">Rp {fmt(dupModal.purchasing.total)}</span>
              </div>
              {dupModal.items.length > 0 && (
                <div className="pt-2 border-t border-gray-100">
                  <p className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Items</p>
                  {dupModal.items.map(item => (
                    <div key={item.id} className="flex justify-between text-xs py-0.5">
                      <span className="text-gray-600">{item.products?.name ?? '-'}</span>
                      <span className="text-gray-500">×{item.qty} @ Rp {fmt(item.base_price)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex gap-2 px-5 py-4 border-t border-gray-100">
              <button onClick={() => setDupModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-500 hover:bg-gray-50 transition">
                Batal
              </button>
              <button onClick={() => { setDupModal(null); setSkipDupCheck(true) }}
                className="flex-1 py-2.5 rounded-xl bg-[#121358] text-white text-sm font-semibold hover:bg-[#1a1c6e] transition">
                Tetap Submit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
