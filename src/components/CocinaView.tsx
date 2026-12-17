import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  descargarPdfRegistroDia,
  descargarPdfTodosLosRegistros,
  RegistroDiaVenta,
} from "../lib/pdfRegistroVentas";
import { imprimirTicketCuenta58mm } from "../lib/ticket58mm";

export type TipoEstacion = "alimento" | "bebida";
export type FiltroEstacion = "todos" | "alimento" | "bebida";
export type VistaActiva =
  | FiltroEstacion
  | "estatus_mesas"
  | "cuentas"
  | "registro_ventas";
export type MetodoPago = "efectivo" | "tarjeta";

export interface ItemComanda {
  id: string;
  producto_id: string;
  nombre: string;
  cantidad: number;
  categoria: string;
  notas: string | null;
  tipo: TipoEstacion;
  listo: boolean;
  completado_en: string | null;
  entregado?: boolean;
  entregado_en?: string | null;
  ya_entregado_antes?: boolean;
}

export interface Comanda {
  id: string;
  mesa: string;
  numero_ronda: number;
  cuenta_id?: string;
  numero_cuenta?: number;
  creada_en: string;
  items: ItemComanda[];
  completada_total: boolean;
  ultima_actualizacion: string;
}

export interface EntregaPendienteMesa {
  id: string;
  comanda_id: string;
  mesa: string;
  numero_ronda: number;
  cuenta_id?: string;
  numero_cuenta?: number;
  estacion: FiltroEstacion;
  listo_en: string;
  items: ItemComanda[];
}

export interface LlamadoMesero {
  id: string;
  mesa: string;
  motivo: string;
  creado_en: string;
  atendido: boolean;
  atendido_en: string | null;
}

export interface RegistroEntregaAnterior {
  id: string;
  comanda_id: string;
  mesa: string;
  numero_ronda: number;
  cuenta_id?: string;
  numero_cuenta?: number;
  estacion: FiltroEstacion;
  items: ItemComanda[];
  listo_en: string;
  entregado_en: string;
}

export interface EstatusMesasResponse {
  entregas_pendientes: EntregaPendienteMesa[];
  llamados_activos: LlamadoMesero[];
  llamados_atendidos: LlamadoMesero[];
  ordenes_anteriores: RegistroEntregaAnterior[];
}

export interface ItemRondaCuentaCobro {
  producto_id: string;
  nombre: string;
  categoria: string;
  precio: number;
  cantidad: number;
  comentarios?: string;
  subtotal: number;
}

export interface RondaCuentaCobro {
  numeroRonda: number;
  items: ItemRondaCuentaCobro[];
  subtotalRonda: number;
  confirmadaEn?: string;
}

export interface CuentaPorCobrar {
  id: string;
  mesa: string;
  cuenta_id: string;
  numero_cuenta?: number;
  rondas: RondaCuentaCobro[];
  subtotal: number;
  metodo_pago?: MetodoPago;
  solicitada_en: string;
}

interface EstadoCobroLocal {
  propinaMonto: number;
  tipoPropina: "ninguna" | "10" | "20" | "perso";
  montoPersoTexto: string;
  metodoPago: MetodoPago;
}

export interface ProductoMasVendidoInfo {
  nombre: string;
  cantidad: number;
}

export interface ResumenDiaResponse {
  fecha_operativa: string;
  fecha_operativa_etiqueta: string;
  numero_reinicio_dia: number;
  reinicios_realizados_hoy: number;
  cantidad_cuentas: number;
  subtotal_ventas: number;
  propinas_totales: number;
  total_general: number;
  total_efectivo: number;
  total_tarjeta: number;
  producto_mas_vendido: ProductoMasVendidoInfo | null;
  alimento_mas_vendido: ProductoMasVendidoInfo | null;
  bebida_mas_vendido: ProductoMasVendidoInfo | null;
  combo_mas_vendido: ProductoMasVendidoInfo | null;
}

export interface RegistroVentasResponse {
  mes_nombre: string;
  anio: number;
  dias_restantes_reseteo: number;
  alerta_reinicio_proximo: boolean;
  registros: RegistroDiaVenta[];
}

export interface UmbralesTiempo {
  verdeMaxMin: number;
  amarilloMaxMin: number;
}

export interface EstadoTiempo {
  minutos: number;
  label: string;
  bgBarra: string;
  bordeTarjeta: string;
  badgeTexto: string;
  porcentaje: number;
}

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_URL ||
  "https://american-garage-app.onrender.com";

const AUTH_API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env
    ?.VITE_API_BASE_URL?.replace(/\/+$/, "") ||
  "https://dynamic-menu-api.onrender.com";

const STORAGE_FILTRO_KEY = "visiak_cocina_filtro_estacion";
const PIN_STORAGE_KEY = "visiak_pin_session_v1";

type RolPin = "usuario" | "admin";

interface PinSession {
  token: string;
  role: RolPin;
  negocioId: string;
  expiraEn: number;
}

