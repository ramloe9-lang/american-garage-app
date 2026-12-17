export type MetodoPagoTicket = "efectivo" | "tarjeta";

export interface ItemRondaTicket {
  producto_id: string;
  nombre: string;
  categoria?: string;
  precio?: number;
  cantidad: number;
  comentarios?: string;
  subtotal: number;
}

export interface RondaTicket {
  numeroRonda: number;
  items: ItemRondaTicket[];
  subtotalRonda: number;
  confirmadaEn?: string;
}

export interface CuentaTicket58mm {
  id: string;
  mesa: string;
  cuenta_id?: string;
  numero_cuenta?: number;
  rondas: RondaTicket[];
  subtotal: number; // Monto total con IVA ya incluido
  solicitada_en?: string;
}

export interface DatosCobroTicket {
  propinaMonto?: number; // Solo para control interno del sistema; no se imprime
  metodoPago: MetodoPagoTicket;
  folioTicket?: string;
  fechaHoraCompra?: string | Date;
  tasaIva?: number; // Ej. 0.16 para 16% incluido en el precio
}

export interface DatosRestaurante58mm {
  nombreComercial: string;
  razonSocial?: string;
  rfc: string;
  domicilio: string;
  contacto: string;
}

export interface ResultadoImpresionTicket {
  via: "bluetooth" | "respaldo_navegador";
  nombreImpresora?: string;
}

interface CaracteristicaEscrituraBle {
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValue: (value: BufferSource) => Promise<void>;
}

interface DispositivoBle {
  name?: string;
  gatt?: {
    connected?: boolean;
    connect: () => Promise<{
      getPrimaryServices: () => Promise<
        Array<{
          getCharacteristics: () => Promise<
            Array<{
              properties?: { write?: boolean; writeWithoutResponse?: boolean };
              writeValueWithoutResponse?: (v: BufferSource) => Promise<void>;
              writeValue: (v: BufferSource) => Promise<void>;
            }>
          >;
        }>
      >;
    }>;
  };
}

export const ANCHO_TICKET_58MM = 32;
export const TASA_IVA_DEFAULT = 0.16;

// Edita aquí los datos del establecimiento o pásalos al construir el ticket
export const DATOS_RESTAURANTE_58MM: DatosRestaurante58mm = {
  nombreComercial: "American Garage",
  razonSocial: "",
  rfc: "XAXX010101000",
  domicilio: "Av. Principal #123, Centro",
  contacto: "Tel. 442 000 0000",
};

let caracteristicaActiva: CaracteristicaEscrituraBle | null = null;
let nombreImpresoraActiva: string | undefined;

function redondearDosDecimales(valor: number): number {
  return Math.round(valor * 100) / 100;
}

function formatearMonedaTicket(valor: number): string {
  return valor.toLocaleString("es-MX", {
    style: "currency",
    currency: "MXN",
    minimumFractionDigits: 2,
  });
}

function limpiarTextoAscii(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7E]/g, " ");
}

function centrarTexto58mm(texto: string): string {
  const limpio = limpiarTextoAscii(texto).slice(0, ANCHO_TICKET_58MM);
  if (limpio.length >= ANCHO_TICKET_58MM) return limpio;
  const izquierda = Math.floor((ANCHO_TICKET_58MM - limpio.length) / 2);
  return `${" ".repeat(izquierda)}${limpio}`;
}

function envolverTexto58mm(texto: string, prefijo = ""): string[] {
  const limpio = limpiarTextoAscii(texto).trim();
  if (!limpio) return [];
  const anchoDisponible = Math.max(8, ANCHO_TICKET_58MM - prefijo.length);
  const palabras = limpio.split(/\s+/);
  const lineas: string[] = [];
  let actual = "";

  for (const palabra of palabras) {
    const candidata = actual ? `${actual} ${palabra}` : palabra;
    if (candidata.length <= anchoDisponible) {
      actual = candidata;
    } else {
      if (actual) lineas.push(`${prefijo}${actual}`);
      actual = palabra.slice(0, anchoDisponible);
    }
  }
  if (actual) lineas.push(`${prefijo}${actual}`);
  return lineas;
}

function alinearIzquierdaDerecha58mm(izq: string, der: string): string {
  const izqLimpia = limpiarTextoAscii(izq);
  const derLimpia = limpiarTextoAscii(der);

  if (izqLimpia.length + derLimpia.length + 1 <= ANCHO_TICKET_58MM) {
    const espacios = ANCHO_TICKET_58MM - izqLimpia.length - derLimpia.length;
    return `${izqLimpia}${" ".repeat(espacios)}${derLimpia}`;
  }

  const maxIzq = Math.max(1, ANCHO_TICKET_58MM - derLimpia.length - 1);
  const recorteIzq = izqLimpia.slice(0, maxIzq);
  const espacios = Math.max(
    1,
    ANCHO_TICKET_58MM - recorteIzq.length - derLimpia.length
  );
  return `${recorteIzq}${" ".repeat(espacios)}${derLimpia}`;
}

