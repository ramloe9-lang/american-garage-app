import React, { useCallback, useEffect, useMemo, useState } from 'react'

const API_BASE =
  (import.meta as { env?: Record<string, string> }).env?.VITE_API_BASE_URL?.replace(/\/+$/, '') ||
  'https://dynamic-menu-api.onrender.com'

const PIN_STORAGE_KEY = 'visiak_pin_session_v1'

type RolPin = 'usuario' | 'admin'

interface PinSession {
  token: string
  role: RolPin
  negocioId: string
  expiraEn: number
}

function leerSesionPin(): PinSession | null {
  try {
    const raw = sessionStorage.getItem(PIN_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PinSession
    if (!parsed?.token || !parsed?.role) return null
    const ahoraSeg = Math.floor(Date.now() / 1000)
    if (parsed.expiraEn && parsed.expiraEn <= ahoraSeg) {
      sessionStorage.removeItem(PIN_STORAGE_KEY)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function guardarSesionPin(sesion: PinSession): void {
  try {
    sessionStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(sesion))
  } catch {
    /* noop */
  }
}

function limpiarSesionPin(): void {
  try {
    sessionStorage.removeItem(PIN_STORAGE_KEY)
  } catch {
    /* noop */
  }
}

function headersConPin(extra: Record<string, string> = {}): Record<string, string> {
  const sesion = leerSesionPin()
  const headers: Record<string, string> = { ...extra }
  if (sesion?.token) {
    headers['X-Pin-Token'] = sesion.token
  }
  return headers
}

interface Insumo {
  id_insumo: string
  nombre_insumo: string
  categoria: string
  unidad: string
  stock_actual: number
  fecha_caducidad: string
  costo_anterior: number
  costo_actual: number
  descuento_sugerido: number
  estado_insumo?: string
  dias_para_caducar?: number | null
  sugerencia_chef?: boolean
  bloqueado_caducado?: boolean
}

interface Bebida {
  id_bebida: string
  nombre_producto: string
  categoria: string
  unidad_medida: string
  cantidad_actual: number
  stock_minimo: number
  estado_stock?: string
  precio_venta: number
  precio_costo: number
  temperatura_ideal: string
  imagen: string
}

interface ProductoMenu {
  id_producto: string
  nombre_producto: string
  categoria: string
  precio_venta: number
  costo_estimado: number
  margen_ganancia?: number
  temperatura_ideal: string
  ingredientes_clave: string
  imagen: string
  descripcion: string
}

interface InventarioPayload {
  insumos: Insumo[]
  bebidas: Bebida[]
  productos: ProductoMenu[]
  actualizado_en: string
}

function badgeEstado(estado?: string) {
  const e = (estado || '').toLowerCase()
  if (e.includes('agotado') || e.includes('caducado')) {
    return 'bg-red-500/20 text-red-300 border border-red-500/40'
  }
  if (e.includes('urgente') || e.includes('bajo') || e.includes('elevado')) {
    return 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
  }
  return 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
}

export default function InventarioView() {
  const [sesion, setSesion] = useState<PinSession | null>(() => leerSesionPin())
  const [mostrarPinAdmin, setMostrarPinAdmin] = useState<boolean>(() => {
    const actual = leerSesionPin()
    return !actual || actual.role !== 'admin'
  })
  const [pinInput, setPinInput] = useState('')
  const [verificandoPin, setVerificandoPin] = useState(false)
  const [errorPin, setErrorPin] = useState<string | null>(null)

  const [data, setData] = useState<InventarioPayload | null>(null)
  const [cargando, setCargando] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mensajeOk, setMensajeOk] = useState<string | null>(null)
  const [busqueda, setBusqueda] = useState('')
  const [seccionActiva, setSeccionActiva] = useState<'todas' | 'insumos' | 'bebidas' | 'productos'>('todas')

  const [editInsumo, setEditInsumo] = useState<{
    modo: 'crear' | 'editar'
    origId?: string
    item: Insumo
  } | null>(null)

  const [editBebida, setEditBebida] = useState<{
    modo: 'crear' | 'editar'
    origId?: string
    item: Bebida
  } | null>(null)

  const [editProducto, setEditProducto] = useState<{
    modo: 'crear' | 'editar'
    origId?: string
    item: ProductoMenu
  } | null>(null)

  const notificar = (texto: string) => {
    setMensajeOk(texto)
    setTimeout(() => setMensajeOk(null), 3200)
  }

  const handleSubmitPinAdmin = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorPin(null)
    const limpio = pinInput.trim()
    if (!/^\d{6}$/.test(limpio)) {
      setErrorPin('Ingresa un PIN numérico de 6 dígitos.')
      return
    }
    setVerificandoPin(true)
    try {
      const res = await fetch(`${API_BASE}/api/v1/auth/pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: limpio }),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(payload.detail || `No se pudo validar el PIN (${res.status}).`)
      }
      if (payload.role !== 'admin') {
        throw new Error('Este PIN es de usuario operativo. Se requiere un PIN de administrador.')
      }
      const nuevaSesion: PinSession = {
        token: String(payload.token),
        role: payload.role as RolPin,
        negocioId: String(payload.negocio_id || 'default'),
        expiraEn: Number(payload.expira_en || 0),
      }
      guardarSesionPin(nuevaSesion)
      setSesion(nuevaSesion)
      setPinInput('')
      setMostrarPinAdmin(false)
    } catch (err) {
      setErrorPin(err instanceof Error ? err.message : 'Error al validar el PIN')
    } finally {
      setVerificandoPin(false)
    }
  }

  const cargarInventario = useCallback(async () => {
    const actual = leerSesionPin()
    if (!actual || actual.role !== 'admin') {
      setMostrarPinAdmin(true)
      return
    }
    setCargando(true)
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/api/v1/inventario`, {
        cache: 'no-store',
        headers: headersConPin(),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        throw new Error('Se requiere PIN de administrador para ver o modificar el inventario.')
      }
      if (!res.ok) throw new Error(`Error ${res.status} al cargar inventario`)
      const json: InventarioPayload = await res.json()
      setData(json)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar el inventario')
    } finally {
      setCargando(false)
    }
  }, [])

  useEffect(() => {
    if (sesion?.role === 'admin') {
      void cargarInventario()
    }
  }, [sesion, cargarInventario])

  const filtro = busqueda.trim().toLowerCase()

  const insumosFiltrados = useMemo(() => {
    if (!data) return []
    if (!filtro) return data.insumos
    return data.insumos.filter(
      (i) =>
        i.id_insumo.toLowerCase().includes(filtro) ||
        i.nombre_insumo.toLowerCase().includes(filtro) ||
        i.categoria.toLowerCase().includes(filtro) ||
        (i.estado_insumo || '').toLowerCase().includes(filtro)
    )
  }, [data, filtro])

  const bebidasFiltradas = useMemo(() => {
    if (!data) return []
    if (!filtro) return data.bebidas
    return data.bebidas.filter(
      (b) =>
        b.id_bebida.toLowerCase().includes(filtro) ||
        b.nombre_producto.toLowerCase().includes(filtro) ||
        b.categoria.toLowerCase().includes(filtro) ||
        (b.estado_stock || '').toLowerCase().includes(filtro)
    )
  }, [data, filtro])

  const productosFiltrados = useMemo(() => {
    if (!data) return []
    if (!filtro) return data.productos
    return data.productos.filter(
      (p) =>
        p.id_producto.toLowerCase().includes(filtro) ||
        p.nombre_producto.toLowerCase().includes(filtro) ||
        p.categoria.toLowerCase().includes(filtro) ||
        p.ingredientes_clave.toLowerCase().includes(filtro)
    )
  }, [data, filtro])

  // --- CRUD Insumos ---
  const guardarInsumo = async () => {
    if (!editInsumo) return
    setGuardando(true)
    setError(null)
    try {
      const url =
        editInsumo.modo === 'crear'
          ? `${API_BASE}/api/v1/inventario/insumos`
          : `${API_BASE}/api/v1/inventario/insumos/${encodeURIComponent(editInsumo.origId || editInsumo.item.id_insumo)}`
      const res = await fetch(url, {
        method: editInsumo.modo === 'crear' ? 'POST' : 'PUT',
        headers: headersConPin({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(editInsumo.item),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        throw new Error('Sesión de administrador requerida.')
      }
      if (!res.ok) {
        const det = await res.json().catch(() => ({}))
        throw new Error(det.detail || 'Error guardando insumo')
      }
      setEditInsumo(null)
      await cargarInventario()
      notificar('Insumo guardado y sincronizado con el menú')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error guardando insumo')
    } finally {
      setGuardando(false)
    }
  }

  const eliminarInsumo = async (id: string) => {
    if (!window.confirm(`¿Eliminar el insumo ${id}?`)) return
    try {
      const res = await fetch(`${API_BASE}/api/v1/inventario/insumos/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: headersConPin(),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        throw new Error('Sesión de administrador requerida.')
      }
      if (!res.ok) throw new Error('No se pudo eliminar')
      await cargarInventario()
      notificar(`Insumo ${id} eliminado`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error eliminando')
    }
  }

  const ajustarStockInsumoRapido = async (ins: Insumo, delta: number) => {
    const actualizado: Insumo = {
      ...ins,
      stock_actual: Math.max(0, Number((Number(ins.stock_actual) + delta).toFixed(2))),
    }
    try {
      const res = await fetch(`${API_BASE}/api/v1/inventario/insumos/${encodeURIComponent(ins.id_insumo)}`, {
        method: 'PUT',
        headers: headersConPin({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(actualizado),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        return
      }
      if (res.ok) {
        await cargarInventario()
        notificar(`Stock de ${ins.nombre_insumo} actualizado`)
      }
    } catch {
      /* noop */
    }
  }

  // --- CRUD Bebidas ---
  const guardarBebida = async () => {
    if (!editBebida) return
    setGuardando(true)
    setError(null)
    try {
      const url =
        editBebida.modo === 'crear'
          ? `${API_BASE}/api/v1/inventario/bebidas`
          : `${API_BASE}/api/v1/inventario/bebidas/${encodeURIComponent(editBebida.origId || editBebida.item.id_bebida)}`
      const res = await fetch(url, {
        method: editBebida.modo === 'crear' ? 'POST' : 'PUT',
        headers: headersConPin({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(editBebida.item),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        throw new Error('Sesión de administrador requerida.')
      }
      if (!res.ok) {
        const det = await res.json().catch(() => ({}))
        throw new Error(det.detail || 'Error guardando bebida')
      }
      setEditBebida(null)
      await cargarInventario()
      notificar('Bebida guardada y sincronizada con el menú')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error guardando bebida')
    } finally {
      setGuardando(false)
    }
  }

  const eliminarBebida = async (id: string) => {
    if (!window.confirm(`¿Eliminar la bebida ${id}?`)) return
    try {
      const res = await fetch(`${API_BASE}/api/v1/inventario/bebidas/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: headersConPin(),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        throw new Error('Sesión de administrador requerida.')
      }
      if (!res.ok) throw new Error('No se pudo eliminar')
      await cargarInventario()
      notificar(`Bebida ${id} eliminada`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error eliminando')
    }
  }

  const ajustarStockBebidaRapido = async (beb: Bebida, delta: number) => {
    const actualizado: Bebida = {
      ...beb,
      cantidad_actual: Math.max(0, Number(beb.cantidad_actual) + delta),
    }
    try {
      const res = await fetch(`${API_BASE}/api/v1/inventario/bebidas/${encodeURIComponent(beb.id_bebida)}`, {
        method: 'PUT',
        headers: headersConPin({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(actualizado),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        return
      }
      if (res.ok) {
        await cargarInventario()
        notificar(`Stock de ${beb.nombre_producto} actualizado`)
      }
    } catch {
      /* noop */
    }
  }

  // --- CRUD Productos del Menú ---
  const guardarProducto = async () => {
    if (!editProducto) return
    setGuardando(true)
    setError(null)
    try {
      const url =
        editProducto.modo === 'crear'
          ? `${API_BASE}/api/v1/inventario/productos`
          : `${API_BASE}/api/v1/inventario/productos/${encodeURIComponent(editProducto.origId || editProducto.item.id_producto)}`
      const res = await fetch(url, {
        method: editProducto.modo === 'crear' ? 'POST' : 'PUT',
        headers: headersConPin({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(editProducto.item),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        throw new Error('Sesión de administrador requerida.')
      }
      if (!res.ok) {
        const det = await res.json().catch(() => ({}))
        throw new Error(det.detail || 'Error guardando producto')
      }
      setEditProducto(null)
      await cargarInventario()
      notificar('Producto del menú actualizado en vivo')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error guardando producto')
    } finally {
      setGuardando(false)
    }
  }

  const eliminarProducto = async (id: string) => {
    if (!window.confirm(`¿Eliminar el producto ${id} del menú?`)) return
    try {
      const res = await fetch(`${API_BASE}/api/v1/inventario/productos/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: headersConPin(),
      })
      if (res.status === 401 || res.status === 403) {
        setMostrarPinAdmin(true)
        throw new Error('Sesión de administrador requerida.')
      }
      if (!res.ok) throw new Error('No se pudo eliminar')
      await cargarInventario()
      notificar(`Producto ${id} eliminado`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error eliminando')
    }
  }

  const resumenKpis = useMemo(() => {
    if (!data) return { urgentes: 0, caducados: 0, bajos: 0 }
    return {
      urgentes: data.insumos.filter((i) => i.sugerencia_chef).length,
      caducados: data.insumos.filter((i) => i.bloqueado_caducado).length,
      bajos:
        data.insumos.filter((i) => i.stock_actual <= 0).length +
        data.bebidas.filter((b) => (b.estado_stock || '').includes('Bajo') || b.cantidad_actual <= 0).length,
    }
  }, [data])

  const cerrarSesionPin = () => {
    limpiarSesionPin()
    setSesion(null)
    setData(null)
    setErrorPin(null)
    setPinInput('')
    setMostrarPinAdmin(true)
  }

  return (
    <div className="min-h-dvh bg-neutral-950 text-neutral-100 pb-16">
      {mostrarPinAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void handleSubmitPinAdmin(e)}
            className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-900 p-6 space-y-4 shadow-2xl"
          >
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wider text-amber-400">
                Solo Administrador
              </p>
              <h2 className="text-lg font-bold text-neutral-100">
                Inventario — PIN de Administrador
              </h2>
              <p className="text-xs text-neutral-400">
                Ingresa el PIN de administrador de 6 dígitos para ver y ajustar inventario.
              </p>
            </div>

            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              autoFocus
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="••••••"
              className="w-full rounded-xl border border-neutral-700 bg-neutral-950 px-4 py-3 text-center text-2xl tracking-[0.5em] text-neutral-100 placeholder-neutral-600 focus:border-amber-500 focus:outline-none"
            />

            {errorPin && (
              <div className="rounded-xl border border-red-500/40 bg-red-500/15 px-3 py-2 text-xs text-red-200">
                {errorPin}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  window.location.href = '/cocina'
                }}
                className="rounded-lg bg-neutral-800 px-3.5 py-2 text-xs font-medium text-neutral-300 hover:bg-neutral-700"
              >
                Volver
              </button>
              <button
                type="submit"
                disabled={verificandoPin || pinInput.length !== 6}
                className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-neutral-950 hover:bg-amber-400 disabled:opacity-50"
              >
                {verificandoPin ? 'Verificando...' : 'Desbloquear'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Barra superior */}
      <header className="sticky top-0 z-30 border-b border-neutral-800 bg-neutral-950/90 backdrop-blur px-4 py-4">
        <div className="mx-auto max-w-7xl flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/20 text-amber-400 font-bold">
                📦
              </span>
              <h1 className="text-xl font-bold tracking-tight">Centro de Inventario y Carta</h1>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              Conectado en tiempo real al menú QR y al descuento automático de cocina (PostgreSQL)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/"
              className="rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800"
            >
              Ver Menú QR
            </a>
            <a
              href="/cocina"
              className="rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800"
            >
              Ir a Cocina / KDS
            </a>
            <button
              onClick={() => void cargarInventario()}
              className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-amber-400"
            >
              ↻ Actualizar
            </button>
            <button
              onClick={cerrarSesionPin}
              className="rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-xs font-medium text-neutral-300 hover:bg-neutral-800"
            >
              Bloquear PIN
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 pt-5 space-y-6">
        {mensajeOk && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-sm text-emerald-200">
            ✓ {mensajeOk}
          </div>
        )}
        {error && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/15 px-4 py-2.5 text-sm text-red-200">
            ⚠ {error}
          </div>
        )}

        {/* Tarjetas resumen */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="rounded-xl border border-neutral-800 bg-neutral-900/70 p-3.5">
            <p className="text-xs text-neutral-400">Insumos / Bebidas / Platillos</p>
            <p className="mt-1 text-lg font-bold">
              {data ? `${data.insumos.length} · ${data.bebidas.length} · ${data.productos.length}` : '—'}
            </p>
          </div>
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
            <p className="text-xs text-amber-300">👨‍🍳 Sugerencia Chef (≤ 3 días)</p>
            <p className="mt-1 text-lg font-bold text-amber-200">{resumenKpis.urgentes} insumos</p>
          </div>
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5">
            <p className="text-xs text-red-300">⛔ Caducados (Bloqueados)</p>
            <p className="mt-1 text-lg font-bold text-red-200">{resumenKpis.caducados} insumos</p>
          </div>
          <div className="rounded-xl border border-neutral-800 bg-neutral-900/70 p-3.5">
            <p className="text-xs text-neutral-400">Stock Bajo o Agotado</p>
            <p className="mt-1 text-lg font-bold text-neutral-100">{resumenKpis.bajos} ítems</p>
          </div>
        </div>

        {/* Buscador y filtro de sección */}
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <input
            type="text"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar por ID, nombre, categoría, ingrediente o estado..."
            className="w-full sm:max-w-md rounded-xl border border-neutral-800 bg-neutral-900 px-3.5 py-2 text-sm text-neutral-100 placeholder-neutral-500 focus:border-amber-500 focus:outline-none"
          />
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['todas', 'Ver Todo'],
                ['insumos', '1. Insumos'],
                ['bebidas', '2. Bebidas'],
                ['productos', '3. Menú Productos'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setSeccionActiva(id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  seccionActiva === id
                    ? 'bg-amber-500 text-neutral-950 font-semibold'
                    : 'bg-neutral-900 text-neutral-300 border border-neutral-800 hover:bg-neutral-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {cargando && !data ? (
          <div className="py-16 text-center text-neutral-400 text-sm">Cargando inventario...</div>
        ) : (
          <>
            {/* SECCIÓN 1: INVENTARIO_INSUMOS */}
            {(seccionActiva === 'todas' || seccionActiva === 'insumos') && (
              <section className="rounded-2xl border border-neutral-800 bg-neutral-900/60 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800 px-4 py-3.5">
                  <div>
                    <h2 className="text-base font-bold text-amber-400">1. Inventario_Insumos</h2>
                    <p className="text-xs text-neutral-400">
                      Si caduca en ≤ 3 días activa Sugerencia del Chef; si ya caducó bloquea platillos en el menú.
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      setEditInsumo({
                        modo: 'crear',
                        item: {
                          id_insumo: `INS-0${(data?.insumos.length || 0) + 1}`,
                          nombre_insumo: '',
                          categoria: 'Carnes',
                          unidad: 'kg',
                          stock_actual: 0,
                          fecha_caducidad: new Date().toISOString().slice(0, 10),
                          costo_anterior: 0,
                          costo_actual: 0,
                          descuento_sugerido: 0,
                        },
                      })
                    }
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-amber-400"
                  >
                    + Agregar Insumo
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs whitespace-nowrap">
                    <thead className="bg-neutral-900 text-neutral-400 border-b border-neutral-800">
                      <tr>
                        <th className="px-3 py-2.5">ID_Insumo</th>
                        <th className="px-3 py-2.5">Nombre_Insumo</th>
                        <th className="px-3 py-2.5">Categoria</th>
                        <th className="px-3 py-2.5">Unidad</th>
                        <th className="px-3 py-2.5">Stock_Actual</th>
                        <th className="px-3 py-2.5">Fecha_Caducidad</th>
                        <th className="px-3 py-2.5">Costo_Anterior</th>
                        <th className="px-3 py-2.5">Costo_Actual</th>
                        <th className="px-3 py-2.5">Descuento_Sugerido</th>
                        <th className="px-3 py-2.5">Estado_Insumo</th>
                        <th className="px-3 py-2.5 text-right">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-800/80">
                      {insumosFiltrados.map((ins) => (
                        <tr key={ins.id_insumo} className="hover:bg-neutral-800/40">
                          <td className="px-3 py-2.5 font-mono font-semibold text-amber-300">{ins.id_insumo}</td>
                          <td className="px-3 py-2.5 font-medium">{ins.nombre_insumo}</td>
                          <td className="px-3 py-2.5 text-neutral-300">{ins.categoria}</td>
                          <td className="px-3 py-2.5 text-neutral-300">{ins.unidad}</td>
                          <td className="px-3 py-2.5">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                onClick={() => void ajustarStockInsumoRapido(ins, -1)}
                                className="h-5 w-5 rounded bg-neutral-800 hover:bg-neutral-700 text-center font-bold"
                                title="Restar 1"
                              >
                                -
                              </button>
                              <span className="min-w-[3rem] text-center font-semibold">{ins.stock_actual}</span>
                              <button
                                onClick={() => void ajustarStockInsumoRapido(ins, 1)}
                                className="h-5 w-5 rounded bg-neutral-800 hover:bg-neutral-700 text-center font-bold"
                                title="Sumar 1"
                              >
                                +
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 font-mono">{ins.fecha_caducidad}</td>
                          <td className="px-3 py-2.5">${ins.costo_anterior}</td>
                          <td className="px-3 py-2.5 font-semibold">${ins.costo_actual}</td>
                          <td className="px-3 py-2.5">{ins.descuento_sugerido}%</td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badgeEstado(ins.estado_insumo)}`}
                            >
                              {ins.estado_insumo}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right space-x-1.5">
                            <button
                              onClick={() => setEditInsumo({ modo: 'editar', origId: ins.id_insumo, item: { ...ins } })}
                              className="rounded bg-neutral-800 px-2 py-1 text-[11px] hover:bg-neutral-700"
                            >
                              Editar
                            </button>
                            <button
                              onClick={() => void eliminarInsumo(ins.id_insumo)}
                              className="rounded bg-red-500/20 px-2 py-1 text-[11px] text-red-300 hover:bg-red-500/30"
                            >
                              Borrar
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* SECCIÓN 2: INVENTARIO_BEBIDAS */}
            {(seccionActiva === 'todas' || seccionActiva === 'bebidas') && (
              <section className="rounded-2xl border border-neutral-800 bg-neutral-900/60 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800 px-4 py-3.5">
                  <div>
                    <h2 className="text-base font-bold text-sky-400">2. Inventario_Bebidas</h2>
                    <p className="text-xs text-neutral-400">
                      Control de botellas/vasos, precio de venta/costo, temperatura ideal y enlace de Imagen editable.
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      setEditBebida({
                        modo: 'crear',
                        item: {
                          id_bebida: `BEB-00${(data?.bebidas.length || 0) + 1}`,
                          nombre_producto: '',
                          categoria: 'Cerveza',
                          unidad_medida: 'Botella',
                          cantidad_actual: 0,
                          stock_minimo: 10,
                          precio_venta: 40,
                          precio_costo: 15,
                          temperatura_ideal: 'calor',
                          imagen: '',
                        },
                      })
                    }
                    className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-sky-400"
                  >
                    + Agregar Bebida
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs whitespace-nowrap">
                    <thead className="bg-neutral-900 text-neutral-400 border-b border-neutral-800">
                      <tr>
                        <th className="px-3 py-2.5">ID_Bebida</th>
                        <th className="px-3 py-2.5">Nombre_Producto</th>
                        <th className="px-3 py-2.5">Categoria</th>
                        <th className="px-3 py-2.5">Unidad_Medida</th>
                        <th className="px-3 py-2.5">Cantidad_Actual</th>
                        <th className="px-3 py-2.5">Stock_Minimo</th>
                        <th className="px-3 py-2.5">Estado_Stock</th>
                        <th className="px-3 py-2.5">Precio_Venta</th>
                        <th className="px-3 py-2.5">Precio_Costo</th>
                        <th className="px-3 py-2.5">Temperatura_Ideal</th>
                        <th className="px-3 py-2.5">Imagen (URL)</th>
                        <th className="px-3 py-2.5 text-right">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-800/80">
                      {bebidasFiltradas.map((beb) => (
                        <tr key={beb.id_bebida} className="hover:bg-neutral-800/40">
                          <td className="px-3 py-2.5 font-mono font-semibold text-sky-300">{beb.id_bebida}</td>
                          <td className="px-3 py-2.5 font-medium">{beb.nombre_producto}</td>
                          <td className="px-3 py-2.5 text-neutral-300">{beb.categoria}</td>
                          <td className="px-3 py-2.5 text-neutral-300">{beb.unidad_medida}</td>
                          <td className="px-3 py-2.5">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                onClick={() => void ajustarStockBebidaRapido(beb, -1)}
                                className="h-5 w-5 rounded bg-neutral-800 hover:bg-neutral-700 text-center font-bold"
                              >
                                -
                              </button>
                              <span className="min-w-[2.5rem] text-center font-semibold">{beb.cantidad_actual}</span>
                              <button
                                onClick={() => void ajustarStockBebidaRapido(beb, 1)}
                                className="h-5 w-5 rounded bg-neutral-800 hover:bg-neutral-700 text-center font-bold"
                              >
                                +
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">{beb.stock_minimo}</td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badgeEstado(beb.estado_stock)}`}
                            >
                              {beb.estado_stock}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 font-semibold">${beb.precio_venta}</td>
                          <td className="px-3 py-2.5">${beb.precio_costo}</td>
                          <td className="px-3 py-2.5">{beb.temperatura_ideal}</td>
                          <td className="px-3 py-2.5 max-w-[160px] truncate text-neutral-400">
                            {beb.imagen ? (
                              <a href={beb.imagen} target="_blank" rel="noreferrer" className="text-sky-400 underline">
                                Ver link
                              </a>
                            ) : (
                              <span className="italic text-neutral-500">Vacío (editar para pegar)</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right space-x-1.5">
                            <button
                              onClick={() => setEditBebida({ modo: 'editar', origId: beb.id_bebida, item: { ...beb } })}
                              className="rounded bg-neutral-800 px-2 py-1 text-[11px] hover:bg-neutral-700"
                            >
                              Editar
                            </button>
                            <button
                              onClick={() => void eliminarBebida(beb.id_bebida)}
                              className="rounded bg-red-500/20 px-2 py-1 text-[11px] text-red-300 hover:bg-red-500/30"
                            >
                              Borrar
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* SECCIÓN 3: MENU_PRODUCTOS */}
            {(seccionActiva === 'todas' || seccionActiva === 'productos') && (
              <section className="rounded-2xl border border-neutral-800 bg-neutral-900/60 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800 px-4 py-3.5">
                  <div>
                    <h2 className="text-base font-bold text-emerald-400">3. Menu_Productos</h2>
                    <p className="text-xs text-neutral-400">
                      Carta de alimentos y combos. Edita Ingredientes_Clave (ej. INS-001:0.35,INS-006:0.08) y pega tus URLs de Imagen.
                    </p>
                  </div>
                  <button
                    onClick={() =>
                      setEditProducto({
                        modo: 'crear',
                        item: {
                          id_producto: `PRD-0${(data?.productos.length || 0) + 1}`,
                          nombre_producto: '',
                          categoria: 'Hamburguesas',
                          precio_venta: 150,
                          costo_estimado: 50,
                          temperatura_ideal: 'indiferente',
                          ingredientes_clave: '',
                          imagen: '',
                          descripcion: '',
                        },
                      })
                    }
                    className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-emerald-400"
                  >
                    + Agregar Platillo
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs whitespace-nowrap">
                    <thead className="bg-neutral-900 text-neutral-400 border-b border-neutral-800">
                      <tr>
                        <th className="px-3 py-2.5">ID_Producto</th>
                        <th className="px-3 py-2.5">Nombre_Producto</th>
                        <th className="px-3 py-2.5">Categoria</th>
                        <th className="px-3 py-2.5">Precio_Venta</th>
                        <th className="px-3 py-2.5">Costo_Estimado</th>
                        <th className="px-3 py-2.5">Margen_ganancia</th>
                        <th className="px-3 py-2.5">Temperatura_Ideal</th>
                        <th className="px-3 py-2.5">Ingredientes_Clave</th>
                        <th className="px-3 py-2.5">Imagen (URL)</th>
                        <th className="px-3 py-2.5">Descripcion</th>
                        <th className="px-3 py-2.5 text-right">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-800/80">
                      {productosFiltrados.map((prd) => {
                        const margenPct = ((prd.margen_ganancia ?? 0) * 100).toFixed(1)
                        return (
                          <tr key={prd.id_producto} className="hover:bg-neutral-800/40">
                            <td className="px-3 py-2.5 font-mono font-semibold text-emerald-300">{prd.id_producto}</td>
                            <td className="px-3 py-2.5 font-medium">{prd.nombre_producto}</td>
                            <td className="px-3 py-2.5 text-neutral-300">{prd.categoria}</td>
                            <td className="px-3 py-2.5 font-semibold">${prd.precio_venta}</td>
                            <td className="px-3 py-2.5">${prd.costo_estimado}</td>
                            <td className="px-3 py-2.5 font-mono text-emerald-300">{margenPct}%</td>
                            <td className="px-3 py-2.5">{prd.temperatura_ideal}</td>
                            <td
                              className="px-3 py-2.5 font-mono text-amber-200 max-w-[200px] truncate"
                              title={prd.ingredientes_clave}
                            >
                              {prd.ingredientes_clave || <span className="italic text-neutral-500">Sin receta</span>}
                            </td>
                            <td className="px-3 py-2.5 max-w-[140px] truncate">
                              {prd.imagen ? (
                                <a href={prd.imagen} target="_blank" rel="noreferrer" className="text-sky-400 underline">
                                  Ver link
                                </a>
                              ) : (
                                <span className="italic text-neutral-500">Vacío</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 max-w-[220px] truncate text-neutral-400" title={prd.descripcion}>
                              {prd.descripcion}
                            </td>
                            <td className="px-3 py-2.5 text-right space-x-1.5">
                              <button
                                onClick={() =>
                                  setEditProducto({ modo: 'editar', origId: prd.id_producto, item: { ...prd } })
                                }
                                className="rounded bg-neutral-800 px-2 py-1 text-[11px] hover:bg-neutral-700"
                              >
                                Editar
                              </button>
                              <button
                                onClick={() => void eliminarProducto(prd.id_producto)}
                                className="rounded bg-red-500/20 px-2 py-1 text-[11px] text-red-300 hover:bg-red-500/30"
                              >
                                Borrar
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}
      </main>

      {/* MODAL EDICIÓN INSUMO */}
      {editInsumo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-neutral-800 bg-neutral-900 p-5 space-y-4">
            <h3 className="text-base font-bold text-amber-400">
              {editInsumo.modo === 'crear' ? 'Nuevo Insumo' : `Editar ${editInsumo.item.id_insumo}`}
            </h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-neutral-400">ID_Insumo</span>
                <input
                  value={editInsumo.item.id_insumo}
                  onChange={(e) => setEditInsumo({ ...editInsumo, item: { ...editInsumo.item, id_insumo: e.target.value } })}
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Nombre_Insumo</span>
                <input
                  value={editInsumo.item.nombre_insumo}
                  onChange={(e) =>
                    setEditInsumo({ ...editInsumo, item: { ...editInsumo.item, nombre_insumo: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Categoria</span>
                <input
                  value={editInsumo.item.categoria}
                  onChange={(e) => setEditInsumo({ ...editInsumo, item: { ...editInsumo.item, categoria: e.target.value } })}
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Unidad</span>
                <input
                  value={editInsumo.item.unidad}
                  onChange={(e) => setEditInsumo({ ...editInsumo, item: { ...editInsumo.item, unidad: e.target.value } })}
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Stock_Actual</span>
                <input
                  type="number"
                  step="0.01"
                  value={editInsumo.item.stock_actual}
                  onChange={(e) =>
                    setEditInsumo({ ...editInsumo, item: { ...editInsumo.item, stock_actual: Number(e.target.value) } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Fecha_Caducidad (YYYY-MM-DD)</span>
                <input
                  type="date"
                  value={editInsumo.item.fecha_caducidad}
                  onChange={(e) =>
                    setEditInsumo({ ...editInsumo, item: { ...editInsumo.item, fecha_caducidad: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Costo_Anterior</span>
                <input
                  type="number"
                  step="0.01"
                  value={editInsumo.item.costo_anterior}
                  onChange={(e) =>
                    setEditInsumo({ ...editInsumo, item: { ...editInsumo.item, costo_anterior: Number(e.target.value) } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Costo_Actual</span>
                <input
                  type="number"
                  step="0.01"
                  value={editInsumo.item.costo_actual}
                  onChange={(e) =>
                    setEditInsumo({ ...editInsumo, item: { ...editInsumo.item, costo_actual: Number(e.target.value) } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="col-span-2 space-y-1">
                <span className="text-neutral-400">Descuento_Sugerido (%)</span>
                <input
                  type="number"
                  step="1"
                  value={editInsumo.item.descuento_sugerido}
                  onChange={(e) =>
                    setEditInsumo({
                      ...editInsumo,
                      item: { ...editInsumo.item, descuento_sugerido: Number(e.target.value) },
                    })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setEditInsumo(null)} className="rounded-lg bg-neutral-800 px-3.5 py-2 text-xs">
                Cancelar
              </button>
              <button
                disabled={guardando}
                onClick={() => void guardarInsumo()}
                className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-neutral-950 hover:bg-amber-400"
              >
                {guardando ? 'Guardando...' : 'Guardar Cambios'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL EDICIÓN BEBIDA */}
      {editBebida && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-neutral-800 bg-neutral-900 p-5 space-y-4">
            <h3 className="text-base font-bold text-sky-400">
              {editBebida.modo === 'crear' ? 'Nueva Bebida' : `Editar ${editBebida.item.id_bebida}`}
            </h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-neutral-400">ID_Bebida</span>
                <input
                  value={editBebida.item.id_bebida}
                  onChange={(e) => setEditBebida({ ...editBebida, item: { ...editBebida.item, id_bebida: e.target.value } })}
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Nombre_Producto</span>
                <input
                  value={editBebida.item.nombre_producto}
                  onChange={(e) =>
                    setEditBebida({ ...editBebida, item: { ...editBebida.item, nombre_producto: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Categoria</span>
                <input
                  value={editBebida.item.categoria}
                  onChange={(e) => setEditBebida({ ...editBebida, item: { ...editBebida.item, categoria: e.target.value } })}
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Unidad_Medida</span>
                <input
                  value={editBebida.item.unidad_medida}
                  onChange={(e) =>
                    setEditBebida({ ...editBebida, item: { ...editBebida.item, unidad_medida: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Cantidad_Actual</span>
                <input
                  type="number"
                  value={editBebida.item.cantidad_actual}
                  onChange={(e) =>
                    setEditBebida({ ...editBebida, item: { ...editBebida.item, cantidad_actual: Number(e.target.value) } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Stock_Minimo</span>
                <input
                  type="number"
                  value={editBebida.item.stock_minimo}
                  onChange={(e) =>
                    setEditBebida({ ...editBebida, item: { ...editBebida.item, stock_minimo: Number(e.target.value) } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Precio_Venta</span>
                <input
                  type="number"
                  step="0.5"
                  value={editBebida.item.precio_venta}
                  onChange={(e) =>
                    setEditBebida({ ...editBebida, item: { ...editBebida.item, precio_venta: Number(e.target.value) } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Precio_Costo</span>
                <input
                  type="number"
                  step="0.5"
                  value={editBebida.item.precio_costo}
                  onChange={(e) =>
                    setEditBebida({ ...editBebida, item: { ...editBebida.item, precio_costo: Number(e.target.value) } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Temperatura_Ideal</span>
                <select
                  value={editBebida.item.temperatura_ideal}
                  onChange={(e) =>
                    setEditBebida({ ...editBebida, item: { ...editBebida.item, temperatura_ideal: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                >
                  <option value="calor">calor</option>
                  <option value="frio">frio</option>
                  <option value="indiferente">indiferente</option>
                </select>
              </label>
              <label className="col-span-2 space-y-1">
                <span className="text-neutral-400">Imagen (Pega aquí el URL de la imagen)</span>
                <input
                  type="url"
                  placeholder="https://..."
                  value={editBebida.item.imagen}
                  onChange={(e) => setEditBebida({ ...editBebida, item: { ...editBebida.item, imagen: e.target.value } })}
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setEditBebida(null)} className="rounded-lg bg-neutral-800 px-3.5 py-2 text-xs">
                Cancelar
              </button>
              <button
                disabled={guardando}
                onClick={() => void guardarBebida()}
                className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-neutral-950 hover:bg-sky-400"
              >
                {guardando ? 'Guardando...' : 'Guardar Cambios'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL EDICIÓN PRODUCTO MENÚ */}
      {editProducto && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-neutral-800 bg-neutral-900 p-5 space-y-4">
            <h3 className="text-base font-bold text-emerald-400">
              {editProducto.modo === 'crear' ? 'Nuevo Platillo' : `Editar ${editProducto.item.id_producto}`}
            </h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-neutral-400">ID_Producto</span>
                <input
                  value={editProducto.item.id_producto}
                  onChange={(e) =>
                    setEditProducto({ ...editProducto, item: { ...editProducto.item, id_producto: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Nombre_Producto</span>
                <input
                  value={editProducto.item.nombre_producto}
                  onChange={(e) =>
                    setEditProducto({ ...editProducto, item: { ...editProducto.item, nombre_producto: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Categoria</span>
                <input
                  value={editProducto.item.categoria}
                  onChange={(e) =>
                    setEditProducto({ ...editProducto, item: { ...editProducto.item, categoria: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Temperatura_Ideal</span>
                <select
                  value={editProducto.item.temperatura_ideal}
                  onChange={(e) =>
                    setEditProducto({
                      ...editProducto,
                      item: { ...editProducto.item, temperatura_ideal: e.target.value },
                    })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                >
                  <option value="indiferente">indiferente</option>
                  <option value="calor">calor</option>
                  <option value="frio">frio</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Precio_Venta</span>
                <input
                  type="number"
                  step="0.5"
                  value={editProducto.item.precio_venta}
                  onChange={(e) =>
                    setEditProducto({ ...editProducto, item: { ...editProducto.item, precio_venta: Number(e.target.value) } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">Costo_Estimado</span>
                <input
                  type="number"
                  step="0.5"
                  value={editProducto.item.costo_estimado}
                  onChange={(e) =>
                    setEditProducto({
                      ...editProducto,
                      item: { ...editProducto.item, costo_estimado: Number(e.target.value) },
                    })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="col-span-2 space-y-1">
                <span className="text-neutral-400">Ingredientes_Clave (ej. INS-001:0.35,INS-006:0.08,BEB-001:1)</span>
                <input
                  value={editProducto.item.ingredientes_clave}
                  onChange={(e) =>
                    setEditProducto({
                      ...editProducto,
                      item: { ...editProducto.item, ingredientes_clave: e.target.value },
                    })
                  }
                  placeholder="INS-001:0.35,INS-006:0.08"
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2 font-mono"
                />
              </label>
              <label className="col-span-2 space-y-1">
                <span className="text-neutral-400">Imagen (Pega aquí el URL de la imagen)</span>
                <input
                  type="url"
                  placeholder="https://..."
                  value={editProducto.item.imagen}
                  onChange={(e) => setEditProducto({ ...editProducto, item: { ...editProducto.item, imagen: e.target.value } })}
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
              <label className="col-span-2 space-y-1">
                <span className="text-neutral-400">Descripcion</span>
                <textarea
                  rows={2}
                  value={editProducto.item.descripcion}
                  onChange={(e) =>
                    setEditProducto({ ...editProducto, item: { ...editProducto.item, descripcion: e.target.value } })
                  }
                  className="w-full rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 py-2"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setEditProducto(null)} className="rounded-lg bg-neutral-800 px-3.5 py-2 text-xs">
                Cancelar
              </button>
              <button
                disabled={guardando}
                onClick={() => void guardarProducto()}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-neutral-950 hover:bg-emerald-400"
              >
                {guardando ? 'Guardando...' : 'Guardar Cambios'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