function leerSesionPin(): PinSession | null {
  try {
    const raw = sessionStorage.getItem(PIN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PinSession;
    if (!parsed?.token || !parsed?.role) return null;
    const ahoraSeg = Math.floor(Date.now() / 1000);
    if (parsed.expiraEn && parsed.expiraEn <= ahoraSeg) {
      sessionStorage.removeItem(PIN_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function guardarSesionPin(sesion: PinSession): void {
  try {
    sessionStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(sesion));
  } catch {
    /* noop */
  }
}

function limpiarSesionPin(): void {
  try {
    sessionStorage.removeItem(PIN_STORAGE_KEY);
  } catch {
    /* noop */
  }
}

function headersConPin(extra: Record<string, string> = {}): Record<string, string> {
  const sesion = leerSesionPin();
  const headers: Record<string, string> = { ...extra };
  if (sesion?.token) {
    headers["X-Pin-Token"] = sesion.token;
  }
  return headers;
}

function formatoMoneda(valor: number): string {
  return valor.toLocaleString("es-MX", {
    style: "currency",
    currency: "MXN",
    minimumFractionDigits: 2,
  });
}

function formatoHoraCorta(fechaIso?: string | null): string {
  if (!fechaIso) return "";
  const fecha = new Date(fechaIso);
  if (Number.isNaN(fecha.getTime())) return "";
  return fecha.toLocaleTimeString("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatoMasVendido(info?: ProductoMasVendidoInfo | null): string {
  if (!info || !info.nombre) return "Sin registro";
  return `${info.nombre} (${info.cantidad})`;
}

function obtenerEstadoTiempo(
  fechaIso: string,
  ahoraMs: number = Date.now(),
  umbrales: UmbralesTiempo = { verdeMaxMin: 10, amarilloMaxMin: 25 }
): EstadoTiempo {
  const inicioMs = new Date(fechaIso).getTime();
  const minutos = Math.max(0, Math.floor((ahoraMs - inicioMs) / 60000));
  const totalUmbral = Math.max(1, umbrales.amarilloMaxMin);

  if (minutos < umbrales.verdeMaxMin) {
    return {
      minutos,
      label: `${minutos} min`,
      bgBarra: "bg-emerald-500",
      bordeTarjeta: "border-emerald-500/50",
      badgeTexto: "text-emerald-300 bg-emerald-950/70",
      porcentaje: Math.min(
        100,
        Math.max(10, (minutos / Math.max(1, umbrales.verdeMaxMin)) * 100)
      ),
    };
  }
  if (minutos < umbrales.amarilloMaxMin) {
    const rango = Math.max(1, umbrales.amarilloMaxMin - umbrales.verdeMaxMin);
    return {
      minutos,
      label: `${minutos} min`,
      bgBarra: "bg-amber-400",
      bordeTarjeta: "border-amber-400/60",
      badgeTexto: "text-amber-300 bg-amber-950/70",
      porcentaje: Math.min(
        100,
        Math.max(25, ((minutos - umbrales.verdeMaxMin) / rango) * 100)
      ),
    };
  }
  return {
    minutos,
    label: `${minutos} min`,
    bgBarra: "bg-rose-500",
    bordeTarjeta: "border-rose-500/70",
    badgeTexto: "text-rose-300 bg-rose-950/70",
    porcentaje: Math.min(100, Math.max(85, (minutos / totalUmbral) * 100)),
  };
}

export default function CocinaView() {
  const [sesionPin, setSesionPin] = useState<PinSession | null>(() =>
    leerSesionPin()
  );

  const [modoModalPin, setModoModalPin] = useState<
    "cerrado" | "vista" | "registro_ventas"
  >(() => (leerSesionPin() ? "cerrado" : "vista"));

  const [pinInput, setPinInput] = useState("");
  const [verificandoPin, setVerificandoPin] = useState(false);
  const [errorPin, setErrorPin] = useState<string | null>(null);

  const [vista, setVista] = useState<VistaActiva>(() => {
    const guardado = localStorage.getItem(STORAGE_FILTRO_KEY);
    const actual = leerSesionPin();
    if (guardado === "registro_ventas" && actual?.role !== "admin") {
      return "todos";
    }
    return guardado === "alimento" ||
      guardado === "bebida" ||
      guardado === "todos" ||
      guardado === "estatus_mesas" ||
      guardado === "cuentas" ||
      guardado === "registro_ventas"
      ? guardado
      : "todos";
  });

  const filtroEstacion: FiltroEstacion =
    vista === "estatus_mesas" ||
    vista === "cuentas" ||
    vista === "registro_ventas"
      ? "todos"
      : vista;

  const [comandas, setComandas] = useState<Comanda[]>([]);
  const [estatusMesas, setEstatusMesas] = useState<EstatusMesasResponse>({
    entregas_pendientes: [],
    llamados_activos: [],
    llamados_atendidos: [],
    ordenes_anteriores: [],
  });
  const [cuentasPorCobrar, setCuentasPorCobrar] = useState<CuentaPorCobrar[]>([]);
  const [cobroPorCuentaId, setCobroPorCuentaId] = useState<
    Record<string, EstadoCobroLocal>
  >({});
  const [pagandoId, setPagandoId] = useState<string | null>(null);
  const [imprimiendoId, setImprimiendoId] = useState<string | null>(null);
  const [avisoImpresion, setAvisoImpresion] = useState<string | null>(null);

  const [registroVentas, setRegistroVentas] = useState<RegistroVentasResponse>({
    mes_nombre: "Noviembre",
    anio: 2026,
    dias_restantes_reseteo: 30,
    alerta_reinicio_proximo: false,
    registros: [],
  });
  const [mostrarAlertaReinicio, setMostrarAlertaReinicio] = useState(false);

  const [confirmarTerminarDia, setConfirmarTerminarDia] = useState(false);
  const [cargandoResumenDia, setCargandoResumenDia] = useState(false);
  const [resumenDia, setResumenDia] = useState<ResumenDiaResponse | null>(null);
  const [, setVentaEsperadaTexto] = useState("");
  const [, setResultadoVentaEsperada] = useState<{
    logrado: boolean;
    diferencia: number;
  } | null>(null);

  const [comandaParaRegresar, setComandaParaRegresar] = useState<Comanda | null>(
    null
  );
  const [regresandoComanda, setRegresandoComanda] = useState(false);
  const [mensajeInsumosRestablecidos, setMensajeInsumosRestablecidos] = useState<
    string | null
  >(null);

  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mostrarAnteriores, setMostrarAnteriores] = useState(false);
  const [mostrarAnterioresMesas, setMostrarAnterioresMesas] = useState(false);
  const [ahoraMs, setAhoraMs] = useState(() => Date.now());

  const tieneAccesoVista = Boolean(sesionPin);

  useEffect(() => {
    localStorage.setItem(STORAGE_FILTRO_KEY, vista);
  }, [vista]);

  useEffect(() => {
    const timer = window.setInterval(() => setAhoraMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const mostrarAvisoTemporal = (texto: string) => {
    setAvisoImpresion(texto);
    window.setTimeout(() => {
      setAvisoImpresion((actual) => (actual === texto ? null : actual));
    }, 3200);
  };

  const abrirModalPin = (destino: "vista" | "registro_ventas") => {
    setErrorPin(null);
    setPinInput("");
    setModoModalPin(destino);
  };

  const cargarRegistroVentas = useCallback(
    async (dispararAlertaSiAplica = false): Promise<boolean> => {
      const actual = leerSesionPin();
      if (!actual) {
        abrirModalPin("vista");
        return false;
      }
      if (actual.role !== "admin") {
        abrirModalPin("registro_ventas");
        return false;
      }

      try {
        const res = await fetch(
          `${API_BASE}/api/v1/cocina/registro-ventas?t=${Date.now()}`,
          {
            cache: "no-store",
            headers: headersConPin(),
          }
        );
        if (res.status === 401 || res.status === 403) {
          abrirModalPin("registro_ventas");
          if (vista === "registro_ventas") {
            setVista("todos");
          }
          return false;
        }
        if (!res.ok) return false;
        const data: RegistroVentasResponse = await res.json();
        setRegistroVentas(data);
        if (dispararAlertaSiAplica && data.alerta_reinicio_proximo) {
          setMostrarAlertaReinicio(true);
        }
        return true;
      } catch {
        return false;
      }
    },
    [vista]
  );

  const cargarTodo = useCallback(async () => {
    if (!leerSesionPin()) {
      setCargando(false);
      return;
    }

    try {
      const peticiones: Promise<Response>[] = [
        fetch(
          `${API_BASE}/api/v1/cocina/comandas?incluir_completadas=true&t=${Date.now()}`,
          { cache: "no-store" }
        ),
        fetch(`${API_BASE}/api/v1/cocina/estatus-mesas?t=${Date.now()}`, {
          cache: "no-store",
        }),
        fetch(`${API_BASE}/api/v1/cocina/cuentas-por-cobrar?t=${Date.now()}`, {
          cache: "no-store",
        }),
      ];

      const actual = leerSesionPin();
      if (actual?.role === "admin") {
        peticiones.push(
          fetch(`${API_BASE}/api/v1/cocina/registro-ventas?t=${Date.now()}`, {
            cache: "no-store",
            headers: headersConPin(),
          })
        );
      }

      const [resComandas, resMesas, resCuentas, resRegistro] =
        await Promise.all(peticiones);

      if (!resComandas.ok) throw new Error(`HTTP ${resComandas.status}`);
      const dataComandas: Comanda[] = await resComandas.json();
      setComandas(dataComandas);

      if (resMesas.ok) {
        const dataMesas: EstatusMesasResponse = await resMesas.json();
        setEstatusMesas(dataMesas);
      }

      if (resCuentas.ok) {
        const dataCuentas: CuentaPorCobrar[] = await resCuentas.json();
        const ordenadas = [...dataCuentas].sort(
          (a, b) =>
            (a.numero_cuenta ?? 1) - (b.numero_cuenta ?? 1) ||
            new Date(a.solicitada_en).getTime() -
              new Date(b.solicitada_en).getTime()
        );
        setCuentasPorCobrar(ordenadas);
        setCobroPorCuentaId((prev) => {
          const siguiente = { ...prev };
          for (const cta of ordenadas) {
            if (!siguiente[cta.id]) {
              siguiente[cta.id] = {
                propinaMonto: 0,
                tipoPropina: "ninguna",
                montoPersoTexto: "",
                metodoPago:
                  cta.metodo_pago === "tarjeta" ? "tarjeta" : "efectivo",
              };
            }
          }
          return siguiente;
        });
      }

      if (resRegistro && resRegistro.ok) {
        const dataReg: RegistroVentasResponse = await resRegistro.json();
        setRegistroVentas(dataReg);
      }

      setError(null);
    } catch {
      setError("No se pudieron sincronizar los datos con el servidor.");
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    if (!tieneAccesoVista) return;
    void cargarTodo();
    const polling = window.setInterval(() => {
      void cargarTodo();
    }, 3000);
    return () => window.clearInterval(polling);
  }, [tieneAccesoVista, cargarTodo]);

  const handleSubmitPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorPin(null);
    const limpio = pinInput.trim();
    if (!/^\d{6}$/.test(limpio)) {
      setErrorPin("Ingresa un PIN numérico de 6 dígitos.");
      return;
    }

    const destinoActual = modoModalPin;
    setVerificandoPin(true);
    try {
      const res = await fetch(`${AUTH_API_BASE}/api/v1/auth/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: limpio }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          payload.detail || `No se pudo validar el PIN (${res.status}).`
        );
      }
      if (payload.role !== "usuario" && payload.role !== "admin") {
        throw new Error("Rol de PIN no válido.");
      }

      if (destinoActual === "registro_ventas" && payload.role !== "admin") {
        throw new Error(
          "Este PIN no tiene acceso al registro de ventas. Ingresa el pin correspondiente para acceder"
        );
      }

      const nuevaSesion: PinSession = {
        token: String(payload.token),
        role: payload.role as RolPin,
        negocioId: String(payload.negocio_id || "default"),
        expiraEn: Number(payload.expira_en || 0),
      };

      guardarSesionPin(nuevaSesion);
      setSesionPin(nuevaSesion);
      setPinInput("");
      setModoModalPin("cerrado");
      setCargando(true);

      if (destinoActual === "registro_ventas" && nuevaSesion.role === "admin") {
        const ok = await cargarRegistroVentas(true);
        if (ok) {
          setVista("registro_ventas");
        }
      } else {
        await cargarTodo();
      }
    } catch (err) {
      setErrorPin(
        err instanceof Error ? err.message : "Error al validar el PIN"
      );
    } finally {
      setVerificandoPin(false);
    }
  };

  const handleAbrirRegistroVentas = async () => {
    const actual = leerSesionPin();
    if (!actual) {
      abrirModalPin("vista");
      return;
    }
    if (actual.role !== "admin") {
      abrirModalPin("registro_ventas");
      return;
    }
    const ok = await cargarRegistroVentas(true);
    if (ok) {
      setVista("registro_ventas");
    }
  };

  const handleBloquearRol = () => {
    limpiarSesionPin();
    setSesionPin(null);
    setVista("todos");
    abrirModalPin("vista");
  };

  const itemCoincideEstacion = useCallback(
    (item: ItemComanda) =>
      filtroEstacion === "todos" || item.tipo === filtroEstacion,
    [filtroEstacion]
  );

  const comandasActivas = useMemo(() => {
    return comandas
      .map((c) => ({
        ...c,
        itemsVisiblesPendientes: c.items.filter(
          (it) => !it.listo && itemCoincideEstacion(it)
        ),
      }))
      .filter((c) => c.itemsVisiblesPendientes.length > 0);
  }, [comandas, itemCoincideEstacion]);

  const ordenesAnterioresCocina = useMemo(() => {
    return [...comandas]
      .filter((c) => c.items.some((it) => it.listo && itemCoincideEstacion(it)))
      .reverse();
  }, [comandas, itemCoincideEstacion]);

  const entregasConsolidadasMesas = useMemo(() => {
    const mapa = new Map<string, RegistroEntregaAnterior>();

    for (const reg of estatusMesas.ordenes_anteriores) {
      const clave = `${reg.mesa}__${reg.cuenta_id || reg.comanda_id}__${reg.numero_ronda}`;
      const existente = mapa.get(clave);
      if (!existente) {
        mapa.set(clave, {
          ...reg,
          items: [...reg.items],
        });
      } else {
        const itemsPorId = new Map<string, ItemComanda>();
        for (const it of existente.items) itemsPorId.set(it.id, it);
        for (const it of reg.items) itemsPorId.set(it.id, it);
        mapa.set(clave, {
          ...existente,
          items: Array.from(itemsPorId.values()),
          entregado_en:
            new Date(reg.entregado_en) > new Date(existente.entregado_en)
              ? reg.entregado_en
              : existente.entregado_en,
        });
      }
    }

    return Array.from(mapa.values());
  }, [estatusMesas.ordenes_anteriores]);

  const cuentasAgrupadasMesas = useMemo(() => {
    const mapaCuentas = new Map<
      string,
      {
        claveCuenta: string;
        mesa: string;
        cuentaId: string;
        numeroCuenta: number;
        rondas: RegistroEntregaAnterior[];
      }
    >();

    for (const reg of entregasConsolidadasMesas) {
      const cuentaId = reg.cuenta_id || `comanda-${reg.comanda_id}`;
      const claveCuenta = `${reg.mesa}__${cuentaId}`;

      if (!mapaCuentas.has(claveCuenta)) {
        mapaCuentas.set(claveCuenta, {
          claveCuenta,
          mesa: reg.mesa,
          cuentaId,
          numeroCuenta: reg.numero_cuenta ?? 1,
          rondas: [],
        });
      }

      mapaCuentas.get(claveCuenta)!.rondas.push(reg);
    }

    return Array.from(mapaCuentas.values())
      .map((grupo) => ({
        ...grupo,
        rondas: [...grupo.rondas].sort((a, b) => a.numero_ronda - b.numero_ronda),
      }))
      .sort((a, b) => a.numeroCuenta - b.numeroCuenta);
  }, [entregasConsolidadasMesas]);

  const totalAlertasEstatusMesas =
    estatusMesas.entregas_pendientes.length + estatusMesas.llamados_activos.length;

  const totalHistorialEstatusMesas =
    entregasConsolidadasMesas.length + estatusMesas.llamados_atendidos.length;

  const getEstadoCobro = (cuenta: CuentaPorCobrar): EstadoCobroLocal => {
    return (
      cobroPorCuentaId[cuenta.id] || {
        propinaMonto: 0,
        tipoPropina: "ninguna",
        montoPersoTexto: "",
        metodoPago: cuenta.metodo_pago === "tarjeta" ? "tarjeta" : "efectivo",
      }
    );
  };

  const actualizarEstadoCobro = (
    cuentaId: string,
    parcial: Partial<EstadoCobroLocal>
  ) => {
    setCobroPorCuentaId((prev) => {
      const actual = prev[cuentaId] || {
        propinaMonto: 0,
        tipoPropina: "ninguna",
        montoPersoTexto: "",
        metodoPago: "efectivo",
      };
      return {
        ...prev,
        [cuentaId]: { ...actual, ...parcial },
      };
    });
  };

  const handleCambiarMetodoPago = (cuenta: CuentaPorCobrar) => {
    const actual = getEstadoCobro(cuenta).metodoPago;
    const siguiente: MetodoPago = actual === "efectivo" ? "tarjeta" : "efectivo";
    actualizarEstadoCobro(cuenta.id, { metodoPago: siguiente });
  };

  const handleSeleccionarPropinaPorcentaje = (
    cuenta: CuentaPorCobrar,
    porcentaje: 10 | 20
  ) => {
    const actual = getEstadoCobro(cuenta);
    const clave = String(porcentaje) as "10" | "20";
    if (actual.tipoPropina === clave) {
      actualizarEstadoCobro(cuenta.id, {
        propinaMonto: 0,
        tipoPropina: "ninguna",
        montoPersoTexto: "",
      });
      return;
    }
    const calculada =
      Math.round(cuenta.subtotal * (porcentaje / 100) * 100) / 100;
    actualizarEstadoCobro(cuenta.id, {
      propinaMonto: calculada,
      tipoPropina: clave,
      montoPersoTexto: "",
    });
  };

  const handleCambioMontoPerso = (cuentaId: string, texto: string) => {
    const limpio = texto.replace(/[^0-9.]/g, "");
    const numerico = parseFloat(limpio);
    actualizarEstadoCobro(cuentaId, {
      montoPersoTexto: limpio,
      tipoPropina: limpio === "" ? "ninguna" : "perso",
      propinaMonto:
        !Number.isNaN(numerico) && numerico >= 0
          ? Math.round(numerico * 100) / 100
          : 0,
    });
  };

  const handleImprimirCuenta = async (cuenta: CuentaPorCobrar) => {
    const estado = getEstadoCobro(cuenta);
    setImprimiendoId(cuenta.id);
    setError(null);
    try {
      const res = await imprimirTicketCuenta58mm(cuenta, {
        propinaMonto: estado.propinaMonto,
        metodoPago: estado.metodoPago,
      });
      if (res.via === "bluetooth") {
        mostrarAvisoTemporal(
          `Ticket enviado por Bluetooth a ${res.nombreImpresora || "impresora 58mm"}`
        );
      } else {
        mostrarAvisoTemporal("Vista de ticket 58mm abierta para imprimir");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo imprimir el ticket de la cuenta."
      );
    } finally {
      setImprimiendoId(null);
    }
  };

  const handleCuentaPagada = async (cuenta: CuentaPorCobrar) => {
    const estado = getEstadoCobro(cuenta);
    setPagandoId(cuenta.id);
    try {
      const res = await fetch(
        `${API_BASE}/api/v1/cocina/cuentas-por-cobrar/${encodeURIComponent(
          cuenta.id
        )}/pagar`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            metodo_pago: estado.metodoPago,
            propina: estado.propinaMonto,
          }),
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setCuentasPorCobrar((prev) => prev.filter((c) => c.id !== cuenta.id));
      setCobroPorCuentaId((prev) => {
        const copia = { ...prev };
        delete copia[cuenta.id];
        return copia;
      });
      await cargarTodo();
    } catch {
      setError("Error al registrar el pago de la cuenta.");
    } finally {
      setPagandoId(null);
    }
  };

  const abrirConfirmacionTerminarDia = () => {
    setConfirmarTerminarDia(true);
  };

  const confirmarYMostrarResumenDia = async () => {
    setConfirmarTerminarDia(false);
    setCargandoResumenDia(true);
    setResultadoVentaEsperada(null);
    setVentaEsperadaTexto("");
    try {
      const res = await fetch(
        `${API_BASE}/api/v1/cocina/resumen-dia?t=${Date.now()}`,
        {
          cache: "no-store",
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: ResumenDiaResponse = await res.json();
      setResumenDia(data);
    } catch {
      setError("No se pudo generar el resumen del día.");
    } finally {
      setCargandoResumenDia(false);
    }
  };

  const handleCerrarDiaDefinitivo = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/cocina/cerrar-dia`, {
        method: "POST",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setComandas([]);
      setEstatusMesas({
        entregas_pendientes: [],
        llamados_activos: [],
        llamados_atendidos: [],
        ordenes_anteriores: [],
      });
      setCuentasPorCobrar([]);
      setCobroPorCuentaId({});
      setMostrarAnteriores(false);
      setMostrarAnterioresMesas(false);
      setResumenDia(null);
      setVentaEsperadaTexto("");
      setResultadoVentaEsperada(null);
      await cargarTodo();
    } catch {
      setError("Error al reiniciar el corte del día.");
    }
  };

  const handleConfirmarRegresarOrden = async () => {
    if (!comandaParaRegresar) return;
    const target = comandaParaRegresar;
    setRegresandoComanda(true);
    setError(null);

    try {
      const res = await fetch(
        `${API_BASE}/api/v1/cocina/comandas/${encodeURIComponent(
          target.id
        )}/regresar`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ estacion: filtroEstacion }),
        }
      );

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.detail || `HTTP ${res.status}`);
      }

      setComandaParaRegresar(null);
      setMensajeInsumosRestablecidos(
        data?.mensaje ||
          `Orden de Mesa ${target.mesa} regresada: los insumos fueron restablecidos correctamente.`
      );
      await cargarTodo();
    } catch (err) {
      setComandaParaRegresar(null);
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo regresar la orden ni restablecer los insumos."
      );
    } finally {
      setRegresandoComanda(false);
    }
  };

  const handleMarcarListo = async (comandaId: string) => {
    try {
      const res = await fetch(
        `${API_BASE}/api/v1/cocina/comandas/${comandaId}/completar`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ estacion: filtroEstacion }),
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const actualizada: Comanda = await res.json();
      setComandas((prev) =>
        prev.map((c) => (c.id === comandaId ? actualizada : c))
      );
      await cargarTodo();
    } catch {
      setError("Error al marcar la orden como lista.");
    }
  };

  const handleRestaurar = async (comandaId: string) => {
    try {
      const res = await fetch(
        `${API_BASE}/api/v1/cocina/comandas/${comandaId}/restaurar`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ estacion: filtroEstacion }),
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const actualizada: Comanda = await res.json();
      setComandas((prev) =>
        prev.map((c) => (c.id === comandaId ? actualizada : c))
      );
      await cargarTodo();
    } catch {
      setError("Error al restaurar la orden.");
    }
  };

  const handleMarcarEntregadoMesa = async (entrega: EntregaPendienteMesa) => {
    try {
      const res = await fetch(
        `${API_BASE}/api/v1/cocina/estatus-mesas/entregar`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            comanda_id: entrega.comanda_id,
            estacion: entrega.estacion,
          }),
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await cargarTodo();
    } catch {
      setError("Error al marcar la entrega de la mesa como completada.");
    }
  };

  const handleAtenderLlamado = async (llamadoId: string) => {
    try {
      const res = await fetch(
        `${API_BASE}/api/v1/cocina/llamados-mesero/${encodeURIComponent(
          llamadoId
        )}/atender`,
        {
          method: "PATCH",
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await cargarTodo();
    } catch {
      setError("Error al marcar el llamado del mesero como atendido.");
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 p-4 md:p-6 select-none">
      {modoModalPin !== "cerrado" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void handleSubmitPin(e)}
            className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900 p-6 space-y-4 shadow-2xl"
          >
            <p className="text-sm font-medium text-zinc-200 text-center">
              Ingresa el pin correspondiente para acceder
            </p>

            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              autoFocus
              value={pinInput}
              onChange={(e) =>
                setPinInput(e.target.value.replace(/\D/g, "").slice(0, 6))
              }
              placeholder="••••••"
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-center text-2xl tracking-[0.5em] text-zinc-100 placeholder-zinc-600 focus:border-amber-400 focus:outline-none"
            />

            {errorPin && (
              <div className="rounded-xl border border-red-500/40 bg-red-500/15 px-3 py-2 text-xs text-red-200 text-center">
                {errorPin}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              {modoModalPin === "registro_ventas" && (
                <button
                  type="button"
                  onClick={() => setModoModalPin("cerrado")}
                  className="rounded-lg bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-700 cursor-pointer"
                >
                  Cancelar
                </button>
              )}
              <button
                type="submit"
                disabled={verificandoPin || pinInput.length !== 6}
                className="flex-1 rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
              >
                {verificandoPin ? "Verificando..." : "Aceptar"}
              </button>
            </div>
          </form>
        </div>
      )}

      <header className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-zinc-800">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">
              Visiak KDS · Cocina &amp; Barra
            </h1>
            {sesionPin && (
              <span
                className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                  sesionPin.role === "admin"
                    ? "bg-amber-500/15 text-amber-300 border-amber-400/40"
                    : "bg-zinc-800 text-zinc-300 border-zinc-700"
                }`}
              >
                Rol: {sesionPin.role}
              </span>
            )}
          </div>
          <p className="text-sm text-zinc-400">
            {vista === "estatus_mesas"
              ? "Estatus mesas · 0–3m Verde · 3–8m Amarillo · 8m+ Rojo"
              : vista === "cuentas"
              ? "Cuentas por cobrar · Propinas, ticket 58mm y cierre de pago"
              : vista === "registro_ventas"
              ? "Registro ventas · Cortes diarios (3:00 AM – 3:00 AM) y reportes PDF"
              : "0–10m Verde · 10–25m Amarillo · 25m+ Rojo"}
          </p>
          <div className="pt-0.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleAbrirRegistroVentas()}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-extrabold border transition cursor-pointer ${
                vista === "registro_ventas"
                  ? "bg-amber-400 text-zinc-950 border-amber-300 shadow"
                  : "bg-zinc-900/90 text-amber-300 hover:bg-zinc-800 border-amber-400/30"
              }`}
            >
              {sesionPin?.role === "admin"
                ? "Registro ventas"
                : "🔒 Registro ventas (Admin)"}
            </button>

            {sesionPin && (
              <button
                type="button"
                onClick={handleBloquearRol}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 cursor-pointer"
              >
                Bloquear PIN
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { key: "todos", label: "Alimentos y bebidas" },
              { key: "alimento", label: "Solo alimentos" },
              { key: "bebida", label: "Solo bebidas" },
              {
                key: "estatus_mesas",
                label: `Estatus mesas${
                  totalAlertasEstatusMesas > 0
                    ? ` (${totalAlertasEstatusMesas})`
                    : ""
                }`,
              },
              {
                key: "cuentas",
                label: `Cuentas${
                  cuentasPorCobrar.length > 0
                    ? ` (${cuentasPorCobrar.length})`
                    : ""
                }`,
              },
            ] as const
          ).map((tab) => {
            const activo = vista === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setVista(tab.key)}
                className={`px-4 py-3 rounded-xl text-sm md:text-base font-semibold transition cursor-pointer ${
                  activo
                    ? "bg-amber-400 text-zinc-950 shadow-lg"
                    : "bg-zinc-900 text-zinc-300 hover:bg-zinc-800 border border-zinc-700"
                }`}
              >
                {tab.label}
              </button>
            );
          })}

          {vista === "estatus_mesas" && (
            <button
              type="button"
              onClick={() => setMostrarAnterioresMesas((v) => !v)}
              className="px-4 py-3 rounded-xl text-sm md:text-base font-semibold bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-600 cursor-pointer"
            >
              Órdenes anteriores ({totalHistorialEstatusMesas})
            </button>
          )}

          {vista !== "estatus_mesas" &&
            vista !== "cuentas" &&
            vista !== "registro_ventas" && (
              <button
                type="button"
                onClick={() => setMostrarAnteriores((v) => !v)}
                className="px-4 py-3 rounded-xl text-sm md:text-base font-semibold bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-600 cursor-pointer"
              >
                Órdenes anteriores ({ordenesAnterioresCocina.length})
              </button>
            )}

          <button
            type="button"
            onClick={() => void cargarTodo()}
            className="px-3 py-3 rounded-xl text-sm font-semibold bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-zinc-700 cursor-pointer"
          >
            Actualizar
          </button>

          <button
            type="button"
            onClick={abrirConfirmacionTerminarDia}
            className="px-4 py-3 rounded-xl text-sm font-extrabold bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50 shadow-md transition cursor-pointer"
          >
            Terminar el día
          </button>
        </div>
      </header>

      {avisoImpresion && (
        <div className="mt-4 p-3 rounded-xl bg-emerald-950/80 border border-emerald-500/60 text-emerald-200 text-sm">
          ✓ {avisoImpresion}
        </div>
      )}

      {error && (
        <div className="mt-4 p-3 rounded-xl bg-rose-950/80 border border-rose-500 text-rose-200 text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-xs font-bold underline cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      )}

      {mostrarAlertaReinicio && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl bg-zinc-900 border border-amber-400/60 p-6 text-center shadow-2xl space-y-4">
            <h2 className="text-lg font-extrabold text-amber-300">
              Aviso de reinicio de registro de ventas
            </h2>
            <p className="text-sm text-zinc-200">
              Faltan{" "}
              <strong className="text-white">
                {registroVentas.dias_restantes_reseteo}{" "}
                {registroVentas.dias_restantes_reseteo === 1 ? "día" : "días"}
              </strong>{" "}
              para que se resetee el registro de ventas; si quieres descargarlo te
              quedan{" "}
              <strong className="text-white">
                {registroVentas.dias_restantes_reseteo}{" "}
                {registroVentas.dias_restantes_reseteo === 1 ? "día" : "días"}
              </strong>{" "}
              para hacerlo.
            </p>
            <button
              type="button"
              onClick={() => setMostrarAlertaReinicio(false)}
              className="w-full py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-extrabold text-sm transition cursor-pointer"
            >
              Entendido
            </button>
          </div>
        </div>
      )}

      {confirmarTerminarDia && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-2xl bg-zinc-900 border border-rose-500/50 p-6 text-center shadow-2xl space-y-4">
            <h2 className="text-lg font-extrabold text-white">
              ¿Seguro que quieres terminar el día?
            </h2>
            <p className="text-xs text-zinc-400">
              Se generará el resumen de ventas y propinas registradas hoy.
            </p>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmarTerminarDia(false)}
                className="py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold text-sm transition cursor-pointer"
              >
                No
              </button>
              <button
                type="button"
                onClick={confirmarYMostrarResumenDia}
                className="py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-sm transition cursor-pointer"
              >
                Sí
              </button>
            </div>
          </div>
        </div>
      )}

      {(cargandoResumenDia || resumenDia) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg rounded-2xl bg-zinc-900 border border-zinc-700 p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between pb-3 border-b border-zinc-800 gap-3">
              <div>
                <p className="text-xs font-extrabold uppercase tracking-wider text-amber-300">
                  {resumenDia
                    ? `${resumenDia.fecha_operativa_etiqueta} · Reinicio de día #${resumenDia.numero_reinicio_dia}`
                    : "Resumen del día"}
                </p>
                <h2 className="text-xl font-extrabold text-amber-400 mt-0.5">
                  Resumen del día
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setResumenDia(null);
                  setResultadoVentaEsperada(null);
                  setVentaEsperadaTexto("");
                }}
                className="text-zinc-400 hover:text-white text-lg font-bold px-2 cursor-pointer"
              >
                ✕
              </button>
            </div>

            {cargandoResumenDia || !resumenDia ? (
              <p className="text-sm text-zinc-400 py-8 text-center">
                Calculando resumen...
              </p>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                    <span className="text-zinc-400 block">
                      Producto más vendido en general
                    </span>
                    <strong className="text-sm text-white mt-0.5 block">
                      {formatoMasVendido(resumenDia.producto_mas_vendido)}
                    </strong>
                  </div>

                  <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                    <span className="text-zinc-400 block">
                      Alimento más vendido
                    </span>
                    <strong className="text-sm text-white mt-0.5 block">
                      {formatoMasVendido(resumenDia.alimento_mas_vendido)}
                    </strong>
                  </div>

                  <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                    <span className="text-zinc-400 block">
                      Bebida más vendida
                    </span>
                    <strong className="text-sm text-white mt-0.5 block">
                      {formatoMasVendido(resumenDia.bebida_mas_vendido)}
                    </strong>
                  </div>

                  <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                    <span className="text-zinc-400 block">
                      Combo más vendido
                    </span>
                    <strong className="text-sm text-amber-300 mt-0.5 block">
                      {formatoMasVendido(resumenDia.combo_mas_vendido)}
                    </strong>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2 text-sm">
                  <div className="flex justify-between text-zinc-300">
                    <span>Cuentas cobradas en este corte:</span>
                    <span className="font-bold text-white">
                      {resumenDia.cantidad_cuentas}
                    </span>
                  </div>
                  <div className="flex justify-between text-zinc-300">
                    <span>Subtotal vendido hoy (productos):</span>
                    <span className="font-bold text-white">
                      {formatoMoneda(resumenDia.subtotal_ventas)}
                    </span>
                  </div>
                  <div className="flex justify-between text-zinc-300">
                    <span>Propinas acumuladas:</span>
                    <span className="font-bold text-emerald-300">
                      {formatoMoneda(resumenDia.propinas_totales)}
                    </span>
                  </div>
                  <div className="flex justify-between text-zinc-400 text-xs pt-1">
                    <span>Efectivo / Tarjeta:</span>
                    <span>
                      {formatoMoneda(resumenDia.total_efectivo)} /{" "}
                      {formatoMoneda(resumenDia.total_tarjeta)}
                    </span>
                  </div>
                  <div className="flex justify-between text-base font-extrabold text-amber-400 pt-2 border-t border-zinc-800">
                    <span>Total general:</span>
                    <span>{formatoMoneda(resumenDia.total_general)}</span>
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setResumenDia(null);
                      setResultadoVentaEsperada(null);
                      setVentaEsperadaTexto("");
                    }}
                    className="flex-1 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold text-sm cursor-pointer"
                  >
                    Cerrar
                  </button>
                  <button
                    type="button"
                    onClick={handleCerrarDiaDefinitivo}
                    className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-sm cursor-pointer"
                  >
                    Confirmar corte y reiniciar
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {comandaParaRegresar && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-2xl bg-zinc-900 border border-amber-400/50 p-6 text-center shadow-2xl space-y-4">
            <h2 className="text-lg font-extrabold text-white">
              ¿Seguro que deseas regresar esta orden?
            </h2>
            <p className="text-xs text-zinc-300">
              Mesa{" "}
              <strong className="text-amber-300">
                {comandaParaRegresar.mesa}
              </strong>{" "}
              · Ronda #{comandaParaRegresar.numero_ronda}. Se devolverán los
              insumos de esta orden al inventario y se retirarán de la cuenta
              abierta.
            </p>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                disabled={regresandoComanda}
                onClick={() => setComandaParaRegresar(null)}
                className="py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-bold text-sm transition cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={regresandoComanda}
                onClick={handleConfirmarRegresarOrden}
                className="py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-extrabold text-sm transition cursor-pointer"
              >
                {regresandoComanda ? "Regresando..." : "Sí, regresar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {mensajeInsumosRestablecidos && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-2xl bg-zinc-900 border border-emerald-500/60 p-6 text-center shadow-2xl space-y-4">
            <h2 className="text-lg font-extrabold text-emerald-300">
              Insumos restablecidos
            </h2>
            <p className="text-sm text-zinc-200">
              {mensajeInsumosRestablecidos}
            </p>
            <button
              type="button"
              onClick={() => setMensajeInsumosRestablecidos(null)}
              className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-extrabold text-sm transition cursor-pointer"
            >
              Aceptar
            </button>
          </div>
        </div>
      )}

      <main className="mt-6">
        {!tieneAccesoVista ? (
          <div className="p-8 rounded-2xl bg-zinc-900/60 border border-zinc-800 text-center text-zinc-400 text-sm">
            Ingresa el pin correspondiente para acceder
          </div>
        ) : cargando ? (
          <p className="text-zinc-400 text-sm">Cargando comandas...</p>
        ) : vista === "registro_ventas" ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-white">
                  Registro de ventas · {registroVentas.mes_nombre}{" "}
                  {registroVentas.anio}
                </h2>
                <p className="text-xs text-zinc-400">
                  Días restantes antes del reinicio mensual:{" "}
                  {registroVentas.dias_restantes_reseteo}
                </p>
              </div>
              {registroVentas.registros.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    descargarPdfTodosLosRegistros(
                      registroVentas.registros,
                      registroVentas.mes_nombre,
                      registroVentas.anio
                    )
                  }
                  className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-bold text-xs cursor-pointer"
                >
                  Descargar PDF mensual
                </button>
              )}
            </div>

            {registroVentas.registros.length === 0 ? (
              <div className="p-8 rounded-2xl bg-zinc-900/60 border border-zinc-800 text-center text-zinc-400 text-sm">
                Aún no hay cortes guardados en el registro de ventas.
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {registroVentas.registros.map((reg) => {
                  const regExt = reg as RegistroDiaVenta & {
                    cantidad_cuentas?: number;
                    cuentas_totales?: number;
                    reinicios_realizados?: number;
                    numero_reinicio_dia?: number;
                    total_efectivo?: number;
                    total_tarjeta?: number;
                    producto_mas_vendido?: ProductoMasVendidoInfo | null;
                    alimento_mas_vendido?: ProductoMasVendidoInfo | null;
                    bebida_mas_vendido?: ProductoMasVendidoInfo | null;
                    combo_mas_vendido?: ProductoMasVendidoInfo | null;
                  };
                  const cuentasDia =
                    regExt.cantidad_cuentas ?? regExt.cuentas_totales ?? 0;
                  const reiniciosDia =
                    regExt.reinicios_realizados ??
                    regExt.numero_reinicio_dia ??
                    1;

                  return (
                    <div
                      key={reg.fecha_operativa}
                      className="p-5 rounded-2xl bg-zinc-900 border border-zinc-800 space-y-4"
                    >
                      <div className="flex items-start justify-between gap-2 pb-3 border-b border-zinc-800">
                        <div>
                          <span className="font-extrabold text-white text-base block">
                            {reg.fecha_operativa_etiqueta}
                          </span>
                          <span className="text-xs text-amber-300 font-semibold">
                            Cuentas totales: {cuentasDia} · Reinicios del día:{" "}
                            {reiniciosDia}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => descargarPdfRegistroDia(reg)}
                          className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-bold text-amber-300 border border-amber-400/30 cursor-pointer"
                        >
                          PDF
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90">
                          <span className="text-zinc-400 block">
                            Producto más vendido
                          </span>
                          <strong className="text-white mt-0.5 block">
                            {formatoMasVendido(regExt.producto_mas_vendido)}
                          </strong>
                        </div>

                        <div className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90">
                          <span className="text-zinc-400 block">
                            Alimento más vendido
                          </span>
                          <strong className="text-white mt-0.5 block">
                            {formatoMasVendido(regExt.alimento_mas_vendido)}
                          </strong>
                        </div>

                        <div className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90">
                          <span className="text-zinc-400 block">
                            Bebida más vendida
                          </span>
                          <strong className="text-white mt-0.5 block">
                            {formatoMasVendido(regExt.bebida_mas_vendido)}
                          </strong>
                        </div>

                        <div className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90">
                          <span className="text-zinc-400 block">
                            Combo más vendido
                          </span>
                          <strong className="text-amber-300 mt-0.5 block">
                            {formatoMasVendido(regExt.combo_mas_vendido)}
                          </strong>
                        </div>
                      </div>

                      <div className="text-xs text-zinc-300 space-y-1.5 pt-2 border-t border-zinc-800">
                        {typeof regExt.total_efectivo === "number" ||
                        typeof regExt.total_tarjeta === "number" ? (
                          <div className="flex justify-between text-zinc-400">
                            <span>Efectivo / Tarjeta:</span>
                            <span>
                              {formatoMoneda(regExt.total_efectivo ?? 0)} /{" "}
                              {formatoMoneda(regExt.total_tarjeta ?? 0)}
                            </span>
                          </div>
                        ) : null}
                        <div className="flex justify-between">
                          <span>Subtotal:</span>
                          <span className="font-semibold text-white">
                            {formatoMoneda(reg.subtotal_ventas)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Propinas:</span>
                          <span className="font-semibold text-emerald-300">
                            {formatoMoneda(reg.propinas_totales)}
                          </span>
                        </div>
                        <div className="flex justify-between font-extrabold text-amber-400 text-sm pt-1.5 border-t border-zinc-800">
                          <span>Total:</span>
                          <span>{formatoMoneda(reg.total_general)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : vista === "cuentas" ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {cuentasPorCobrar.length === 0 ? (
              <div className="col-span-full p-8 rounded-2xl bg-zinc-900/60 border border-zinc-800 text-center text-zinc-400 text-sm">
                No hay cuentas pendientes por cobrar.
              </div>
            ) : (
              cuentasPorCobrar.map((cuenta) => {
                const estado = getEstadoCobro(cuenta);
                const totalConPropina =
                  Math.round((cuenta.subtotal + estado.propinaMonto) * 100) /
                  100;
                const numeroCuenta = cuenta.numero_cuenta ?? 1;

                return (
                  <div
                    key={cuenta.id}
                    className="p-4 rounded-2xl bg-zinc-900 border border-zinc-800 space-y-3 flex flex-col justify-between"
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <span className="font-bold text-lg text-white">
                            Mesa {cuenta.mesa}
                          </span>
                          <span className="ml-2 text-xs font-extrabold px-2 py-0.5 rounded-full bg-amber-400/15 text-amber-300 border border-amber-400/30">
                            Cuenta #{numeroCuenta}
                          </span>
                        </div>
                        <span
                          aria-disabled="true"
                          className="px-3 py-1 rounded-lg text-xs font-bold bg-zinc-950 text-amber-300 border border-zinc-700/80 cursor-not-allowed select-none"
                        >
                          {estado.metodoPago === "efectivo"
                            ? "Efectivo"
                            : "Tarjeta"}
                        </span>
                      </div>

                      {cuenta.rondas && cuenta.rondas.length > 0 && (
                        <div className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90 space-y-2 max-h-44 overflow-y-auto text-xs">
                          {cuenta.rondas.map((ronda) => (
                            <div
                              key={ronda.numeroRonda}
                              className="space-y-1 pb-1.5 last:pb-0 border-b last:border-b-0 border-zinc-800/70"
                            >
                              <div className="flex justify-between font-bold text-amber-300">
                                <span>Ronda #{ronda.numeroRonda}</span>
                                <span>
                                  {formatoMoneda(ronda.subtotalRonda)}
                                </span>
                              </div>
                              {ronda.items.map((item, idx) => (
                                <div
                                  key={`${item.producto_id}-${idx}`}
                                  className="flex justify-between text-zinc-300 gap-2"
                                >
                                  <span>
                                    {item.cantidad}x {item.nombre}
                                  </span>
                                  <span className="text-zinc-400 shrink-0">
                                    {formatoMoneda(item.subtotal)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex gap-2">
                        {([10, 20] as const).map((pct) => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() =>
                              handleSeleccionarPropinaPorcentaje(cuenta, pct)
                            }
                            className={`flex-1 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                              estado.tipoPropina === String(pct)
                                ? "bg-emerald-500 text-zinc-950 border-emerald-400"
                                : "bg-zinc-950 text-zinc-300 border-zinc-800"
                            }`}
                          >
                            Propina {pct}%
                          </button>
                        ))}
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="$ Propina"
                          value={estado.montoPersoTexto}
                          onChange={(e) =>
                            handleCambioMontoPerso(cuenta.id, e.target.value)
                          }
                          className="w-24 px-2 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-white"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-xs text-zinc-400">
                          Método:{" "}
                          <strong className="text-white">
                            {estado.metodoPago === "efectivo"
                              ? "Efectivo"
                              : "Tarjeta"}
                          </strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCambiarMetodoPago(cuenta)}
                          className="px-3 py-1.5 rounded-lg text-xs font-extrabold bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50 transition cursor-pointer"
                        >
                          Cambiar método de pago
                        </button>
                      </div>

                      <div className="text-sm space-y-1 pt-2 border-t border-zinc-800">
                        <div className="flex justify-between text-zinc-300">
                          <span>Subtotal:</span>
                          <span>{formatoMoneda(cuenta.subtotal)}</span>
                        </div>
                        <div className="flex justify-between text-emerald-300">
                          <span>Propina:</span>
                          <span>{formatoMoneda(estado.propinaMonto)}</span>
                        </div>
                        <div className="flex justify-between font-extrabold text-amber-400 text-base">
                          <span>Total a cobrar:</span>
                          <span>{formatoMoneda(totalConPropina)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 mt-2">
                      <button
                        type="button"
                        disabled={imprimiendoId === cuenta.id}
                        onClick={() => void handleImprimirCuenta(cuenta)}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-amber-300 border border-amber-400/40 font-extrabold text-xs md:text-sm cursor-pointer disabled:opacity-50"
                      >
                        {imprimiendoId === cuenta.id
                          ? "Imprimiendo..."
                          : "Imprimir cuenta"}
                      </button>

                      <button
                        type="button"
                        disabled={pagandoId === cuenta.id}
                        onClick={() => handleCuentaPagada(cuenta)}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-extrabold text-xs md:text-sm cursor-pointer disabled:opacity-50"
                      >
                        {pagandoId === cuenta.id
                          ? "Registrando..."
                          : "Marcar pagada"}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : vista === "estatus_mesas" ? (
          <div className="space-y-6">
            {estatusMesas.llamados_activos.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-base font-bold text-amber-300">
                  Llamados de mesero activos
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {estatusMesas.llamados_activos.map((ll) => {
                    const estadoLlamado: EstadoTiempo = obtenerEstadoTiempo(
                      ll.creado_en,
                      ahoraMs,
                      {
                        verdeMaxMin: 3,
                        amarilloMaxMin: 8,
                      }
                    );
                    return (
                      <div
                        key={ll.id}
                        className={`p-4 rounded-2xl bg-zinc-900 border ${estadoLlamado.bordeTarjeta} flex items-center justify-between gap-3`}
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="font-bold text-white">Mesa {ll.mesa}</p>
                            <span
                              className={`text-xs font-bold px-2 py-0.5 rounded-full ${estadoLlamado.badgeTexto}`}
                            >
                              {estadoLlamado.label}
                            </span>
                          </div>
                          <p className="text-xs text-zinc-400 mt-0.5">
                            {ll.motivo}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAtenderLlamado(ll.id)}
                          className="px-3 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-extrabold text-xs cursor-pointer"
                        >
                          Atender
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-3">
              <h2 className="text-base font-bold text-white">
                Entregas pendientes en mesas
              </h2>
              {estatusMesas.entregas_pendientes.length === 0 ? (
                <div className="p-8 rounded-2xl bg-zinc-900/60 border border-zinc-800 text-center text-zinc-400 text-sm">
                  No hay entregas pendientes en mesas.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {estatusMesas.entregas_pendientes.map((ent) => {
                    const estadoTiempo: EstadoTiempo = obtenerEstadoTiempo(
                      ent.listo_en,
                      ahoraMs,
                      {
                        verdeMaxMin: 3,
                        amarilloMaxMin: 8,
                      }
                    );
                    return (
                      <div
                        key={ent.id}
                        className={`p-4 rounded-2xl bg-zinc-900 border ${estadoTiempo.bordeTarjeta} space-y-3`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-white">
                            Mesa {ent.mesa} · Ronda #{ent.numero_ronda} ·{" "}
                            {formatoHoraCorta(ent.listo_en)}
                          </span>
                          <span
                            className={`text-xs font-bold px-2.5 py-1 rounded-full ${estadoTiempo.badgeTexto}`}
                          >
                            {estadoTiempo.label}
                          </span>
                        </div>
                        <ul className="space-y-1 text-sm text-zinc-200">
                          {ent.items.map((it) => (
                            <li key={it.id}>
                              {it.cantidad}x {it.nombre}
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          onClick={() => handleMarcarEntregadoMesa(ent)}
                          className="w-full py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-extrabold text-xs cursor-pointer"
                        >
                          Marcar entregado en mesa
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {mostrarAnterioresMesas && cuentasAgrupadasMesas.length > 0 && (
              <div className="space-y-3 pt-4 border-t border-zinc-800">
                <h2 className="text-base font-bold text-zinc-300">
                  Historial de entregas por mesa
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {cuentasAgrupadasMesas.map((cta) => (
                    <div
                      key={cta.claveCuenta}
                      className="p-4 rounded-2xl bg-zinc-900/70 border border-zinc-800 space-y-2 text-xs"
                    >
                      <div className="font-bold text-white text-sm">
                        Mesa {cta.mesa} · Cuenta #{cta.numeroCuenta}
                      </div>
                      {cta.rondas.map((r) => (
                        <div
                          key={r.id}
                          className="pt-1.5 border-t border-zinc-800/80 text-zinc-300"
                        >
                          <span className="font-semibold text-amber-300">
                            Ronda #{r.numero_ronda}
                          </span>{" "}
                          ({formatoHoraCorta(r.entregado_en)}):{" "}
                          {r.items
                            .map((i) => `${i.cantidad}x ${i.nombre}`)
                            .join(", ")}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {comandasActivas.length === 0 ? (
              <div className="p-8 rounded-2xl bg-zinc-900/60 border border-zinc-800 text-center text-zinc-400 text-sm">
                No hay órdenes pendientes en esta estación.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {comandasActivas.map((comanda) => {
                  const estadoTiempo: EstadoTiempo = obtenerEstadoTiempo(
                    comanda.creada_en,
                    ahoraMs,
                    {
                      verdeMaxMin: 10,
                      amarilloMaxMin: 25,
                    }
                  );

                  return (
                    <div
                      key={comanda.id}
                      className={`p-4 rounded-2xl bg-zinc-900 border ${estadoTiempo.bordeTarjeta} flex flex-col justify-between gap-4`}
                    >
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="text-lg font-extrabold text-white">
                              Mesa {comanda.mesa}
                            </span>
                            <span className="ml-2 text-xs font-semibold text-zinc-400">
                              Ronda #{comanda.numero_ronda} ·{" "}
                              {formatoHoraCorta(comanda.creada_en)}
                            </span>
                          </div>
                          <span
                            className={`text-xs font-bold px-2.5 py-1 rounded-full ${estadoTiempo.badgeTexto}`}
                          >
                            {estadoTiempo.label}
                          </span>
                        </div>

                        <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                          <div
                            className={`h-full ${estadoTiempo.bgBarra} transition-all duration-500`}
                            style={{ width: `${estadoTiempo.porcentaje}%` }}
                          />
                        </div>

                        <ul className="space-y-2">
                          {comanda.itemsVisiblesPendientes.map((item) => (
                            <li
                              key={item.id}
                              className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90"
                            >
                              <div className="flex items-center justify-between gap-2 text-sm font-bold text-white">
                                <span>
                                  {item.cantidad}x {item.nombre}
                                </span>
                                <span className="text-[11px] uppercase px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                  {item.tipo}
                                </span>
                              </div>
                              {item.notas && (
                                <p className="text-xs text-amber-300 mt-1">
                                  Nota: {item.notas}
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="flex items-center gap-2 pt-3 border-t border-zinc-800">
                        <button
                          type="button"
                          onClick={() => setComandaParaRegresar(comanda)}
                          className="px-3.5 py-2.5 rounded-xl text-xs md:text-sm font-bold bg-zinc-800 hover:bg-amber-950/70 text-amber-300 border border-amber-500/40 transition cursor-pointer"
                        >
                          Regresar orden
                        </button>

                        <button
                          type="button"
                          onClick={() => handleMarcarListo(comanda.id)}
                          className="flex-1 py-2.5 px-4 rounded-xl text-xs md:text-sm font-extrabold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition cursor-pointer"
                        >
                          Marcar listo
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {mostrarAnteriores && ordenesAnterioresCocina.length > 0 && (
              <div className="space-y-3 pt-4 border-t border-zinc-800">
                <h2 className="text-base font-bold text-zinc-300">
                  Órdenes completadas anteriormente
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {ordenesAnterioresCocina.map((ord) => {
                    const estadoAnterior: EstadoTiempo = obtenerEstadoTiempo(
                      ord.creada_en,
                      ahoraMs,
                      {
                        verdeMaxMin: 10,
                        amarilloMaxMin: 25,
                      }
                    );
                    return (
                      <div
                        key={ord.id}
                        className="p-4 rounded-2xl bg-zinc-900/70 border border-zinc-800 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-white">
                            Mesa {ord.mesa} · Ronda #{ord.numero_ronda}
                          </span>
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${estadoAnterior.badgeTexto}`}
                            >
                              {estadoAnterior.label}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRestaurar(ord.id)}
                              className="text-xs font-bold text-amber-300 hover:underline cursor-pointer"
                            >
                              Restaurar
                            </button>
                          </div>
                        </div>
                        <ul className="space-y-1 text-xs text-zinc-300">
                          {ord.items
                            .filter((it) => it.listo && itemCoincideEstacion(it))
                            .map((it) => (
                              <li key={it.id}>
                                {it.cantidad}x {it.nombre}
                              </li>
                            ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
