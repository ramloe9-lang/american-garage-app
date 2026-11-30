import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useMesa } from '../hooks/useMesa';

interface Producto {
  id: string | number;
  nombre: string;
  categoria?: string;
  precio?: number;
  precio_final?: number;
  precio_original?: number;
  [key: string]: any;
}

interface ItemCarrito {
  id: string | number;
  nombre: string;
  categoria: string;
  precio: number;
  cantidad: number;
  comentarios: string;
  subtotal: number;
}

interface RondaPedido {
  numeroRonda: number;
  items: ItemCarrito[];
  subtotalRonda: number;
  confirmadaEn?: string;
}

interface BotonOrdenarHeaderProps {
  productosDisponibles?: Producto[];
}

const PRIORIDAD_CATEGORIAS = [
  'combos',
  'combo',
  'alitas',
  'wings',
  'boneless',
  'burgers',
  'hamburguesas',
  'entradas',
  'snacks',
  'bebidas',
];

const obtenerPrecio = (prod: Producto): number => {
  return Number(prod.precio_final ?? prod.precio_original ?? prod.precio ?? 0);
};

const normalizarCategoria = (cat?: string): string => {
  const limpia = String(cat ?? '').trim();
  return limpia || 'Otros';
};

const formatearHoraRonda = (fechaIso?: string): string => {
  if (!fechaIso) return '';
  const fecha = new Date(fechaIso);
  if (Number.isNaN(fecha.getTime())) return '';
  return fecha.toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
  });
};

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_URL ||
  'https://american-garage-app.onrender.com';