function obtenerFechaYHoraCompra(fuente?: string | Date): {
  fecha: string;
  hora: string;
} {
  const d = fuente ? new Date(fuente) : new Date();
  const valida = Number.isNaN(d.getTime()) ? new Date() : d;

  const fecha = valida.toLocaleDateString("es-MX", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const hora = valida.toLocaleTimeString("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  return { fecha, hora };
}

function generarFolioTicket(cuenta: CuentaTicket58mm): string {
  const base = (cuenta.cuenta_id || cuenta.id || "TCK")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(-8)
    .toUpperCase();
  const numCta = cuenta.numero_cuenta ?? 1;
  return `T${numCta}-${base || "0001"}`;
}

export function construirTextoTicket58mm(
  cuenta: CuentaTicket58mm,
  cobro: DatosCobroTicket,
  restaurante: DatosRestaurante58mm = DATOS_RESTAURANTE_58MM
): string {
  const separador = "-".repeat(ANCHO_TICKET_58MM);
  const doble = "=".repeat(ANCHO_TICKET_58MM);
  const numeroCuenta = cuenta.numero_cuenta ?? 1;

  const folio = cobro.folioTicket || generarFolioTicket(cuenta);
  const { fecha, hora } = obtenerFechaYHoraCompra(
    cobro.fechaHoraCompra ?? cuenta.solicitada_en
  );

  // El monto de la cuenta ya trae IVA incluido
  const totalConIva = redondearDosDecimales(Number(cuenta.subtotal || 0));
  const tasaIva = Math.max(0, cobro.tasaIva ?? TASA_IVA_DEFAULT);
  const subtotalSinIva =
    tasaIva > 0
      ? redondearDosDecimales(totalConIva / (1 + tasaIva))
      : totalConIva;
  const ivaIncluido = redondearDosDecimales(totalConIva - subtotalSinIva);
  const porcentajeIvaTexto = Math.round(tasaIva * 100);

  const lineas: string[] = [
    centrarTexto58mm(restaurante.nombreComercial),
    ...envolverTexto58mm(restaurante.razonSocial || ""),
    ...envolverTexto58mm(`RFC: ${restaurante.rfc}`),
    ...envolverTexto58mm(restaurante.domicilio),
    ...envolverTexto58mm(restaurante.contacto),
    doble,
    alinearIzquierdaDerecha58mm("Folio:", folio),
    alinearIzquierdaDerecha58mm(`Fecha: ${fecha}`, hora),
    alinearIzquierdaDerecha58mm(`Mesa: ${cuenta.mesa}`, `Cuenta #${numeroCuenta}`),
    alinearIzquierdaDerecha58mm(
      "Metodo pago:",
      cobro.metodoPago === "efectivo" ? "Efectivo" : "Tarjeta"
    ),
    separador,
  ];

  for (const ronda of cuenta.rondas || []) {
    lineas.push(limpiarTextoAscii(`Ronda #${ronda.numeroRonda}`));

    for (const item of ronda.items || []) {
      lineas.push(
        alinearIzquierdaDerecha58mm(
          `${item.cantidad}x ${item.nombre}`,
          formatearMonedaTicket(item.subtotal)
        )
      );
      if (item.comentarios && item.comentarios.trim()) {
        lineas.push(...envolverTexto58mm(item.comentarios.trim(), "  * "));
      }
    }

    lineas.push(
      alinearIzquierdaDerecha58mm(
        `  Subtotal R#${ronda.numeroRonda}`,
        formatearMonedaTicket(ronda.subtotalRonda)
      )
    );
    lineas.push(separador);
  }

  lineas.push(
    alinearIzquierdaDerecha58mm(
      "Subtotal (sin IVA):",
      formatearMonedaTicket(subtotalSinIva)
    )
  );
  lineas.push(
    alinearIzquierdaDerecha58mm(
      `IVA ${porcentajeIvaTexto}% (incluido):`,
      formatearMonedaTicket(ivaIncluido)
    )
  );
  lineas.push(doble);
  lineas.push(
    alinearIzquierdaDerecha58mm("TOTAL:", formatearMonedaTicket(totalConIva))
  );
  lineas.push(doble);
  lineas.push(centrarTexto58mm("Precios con IVA incluido"));
  lineas.push("");
  lineas.push(centrarTexto58mm("Gracias por su visita!"));
  lineas.push("");
  lineas.push(centrarTexto58mm("powered by Visiak"));
  lineas.push(centrarTexto58mm("E E"));
  lineas.push("\n\n");

  return lineas.join("\n");
}

export function construirBytesEscPos58mm(textoTicket: string): Uint8Array {
  const encoder = new TextEncoder();
  const ESC = 0x1b;
  const GS = 0x1d;

  const initCmd = new Uint8Array([ESC, 0x40]);
  const cuerpo = encoder.encode(textoTicket);
  const feedCmd = new Uint8Array([ESC, 0x64, 0x03]);
  const cutCmd = new Uint8Array([GS, 0x56, 0x42, 0x00]);

  const buffer = new Uint8Array(
    initCmd.length + cuerpo.length + feedCmd.length + cutCmd.length
  );
  buffer.set(initCmd, 0);
  buffer.set(cuerpo, initCmd.length);
  buffer.set(feedCmd, initCmd.length + cuerpo.length);
  buffer.set(cutCmd, initCmd.length + cuerpo.length + feedCmd.length);
  return buffer;
}

export function limpiarConexionImpresoraBle(): void {
  caracteristicaActiva = null;
  nombreImpresoraActiva = undefined;
}

async function conectarImpresoraBle(): Promise<CaracteristicaEscrituraBle | null> {
  if (caracteristicaActiva) {
    return caracteristicaActiva;
  }

  const nav = navigator as Navigator & {
    bluetooth?: {
      requestDevice: (options: Record<string, unknown>) => Promise<DispositivoBle>;
    };
  };

  if (!nav.bluetooth) {
    return null;
  }

  const device = await nav.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: [
      "000018f0-0000-1000-8000-00805f9b34fb",
      "49535343-fe7d-4ae5-8fa9-9fafd205e455",
      "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
    ],
  });

  const server = await device.gatt?.connect();
  if (!server) {
    throw new Error("No se pudo establecer la conexión GATT con la impresora.");
  }

  const services = await server.getPrimaryServices();
  for (const service of services) {
    const characteristics = await service.getCharacteristics();
    for (const ch of characteristics) {
      if (ch.properties?.writeWithoutResponse || ch.properties?.write) {
        caracteristicaActiva = ch;
        nombreImpresoraActiva = device.name || "Impresora térmica 58mm";
        return ch;
      }
    }
  }

  throw new Error(
    "La impresora no expuso una característica de escritura Bluetooth compatible."
  );
}