export function BotonOrdenarHeader({ productosDisponibles = [] }: BotonOrdenarHeaderProps) {
  const mesa = useMesa();
  const [mostrarCatalogo, setMostrarCatalogo] = useState(false);
  const [mostrarResumen, setMostrarResumen] = useState(false);
  const [productoSeleccionado, setProductoSeleccionado] = useState<Producto | null>(null);
  const [categoriaActivaModal, setCategoriaActivaModal] = useState<string>('Todas');

  const [mostrarRevisionRonda, setMostrarRevisionRonda] = useState(false);
  const [mostrarConfirmacionEnvio, setMostrarConfirmacionEnvio] = useState(false);
  const [mostrarCuentaFinalizada, setMostrarCuentaFinalizada] = useState(false);
  const [mostrarAvisoPendientesPorConfirmar, setMostrarAvisoPendientesPorConfirmar] =
    useState(false);

  const [cantidad, setCantidad] = useState<number>(1);
  const [comentarios, setComentarios] = useState<string>('');

  const [metodoPago, setMetodoPago] = useState<'Efectivo' | 'Tarjeta (Terminal)'>('Efectivo');

  const [enviandoCocina, setEnviandoCocina] = useState<boolean>(false);
  const [finalizandoCuenta, setFinalizandoCuenta] = useState<boolean>(false);

  const [carrito, setCarrito] = useState<ItemCarrito[]>([]);
  const [rondasConfirmadas, setRondasConfirmadas] = useState<RondaPedido[]>([]);

  const cargarCuentaMesa = useCallback(async () => {
    if (!mesa) {
      setRondasConfirmadas([]);
      return;
    }

    try {
      const res = await fetch(
        `${API_BASE}/api/v1/cocina/cuentas/${encodeURIComponent(String(mesa))}?t=${Date.now()}`,
        { cache: 'no-store' }
      );
      if (!res.ok) return;
      const data = await res.json();
      const rondasServidor = Array.isArray(data.rondas) ? data.rondas : [];
      setRondasConfirmadas(rondasServidor);

      if (rondasServidor.length === 0) {
        localStorage.removeItem(`cuenta_mesa_${mesa}`);
        localStorage.removeItem(`carrito_pedidos_mesa_${mesa}`);
        setCarrito((carritoActual) => {
          if (carritoActual.length === 0) {
            setMostrarResumen(false);
          }
          return carritoActual;
        });
      }
    } catch (err) {
      console.error('Error al cargar la cuenta de la mesa:', err);
    }
  }, [mesa]);

  useEffect(() => {
    setCarrito([]);
    localStorage.removeItem('carrito_pedidos');
    if (mesa) {
      localStorage.removeItem(`carrito_pedidos_mesa_${mesa}`);
      localStorage.removeItem(`cuenta_mesa_${mesa}`);
    }
    cargarCuentaMesa();
  }, [mesa, cargarCuentaMesa]);

  useEffect(() => {
    if (!mesa) return;

    const interval = setInterval(() => {
      cargarCuentaMesa();
    }, 3000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        cargarCuentaMesa();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [mesa, cargarCuentaMesa]);

  const categoriasOrdenadas = useMemo(() => {
    const encontradas = new Map<string, string>();
    for (const prod of productosDisponibles) {
      const cat = normalizarCategoria(prod.categoria);
      const clave = cat.toLowerCase();
      if (!encontradas.has(clave)) {
        encontradas.set(clave, cat);
      }
    }

    return Array.from(encontradas.entries())
      .sort(([keyA, labelA], [keyB, labelB]) => {
        const idxA = PRIORIDAD_CATEGORIAS.findIndex((p) => keyA.includes(p));
        const idxB = PRIORIDAD_CATEGORIAS.findIndex((p) => keyB.includes(p));
        const rankA = idxA === -1 ? 999 : idxA;
        const rankB = idxB === -1 ? 999 : idxB;
        if (rankA !== rankB) return rankA - rankB;
        return labelA.localeCompare(labelB, 'es');
      })
      .map(([, label]) => label);
  }, [productosDisponibles]);

  const gruposProductos = useMemo(() => {
    const filtrados =
      categoriaActivaModal === 'Todas'
        ? productosDisponibles
        : productosDisponibles.filter(
            (p) =>
              normalizarCategoria(p.categoria).toLowerCase() ===
              categoriaActivaModal.toLowerCase()
          );

    const mapa = new Map<string, Producto[]>();
    for (const prod of filtrados) {
      const cat = normalizarCategoria(prod.categoria);
      const lista = mapa.get(cat) || [];
      lista.push(prod);
      mapa.set(cat, lista);
    }

    const ordenClaves =
      categoriaActivaModal === 'Todas'
        ? categoriasOrdenadas.filter((c) => mapa.has(c))
        : Array.from(mapa.keys());

    return ordenClaves.map((categoria) => ({
      categoria,
      items: mapa.get(categoria) || [],
    }));
  }, [productosDisponibles, categoriaActivaModal, categoriasOrdenadas]);

  const abrirPersonalizacion = (prod: Producto) => {
    setProductoSeleccionado(prod);
    setCantidad(1);
    setComentarios('');
  };

  const agregarAlCarrito = () => {
    if (!productoSeleccionado) return;

    const precioUnitario = obtenerPrecio(productoSeleccionado);

    const nuevoItem: ItemCarrito = {
      id: productoSeleccionado.id,
      nombre: productoSeleccionado.nombre,
      categoria: normalizarCategoria(productoSeleccionado.categoria),
      precio: precioUnitario,
      cantidad,
      comentarios,
      subtotal: precioUnitario * cantidad,
    };

    setCarrito((prev) => [...prev, nuevoItem]);
    setProductoSeleccionado(null);
  };

  const eliminarDelCarrito = (index: number) => {
    setCarrito((prev) => prev.filter((_, i) => i !== index));
  };

  const subtotalCarritoActual = carrito.reduce((acc, item) => acc + item.subtotal, 0);
  const totalRondasConfirmadas = rondasConfirmadas.reduce(
    (acc, ronda) => acc + ronda.subtotalRonda,
    0
  );
  const totalGeneralCuenta = totalRondasConfirmadas + subtotalCarritoActual;
  const totalItemsEnCuenta =
    carrito.length + rondasConfirmadas.reduce((acc, ronda) => acc + ronda.items.length, 0);
  const siguienteRondaEstimada = rondasConfirmadas.length + 1;

  const validarMesaActiva = (): boolean => {
    if (!mesa) {
      alert('⚠️ Para poder ordenar, debes escanear el código QR impreso en tu mesa.');
      return false;
    }
    return true;
  };

  const abrirCatalogo = () => {
    if (!validarMesaActiva()) return;
    setCategoriaActivaModal('Todas');
    cargarCuentaMesa();
    setMostrarCatalogo(true);
  };

  const solicitarRevisionPedido = () => {
    if (!validarMesaActiva()) return;
    if (carrito.length === 0 || enviandoCocina) return;
    setMostrarRevisionRonda(true);
  };

  const confirmarPedido = async () => {
    if (!validarMesaActiva()) return;
    if (carrito.length === 0 || enviandoCocina) return;

    setEnviandoCocina(true);

    try {
      let numeroRonda = rondasConfirmadas.length + 1;
      try {
        const cuentaRes = await fetch(
          `${API_BASE}/api/v1/cocina/cuentas/${encodeURIComponent(String(mesa))}?t=${Date.now()}`,
          { cache: 'no-store' }
        );
        if (cuentaRes.ok) {
          const cuentaData = await cuentaRes.json();
          if (typeof cuentaData.siguiente_numero_ronda === 'number') {
            numeroRonda = cuentaData.siguiente_numero_ronda;
          }
        }
      } catch {
        // Respaldo con conteo local
      }

      const resCocina = await fetch(`${API_BASE}/api/v1/cocina/comandas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mesa: String(mesa),
          numero_ronda: numeroRonda,
          items: carrito.map((item) => ({
            producto_id: String(item.id),
            nombre: item.nombre,
            cantidad: item.cantidad,
            categoria: item.categoria,
            notas: item.comentarios || null,
          })),
        }),
      });

      if (!resCocina.ok) {
        throw new Error(`Error al enviar comanda (${resCocina.status})`);
      }

      const resCuenta = await fetch(
        `${API_BASE}/api/v1/cocina/cuentas/${encodeURIComponent(String(mesa))}/rondas`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: carrito.map((item) => ({
              producto_id: String(item.id),
              nombre: item.nombre,
              categoria: item.categoria,
              precio: item.precio,
              cantidad: item.cantidad,
              comentarios: item.comentarios,
              subtotal: item.subtotal,
            })),
            subtotal_ronda: subtotalCarritoActual,
          }),
        }
      );

      if (!resCuenta.ok) {
        throw new Error(`Error al registrar ronda en cuenta (${resCuenta.status})`);
      }

      const cuentaActualizada = await resCuenta.json();
      if (Array.isArray(cuentaActualizada.rondas)) {
        setRondasConfirmadas(cuentaActualizada.rondas);
      } else {
        setRondasConfirmadas((prev) => [
          ...prev,
          {
            numeroRonda,
            items: carrito,
            subtotalRonda: subtotalCarritoActual,
            confirmadaEn: new Date().toISOString(),
          },
        ]);
      }

      setCarrito([]);
      localStorage.removeItem('carrito_pedidos');
      setMostrarRevisionRonda(false);
      setMostrarConfirmacionEnvio(true);
    } catch (err) {
      console.error(err);
      alert('⚠️ No se pudo enviar la ronda a cocina. Intenta de nuevo.');
    } finally {
      setEnviandoCocina(false);
    }
  };

  const finalizarCuenta = async () => {
    if (!validarMesaActiva() || finalizandoCuenta) return;

    if (carrito.length > 0) {
      setMostrarAvisoPendientesPorConfirmar(true);
      return;
    }

    if (rondasConfirmadas.length === 0) return;

    setFinalizandoCuenta(true);

    try {
      const metodoApi = metodoPago === 'Efectivo' ? 'efectivo' : 'tarjeta';
      const resCierre = await fetch(
        `${API_BASE}/api/v1/cocina/cuentas/${encodeURIComponent(
          String(mesa)
        )}?metodo_pago=${encodeURIComponent(metodoApi)}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ metodo_pago: metodoApi }),
        }
      );

      if (!resCierre.ok) {
        throw new Error(`Error al cerrar cuenta (${resCierre.status})`);
      }

      setCarrito([]);
      setRondasConfirmadas([]);
      localStorage.removeItem('carrito_pedidos');
      if (mesa) {
        localStorage.removeItem(`cuenta_mesa_${mesa}`);
        localStorage.removeItem(`carrito_pedidos_mesa_${mesa}`);
      }
      setMostrarResumen(false);
      setMostrarCatalogo(false);
      setMostrarCuentaFinalizada(true);
    } catch (err) {
      console.error(err);
      alert('⚠️ Hubo un problema al finalizar la cuenta. Intenta de nuevo.');
    } finally {
      setFinalizandoCuenta(false);
    }
  };

  const horaActualRevision = new Date().toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <>
      <button
        type="button"
        onClick={abrirCatalogo}
        className="bg-emerald-500 hover:bg-emerald-400 text-neutral-950 text-sm sm:text-base font-extrabold px-5 py-2.5 rounded-2xl transition-transform active:scale-95 flex items-center gap-2 shadow-xl border-2 border-emerald-300/70 cursor-pointer"
      >
        <span className="text-lg leading-none" aria-hidden="true">
          🛒
        </span>
        <span>Ordenar ya</span>
        {totalItemsEnCuenta > 0 && (
          <span className="bg-neutral-950 text-emerald-300 text-xs font-black px-2 py-0.5 rounded-full">
            {totalItemsEnCuenta}
          </span>
        )}
      </button>

      {mesa && totalItemsEnCuenta > 0 && !mostrarCatalogo && !mostrarResumen && (
        <button
          type="button"
          onClick={abrirCatalogo}
          className="fixed bottom-5 right-5 z-40 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-extrabold text-sm px-5 py-3.5 rounded-2xl shadow-2xl border-2 border-emerald-200 flex items-center gap-2.5 transition-transform active:scale-95 cursor-pointer"
        >
          <span className="text-lg leading-none" aria-hidden="true">
            🛒
          </span>
          <span>Ordenar / Ver cuenta</span>
          <span className="bg-neutral-950 text-emerald-300 text-xs font-black px-2.5 py-0.5 rounded-full">
            ${totalGeneralCuenta.toFixed(2)}
          </span>
        </button>
      )}

      {mostrarCatalogo && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex justify-center items-center p-4">
          <div className="bg-neutral-900 border border-neutral-800 w-full max-w-lg rounded-2xl p-5 max-h-[88vh] flex flex-col relative shadow-2xl">
            <div className="flex justify-between items-center mb-3 pb-2 border-b border-neutral-800">
              <div>
                <h2 className="text-lg font-bold text-yellow-400">Selecciona tus platillos</h2>
                {rondasConfirmadas.length > 0 && (
                  <p className="text-[11px] text-neutral-400">
                    Cuenta abierta: ${totalRondasConfirmadas.toFixed(2)} ({rondasConfirmadas.length}{' '}
                    {rondasConfirmadas.length === 1 ? 'ronda' : 'rondas'})
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setMostrarCatalogo(false)}
                className="text-neutral-400 hover:text-white text-xl font-bold p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            {categoriasOrdenadas.length > 0 && (
              <div className="flex gap-1.5 overflow-x-auto pb-2.5 mb-2 border-b border-neutral-800/80 shrink-0">
                {['Todas', ...categoriasOrdenadas].map((cat) => {
                  const activa = categoriaActivaModal.toLowerCase() === cat.toLowerCase();
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoriaActivaModal(cat)}
                      className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition cursor-pointer ${
                        activa
                          ? 'bg-yellow-400 text-neutral-950 shadow'
                          : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700 border border-neutral-700/60'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="space-y-4 overflow-y-auto pr-1 flex-1 mb-4">
              {gruposProductos.length > 0 ? (
                gruposProductos.map((grupo) => (
                  <div key={grupo.categoria} className="space-y-2">
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-yellow-400/90 px-1 sticky top-0 bg-neutral-900 py-1 z-10">
                      {grupo.categoria}
                    </h3>
                    <div className="space-y-2">
                      {grupo.items.map((prod: Producto) => {
                        const precioProd = obtenerPrecio(prod);
                        return (
                          <div
                            key={prod.id}
                            onClick={() => abrirPersonalizacion(prod)}
                            className="bg-neutral-800/60 hover:bg-neutral-800 border border-neutral-700/50 p-3 rounded-xl cursor-pointer flex justify-between items-center transition-colors"
                          >
                            <div>
                              <p className="font-semibold text-white text-sm">{prod.nombre}</p>
                              <p className="text-xs text-yellow-400 font-bold mt-0.5">
                                ${precioProd.toFixed(2)}
                              </p>
                            </div>
                            <span className="text-xs bg-yellow-500 hover:bg-yellow-400 text-neutral-950 font-bold px-2.5 py-1 rounded-lg">
                              + Agregar
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-neutral-400 text-center py-6 text-sm">
                  No hay productos disponibles por el momento.
                </p>
              )}
            </div>

            {(carrito.length > 0 || rondasConfirmadas.length > 0) && (
              <div className="space-y-2 pt-2 border-t border-neutral-800 shrink-0">
                {carrito.length > 0 && (
                  <button
                    type="button"
                    onClick={solicitarRevisionPedido}
                    disabled={enviandoCocina}
                    className="w-full bg-yellow-500 hover:bg-yellow-400 disabled:opacity-60 text-neutral-950 font-extrabold py-2.5 rounded-xl text-xs transition-colors shadow-lg flex justify-between px-4 items-center cursor-pointer"
                  >
                    <span>
                      {enviandoCocina
                        ? 'Enviando a cocina...'
                        : `Confirmar pedido ($${subtotalCarritoActual.toFixed(2)})`}
                    </span>
                    <span className="bg-black/15 px-2 py-0.5 rounded-full text-[11px]">
                      {carrito.length} {carrito.length === 1 ? 'item' : 'items'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    cargarCuentaMesa();
                    setMostrarCatalogo(false);
                    setMostrarResumen(true);
                  }}
                  className="w-full bg-green-600 hover:bg-green-500 text-white font-extrabold py-2.5 rounded-xl text-xs transition-colors shadow-lg flex justify-between px-4 items-center cursor-pointer"
                >
                  <span>Ver cuenta / Finalizar cuenta</span>
                  <span className="bg-white/20 px-2 py-0.5 rounded-full text-xs">
                    ${totalGeneralCuenta.toFixed(2)}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {mostrarRevisionRonda && (
        <div className="fixed inset-0 bg-black/90 backdrop-blur-sm z-[75] flex justify-center items-center p-4">
          <div className="bg-neutral-900 border border-yellow-500/40 w-full max-w-md rounded-2xl p-5 relative shadow-2xl space-y-4">
            <div className="pb-2 border-b border-neutral-800">
              <p className="text-[11px] font-bold uppercase tracking-wider text-yellow-400">
                Mesa {mesa} · Ronda #{siguienteRondaEstimada} · {horaActualRevision}
              </p>
              <h3 className="text-base font-bold text-white mt-0.5">Confirmar envío a cocina</h3>
              <p className="text-xs text-neutral-400 mt-0.5">
                Revisa que los productos correspondan a tu mesa antes de mandar la ronda.
              </p>
            </div>

            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {carrito.map((item, idx) => (
                <div
                  key={`${item.id}-${idx}`}
                  className="bg-neutral-800/80 border border-neutral-700/60 p-2.5 rounded-xl text-xs"
                >
                  <div className="flex justify-between items-center text-white font-semibold">
                    <span>
                      <strong className="text-yellow-400 mr-1">{item.cantidad}x</strong>
                      {item.nombre}
                    </span>
                    <span className="text-neutral-300">${item.subtotal.toFixed(2)}</span>
                  </div>
                  {item.comentarios && item.comentarios.trim() !== '' && (
                    <p className="text-[11px] text-amber-300 mt-1">
                      Nota: {item.comentarios.trim()}
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div className="flex justify-between items-center pt-2 border-t border-neutral-800 text-sm font-bold">
              <span className="text-neutral-300">Subtotal ronda:</span>
              <span className="text-green-400">${subtotalCarritoActual.toFixed(2)}</span>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={enviandoCocina}
                onClick={() => setMostrarRevisionRonda(false)}
                className="w-1/2 bg-neutral-800 hover:bg-neutral-700 text-white font-bold py-2.5 rounded-xl text-xs transition-colors cursor-pointer"
              >
                Volver a editar
              </button>
              <button
                type="button"
                disabled={enviandoCocina}
                onClick={confirmarPedido}
                className="w-1/2 bg-yellow-500 hover:bg-yellow-400 disabled:opacity-60 text-neutral-950 font-bold py-2.5 rounded-xl text-xs transition-colors shadow-lg cursor-pointer"
              >
                {enviandoCocina ? 'Enviando...' : 'Confirmar envío'}
              </button>
            </div>
          </div>
        </div>
      )}

      {productoSeleccionado && (
        <div className="fixed inset-0 bg-black/90 backdrop-blur-sm z-[60] flex justify-center items-center p-4">
          <div className="bg-neutral-900 border border-neutral-800 w-full max-w-md rounded-2xl p-5 relative shadow-2xl">
            <button
              type="button"
              onClick={() => setProductoSeleccionado(null)}
              className="absolute top-4 right-4 text-neutral-400 hover:text-white text-xl font-bold cursor-pointer"
            >
              ✕
            </button>

            <h3 className="text-base font-bold text-white mb-1">{productoSeleccionado.nombre}</h3>
            <p className="text-xs text-yellow-400 font-semibold mb-4">
              Precio unitario: ${obtenerPrecio(productoSeleccionado).toFixed(2)}
            </p>

            <div className="flex items-center justify-between mb-4 bg-neutral-800 p-3 rounded-xl border border-neutral-700/50">
              <span className="text-sm font-medium text-gray-200">Cantidad:</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setCantidad(Math.max(1, cantidad - 1))}
                  className="w-8 h-8 bg-neutral-700 rounded-lg font-bold text-white hover:bg-neutral-600 text-base cursor-pointer"
                >
                  -
                </button>
                <span className="font-bold text-white text-base">{cantidad}</span>
                <button
                  type="button"
                  onClick={() => setCantidad(cantidad + 1)}
                  className="w-8 h-8 bg-neutral-700 rounded-lg font-bold text-white hover:bg-neutral-600 text-base cursor-pointer"
                >
                  +
                </button>
              </div>
            </div>

            <div className="mb-5">
              <label className="block text-xs font-medium text-gray-300 mb-1.5">
                Notas especiales (ej. sin cebolla, aderezo extra...):
              </label>
              <textarea
                value={comentarios}
                onChange={(e) => setComentarios(e.target.value)}
                placeholder="Escribe aquí tus especificaciones..."
                className="w-full bg-neutral-800 border border-neutral-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-yellow-500 resize-none h-20"
              />
            </div>

            <button
              type="button"
              onClick={agregarAlCarrito}
              className="w-full bg-yellow-500 hover:bg-yellow-400 text-neutral-950 font-bold py-2.5 rounded-xl text-sm transition-colors shadow-lg cursor-pointer"
            >
              Añadir a la orden (${(obtenerPrecio(productoSeleccionado) * cantidad).toFixed(2)})
            </button>
          </div>
        </div>
      )}

      {mostrarResumen && (
        <div className="fixed inset-0 bg-black/90 backdrop-blur-sm z-[70] flex justify-center items-center p-4">
          <div className="bg-neutral-900 border border-neutral-800 w-full max-w-md rounded-2xl p-5 max-h-[85vh] flex flex-col relative shadow-2xl">
            <div className="flex justify-between items-center mb-3 pb-2 border-b border-neutral-800">
              <h2 className="text-lg font-bold text-yellow-400">Cuenta de la Mesa {mesa}</h2>
              <button
                type="button"
                onClick={() => setMostrarResumen(false)}
                className="text-neutral-400 hover:text-white text-xl font-bold p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3 overflow-y-auto pr-1 flex-1 mb-3">
              {rondasConfirmadas.map((ronda) => {
                const horaRonda = formatearHoraRonda(ronda.confirmadaEn);
                return (
                  <div
                    key={ronda.numeroRonda}
                    className="bg-neutral-800/40 p-3 rounded-xl border border-neutral-700/40 space-y-2"
                  >
                    <div className="flex justify-between items-center">
                      <span className="text-xs font-bold text-green-400">
                        ✓ Ronda #{ronda.numeroRonda} confirmada
                        {horaRonda ? ` · ${horaRonda}` : ''}
                      </span>
                      <span className="text-xs font-bold text-neutral-300">
                        ${ronda.subtotalRonda.toFixed(2)}
                      </span>
                    </div>
                    {ronda.items.map((item, idx) => (
                      <div key={idx} className="text-xs text-neutral-200 flex justify-between">
                        <span>
                          {item.cantidad}x {item.nombre}
                          {item.comentarios ? ` (${item.comentarios})` : ''}
                        </span>
                        <span className="text-neutral-400">${item.subtotal.toFixed(2)}</span>
                      </div>
                    ))}
                  </div>
                );
              })}

              {carrito.map((item, index) => (
                <div
                  key={index}
                  className="bg-neutral-800/80 p-3 rounded-xl border border-yellow-500/30 flex justify-between items-start"
                >
                  <div>
                    <span className="text-[10px] uppercase font-bold text-yellow-400 block mb-0.5">
                      Por confirmar
                    </span>
                    <p className="font-bold text-white text-sm">
                      {item.cantidad}x {item.nombre}
                    </p>
                    {item.comentarios && (
                      <p className="text-xs text-neutral-400 italic mt-0.5">
                        Nota: {item.comentarios}
                      </p>
                    )}
                    <p className="text-xs text-yellow-400 font-bold mt-1">
                      ${item.subtotal.toFixed(2)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => eliminarDelCarrito(index)}
                    className="text-red-400 hover:text-red-300 text-xs font-bold px-2 py-1 bg-red-500/10 rounded-lg cursor-pointer"
                  >
                    Quitar
                  </button>
                </div>
              ))}
            </div>

            <div className="bg-neutral-800/50 border border-neutral-700/50 p-3 rounded-xl mb-3">
              <label className="block text-xs font-bold text-gray-300 mb-2">
                💳 Método de pago para finalizar cuenta:
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['Efectivo', 'Tarjeta (Terminal)'] as const).map((metodo) => (
                  <button
                    key={metodo}
                    type="button"
                    onClick={() => setMetodoPago(metodo)}
                    className={`py-2 px-1 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      metodoPago === metodo
                        ? 'bg-yellow-500 text-neutral-950 border-yellow-400 shadow-md'
                        : 'bg-neutral-800 text-neutral-400 border-neutral-700 hover:border-neutral-600'
                    }`}
                  >
                    {metodo}
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-neutral-800 pt-3 mb-4">
              <div className="flex justify-between text-white font-bold text-base">
                <span>Total acumulado:</span>
                <span className="text-yellow-400">${totalGeneralCuenta.toFixed(2)}</span>
              </div>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                Pago seleccionado: <span className="text-white font-semibold">{metodoPago}</span>
              </p>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setMostrarResumen(false);
                  setMostrarCatalogo(true);
                }}
                className="w-1/2 bg-neutral-800 hover:bg-neutral-700 text-white font-bold py-2.5 rounded-xl text-xs transition-colors cursor-pointer"
              >
                Seguir pidiendo
              </button>
              <button
                type="button"
                onClick={finalizarCuenta}
                disabled={finalizandoCuenta}
                className="w-1/2 bg-green-600 hover:bg-green-500 disabled:opacity-60 text-white font-bold py-2.5 rounded-xl text-xs transition-colors shadow-lg cursor-pointer"
              >
                {finalizandoCuenta ? 'Finalizando...' : 'Finalizar cuenta 🧾'}
              </button>
            </div>
          </div>
        </div>
      )}

      {mostrarAvisoPendientesPorConfirmar && (
        <div className="fixed inset-0 bg-black/85 backdrop-blur-sm z-[82] flex justify-center items-center p-4">
          <div className="bg-neutral-900 border border-amber-500/50 w-full max-w-sm rounded-2xl p-6 text-center shadow-2xl">
            <div className="w-12 h-12 rounded-full bg-amber-500/20 text-amber-400 flex items-center justify-center text-2xl mx-auto mb-3">
              !
            </div>
            <h3 className="text-base font-bold text-white mb-1">Pedidos sin confirmar</h3>
            <p className="text-sm text-neutral-200 mb-5">
              No puedes finalizar la cuenta aún tienes pedidos por confirmar.
            </p>
            <button
              type="button"
              onClick={() => {
                setMostrarAvisoPendientesPorConfirmar(false);
                setMostrarResumen(false);
                setMostrarCatalogo(true);
              }}
              className="w-full bg-amber-400 hover:bg-amber-300 text-neutral-950 font-bold py-2.5 rounded-xl text-xs transition-colors cursor-pointer"
            >
              Aceptar
            </button>
          </div>
        </div>
      )}

      {mostrarConfirmacionEnvio && (
        <div className="fixed inset-0 bg-black/85 backdrop-blur-sm z-[80] flex justify-center items-center p-4">
          <div className="bg-neutral-900 border border-green-500/40 w-full max-w-sm rounded-2xl p-6 text-center shadow-2xl">
            <div className="w-12 h-12 rounded-full bg-green-500/20 text-green-400 flex items-center justify-center text-2xl mx-auto mb-3">
              ✓
            </div>
            <h3 className="text-base font-bold text-white mb-1">¡Listo!</h3>
            <p className="text-sm text-neutral-200 mb-5">
              Tu pedido ha sido confirmado y enviado correctamente!
            </p>
            <button
              type="button"
              onClick={() => setMostrarConfirmacionEnvio(false)}
              className="w-full bg-green-600 hover:bg-green-500 text-white font-bold py-2.5 rounded-xl text-xs transition-colors cursor-pointer"
            >
              Aceptar
            </button>
          </div>
        </div>
      )}

      {mostrarCuentaFinalizada && (
        <div className="fixed inset-0 bg-black/85 backdrop-blur-sm z-[85] flex justify-center items-center p-4">
          <div className="bg-neutral-900 border border-green-500/40 w-full max-w-sm rounded-2xl p-6 text-center shadow-2xl">
            <div className="w-12 h-12 rounded-full bg-green-500/20 text-green-400 flex items-center justify-center text-2xl mx-auto mb-3">
              ✓
            </div>
            <h3 className="text-base font-bold text-white mb-1">¡Cuenta finalizada!</h3>
            <p className="text-sm text-neutral-200 mb-5">
              Tu cuenta ha sido finalizada correctamente, en un momento vendrá el mesero a
              entregártela.
            </p>
            <button
              type="button"
              onClick={() => setMostrarCuentaFinalizada(false)}
              className="w-full bg-green-600 hover:bg-green-500 text-white font-bold py-2.5 rounded-xl text-xs transition-colors cursor-pointer"
            >
              Aceptar
            </button>
          </div>
        </div>
      )}
    </>
  );
}