async function escribirPorTrozos(
  caracteristica: CaracteristicaEscrituraBle,
  bytes: Uint8Array,
  tamanoTrozo = 120
): Promise<void> {
  for (let i = 0; i < bytes.length; i += tamanoTrozo) {
    const trozo = bytes.slice(i, i + tamanoTrozo);
    if (caracteristica.writeValueWithoutResponse) {
      await caracteristica.writeValueWithoutResponse(trozo);
    } else {
      await caracteristica.writeValue(trozo);
    }
  }
}

export function imprimirTicketEnNavegador58mm(textoTicket: string): void {
  const escapado = textoTicket
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  const ventana = window.open("", "_blank", "width=340,height=680");
  if (!ventana) return;

  ventana.document.write(`
    <!doctype html>
    <html lang="es">
      <head>
        <meta charset="utf-8" />
        <title>Ticket 58mm</title>
        <style>
          @page { size: 58mm auto; margin: 2mm; }
          body {
            font-family: "Courier New", Courier, monospace;
            font-size: 11px;
            line-height: 1.35;
            white-space: pre;
            margin: 0;
            color: #000;
          }
        </style>
      </head>
      <body>${escapado}</body>
    </html>
  `);
  ventana.document.close();
  ventana.focus();
  ventana.print();
  ventana.close();
}

export async function imprimirTicketCuenta58mm(
  cuenta: CuentaTicket58mm,
  cobro: DatosCobroTicket,
  restaurante: DatosRestaurante58mm = DATOS_RESTAURANTE_58MM
): Promise<ResultadoImpresionTicket> {
  const textoTicket = construirTextoTicket58mm(cuenta, cobro, restaurante);

  try {
    const caracteristica = await conectarImpresoraBle();
    if (caracteristica) {
      const bytes = construirBytesEscPos58mm(textoTicket);
      await escribirPorTrozos(caracteristica, bytes);
      return {
        via: "bluetooth",
        nombreImpresora: nombreImpresoraActiva,
      };
    }
  } catch (err) {
    if (err instanceof Error && err.name === "NotFoundError") {
      imprimirTicketEnNavegador58mm(textoTicket);
      return { via: "respaldo_navegador" };
    }
    limpiarConexionImpresoraBle();
    throw err;
  }

  imprimirTicketEnNavegador58mm(textoTicket);
  return { via: "respaldo_navegador" };
}
