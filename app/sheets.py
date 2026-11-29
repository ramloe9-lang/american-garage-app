"""Conexión segura a Google Sheets (gspread + oauth2client, Service Account) con caché y stock."""
import json
import logging
import re
import threading
import unicodedata
from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

import gspread
import pandas as pd
from oauth2client.service_account import ServiceAccountCredentials

from .cache import StaleCache
from .config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

# Permiso completo para leer menú/inventario y descontar o restablecer stock
SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]
TZ_LOCAL = ZoneInfo("America/Mexico_City")

COLUMNAS_REQUERIDAS: dict[str, list[str]] = {
    "Inventario_Bebidas": [],
    "Menu_Productos": [],
    "Inventario_Insumos_Mermas": [],
    "Registro_Ventas": [],
    "Dashboard_Resumen": [],
}


class SheetsError(Exception):
    """Error al acceder o interpretar la hoja de cálculo."""


_cache = StaleCache(ttl=settings.cache_ttl_seconds)
_client: gspread.Client | None = None
_client_lock = threading.Lock()
_stock_lock = threading.Lock()


def _crear_cliente() -> gspread.Client:
    try:
        if settings.google_service_account_json:
            info = json.loads(settings.google_service_account_json)
            creds = ServiceAccountCredentials.from_json_keyfile_dict(info, SCOPES)
        elif settings.google_service_account_file:
            creds = ServiceAccountCredentials.from_json_keyfile_name(
                settings.google_service_account_file, SCOPES
            )
        else:
            raise SheetsError(
                "Falta GOOGLE_SERVICE_ACCOUNT_FILE o GOOGLE_SERVICE_ACCOUNT_JSON."
            )
        return gspread.authorize(creds)
    except SheetsError:
        raise
    except Exception as exc:
        raise SheetsError(f"No se pudo autenticar con Google: {exc}") from exc


def _obtener_cliente(reiniciar: bool = False) -> gspread.Client:
    global _client
    with _client_lock:
        if _client is None or reiniciar:
            _client = _crear_cliente()
        return _client


def _limpiar_valor_texto(val: str) -> str | None:
    if val is None:
        return None
    v = str(val).strip()
    return None if v.lower() in ["", "none", "null", "nan", "undefined", "nat"] else v


def _normalizar_texto(texto: str) -> str:
    """Elimina acentos, espacios extra y convierte a minúsculas."""
    nfkd = unicodedata.normalize("NFKD", str(texto))
    sin_acentos = "".join([c for c in nfkd if not unicodedata.combining(c)])
    return re.sub(r"[^a-z0-9]", "", sin_acentos.lower())


def _a_float(valor: Any, default: float = 0.0) -> float:
    if valor is None:
        return default
    limpio = re.sub(r"[^0-9.\-]", "", str(valor).strip())
    if not limpio or limpio in ("-", ".", "-."):
        return default
    try:
        return float(limpio)
    except ValueError:
        return default


def _parsear_fecha(valor: Any) -> date | None:
    """Convierte fechas de Google Sheets (MM/DD/YYYY, DD/MM/YYYY o YYYY-MM-DD) a date."""
    if valor is None:
        return None
    texto = str(valor).strip()
    if not texto or texto.lower() in ("none", "null", "nan", "nat", "n/a", "-"):
        return None

    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(texto[:10], fmt).date()
        except ValueError:
            continue
    return None


def parsear_receta_insumos(texto_ingredientes: Any) -> list[tuple[str, float]]:
    """Convierte 'INS-001:0.35, INS-006:0.08' o 'INS-001,INS-006' en [('INS-001', 0.35), ...]."""
    if texto_ingredientes is None:
        return []
    raw = str(texto_ingredientes).strip()
    if not raw or raw.lower() in ("none", "null", "nan"):
        return []

    resultado: list[tuple[str, float]] = []
    for token in re.split(r"[,;|]+", raw):
        parte = token.strip()
        if not parte:
            continue
        if ":" in parte:
            id_raw, cant_raw = parte.split(":", 1)
            insumo_id = id_raw.strip().upper()
            cantidad = max(0.0, _a_float(cant_raw, 1.0))
        else:
            insumo_id = parte.strip().upper()
            cantidad = 1.0
        if insumo_id:
            resultado.append((insumo_id, cantidad))
    return resultado


def evaluar_estado_insumos(
    df_insumos: pd.DataFrame | None, hoy: date | None = None
) -> dict[str, dict[str, Any]]:
    """Evalúa stock real, caducidad (<0 días) y urgencia (0..3 días) de cada insumo."""
    fecha_hoy = hoy or datetime.now(TZ_LOCAL).date()
    estado_por_id: dict[str, dict[str, Any]] = {}

    if df_insumos is None or df_insumos.empty:
        return estado_por_id

    for _, fila in df_insumos.iterrows():
        ins_id = str(fila.get("ID_Insumo", "")).strip().upper()
        if not ins_id:
            continue

        stock_raw = _a_float(fila.get("Stock_Actual", 0), 0.0)
        fecha_cad = _parsear_fecha(fila.get("Fecha_Caducidad"))
        dias_restantes = (fecha_cad - fecha_hoy).days if fecha_cad else None

        caducado = dias_restantes is not None and dias_restantes < 0
        por_caducar_3d = dias_restantes is not None and 0 <= dias_restantes <= 3
        stock_utilizable = 0.0 if caducado else max(0.0, stock_raw)
        disponible = stock_utilizable > 0

        estado_por_id[ins_id] = {
            "id": ins_id,
            "nombre": str(fila.get("Nombre_Insumo", "")).strip(),
            "stock_raw": stock_raw,
            "stock_utilizable": stock_utilizable,
            "disponible": disponible,
            "caducado": caducado,
            "por_caducar_3d": por_caducar_3d,
            "dias_para_caducar": dias_restantes,
        }

    return estado_por_id


def evaluar_disponibilidad_producto(
    producto_id: str,
    ingredientes_clave: Any,
    estado_insumos: dict[str, dict[str, Any]],
    df_bebidas: pd.DataFrame | None = None,
) -> dict[str, Any]:
    """Determina si un producto tiene stock suficiente y si debe llevar 'Sugerencia del chef'."""
    pid = str(producto_id or "").strip().upper()

    if pid.startswith("BEB") and df_bebidas is not None and not df_bebidas.empty:
        for _, row in df_bebidas.iterrows():
            if str(row.get("ID_Bebida", "")).strip().upper() == pid:
                cant = _a_float(row.get("Cantidad_Actual", 0), 0.0)
                return {
                    "en_stock": cant > 0,
                    "sugerencia_chef": False,
                    "motivo_agotado": None if cant > 0 else "Bebida agotada",
                }

    receta = parsear_receta_insumos(ingredientes_clave)
    if not receta:
        return {"en_stock": True, "sugerencia_chef": False, "motivo_agotado": None}

    sugerencia_chef = False
    for ins_id, requerido in receta:
        if ins_id.startswith("BEB") and df_bebidas is not None and not df_bebidas.empty:
            fila_beb = df_bebidas[
                df_bebidas["ID_Bebida"].astype(str).str.strip().str.upper() == ins_id
            ]
            if not fila_beb.empty:
                cant_beb = _a_float(fila_beb.iloc[0].get("Cantidad_Actual", 0), 0.0)
                if cant_beb < max(1.0, requerido):
                    return {
                        "en_stock": False,
                        "sugerencia_chef": False,
                        "motivo_agotado": f"Sin stock de {ins_id}",
                    }
            continue

        info_ins = estado_insumos.get(ins_id)
        if not info_ins:
            continue

        if info_ins["caducado"]:
            return {
                "en_stock": False,
                "sugerencia_chef": False,
                "motivo_agotado": f"Insumo caducado ({info_ins['nombre']})",
            }

        if info_ins["stock_utilizable"] < requerido or info_ins["stock_utilizable"] <= 0:
            return {
                "en_stock": False,
                "sugerencia_chef": False,
                "motivo_agotado": f"Sin stock de {info_ins['nombre']}",
            }

        if info_ins["por_caducar_3d"]:
            sugerencia_chef = True

    return {
        "en_stock": True,
        "sugerencia_chef": sugerencia_chef,
        "motivo_agotado": None,
    }


def _a_dataframe(valores: list[list[str]]) -> pd.DataFrame:
    """Matriz de celdas -> DataFrame con manejo ultra seguro de columnas."""
    if not valores:
        return pd.DataFrame()

    encabezado = [str(h).strip() for h in valores[0]]
    n = len(encabezado)
    filas = [(f + [""] * n)[:n] for f in valores[1:]]
    df = pd.DataFrame(filas, columns=encabezado)

    if not df.empty:
        df = df[df.apply(lambda r: any(str(v).strip() for v in r), axis=1)].reset_index(
            drop=True
        )

    col_temp = None
    col_img = None
    col_desc = None

    for col in df.columns:
        norm = _normalizar_texto(col)
        if norm in ["temperaturaideal", "tempideal", "temperatura"] and not col_temp:
            col_temp = col
        elif norm in ["imagen", "imagenurl", "foto"] and not col_img:
            col_img = col
        elif norm in ["descripcion", "descripcionlarga", "detalles", "ingredientes"] and not col_desc:
            col_desc = col

    if col_temp and col_temp in df.columns:
        df["Temperatura_Ideal"] = df[col_temp].astype(str).apply(lambda x: str(x).strip().lower())
    else:
        df["Temperatura_Ideal"] = "indiferente"

    if col_img and col_img in df.columns:
        df["imagenUrl"] = df[col_img].astype(str).apply(_limpiar_valor_texto)
    else:
        df["imagenUrl"] = None

    if col_desc and col_desc in df.columns:
        desc_limpia = df[col_desc].astype(str).apply(_limpiar_valor_texto)
        df["descripcion"] = desc_limpia
        df["Descripcion"] = desc_limpia
    else:
        df["descripcion"] = None
        df["Descripcion"] = None

    return df


def _abrir_libro() -> gspread.Spreadsheet:
    try:
        return _obtener_cliente().open_by_key(settings.google_sheet_id)
    except Exception:
        logger.info("Reintentando con un cliente nuevo de gspread.")
        return _obtener_cliente(reiniciar=True).open_by_key(settings.google_sheet_id)


def _descargar() -> dict[str, pd.DataFrame]:
    """Lee las pestañas del documento de forma inteligente y ultra tolerante."""
    try:
        libro = _abrir_libro()
        hojas = {ws.title.strip(): ws for ws in libro.worksheets()}
        logger.info(f"Pestañas encontradas en Google Sheets: {list(hojas.keys())}")

        tablas: dict[str, pd.DataFrame] = {}

        hoja_menu_key = None
        for nombre_hoja in hojas.keys():
            if "menu" in nombre_hoja.lower() or "productos" in nombre_hoja.lower():
                hoja_menu_key = nombre_hoja
                break

        if not hoja_menu_key and hojas:
            hoja_menu_key = list(hojas.keys())[0]

        if hoja_menu_key:
            df_menu = _a_dataframe(hojas[hoja_menu_key].get_all_values())
            tablas["Menu_Productos"] = df_menu
            tablas[hoja_menu_key] = df_menu

        for nombre in COLUMNAS_REQUERIDAS.keys():
            if nombre in tablas:
                continue
            if nombre in hojas:
                tablas[nombre] = _a_dataframe(hojas[nombre].get_all_values())
            else:
                tablas[nombre] = pd.DataFrame()

        return tablas
    except SheetsError:
        raise
    except Exception as exc:
        raise SheetsError(f"Error leyendo Google Sheets: {exc}") from exc


def invalidar_cache_tablas() -> None:
    """Limpia la caché en memoria para forzar lectura fresca tras descontar o restablecer stock."""
    for attr in ("clear", "invalidate"):
        fn = getattr(_cache, attr, None)
        if callable(fn):
            try:
                if attr == "invalidate":
                    fn("tablas")
                else:
                    fn()
                return
            except Exception:
                pass
    datos_internos = getattr(_cache, "_store", None) or getattr(_cache, "_data", None)
    if isinstance(datos_internos, dict):
        datos_internos.clear()


def obtener_tablas() -> dict[str, pd.DataFrame]:
    """Devuelve las pestañas como DataFrames (caché TTL + stale-if-error)."""
    return _cache.get_or_load("tablas", _descargar)


def _col_a_letra(col_idx_1_based: int) -> str:
    resultado = ""
    n = col_idx_1_based
    while n > 0:
        n, rem = divmod(n - 1, 26)
        resultado = chr(65 + rem) + resultado
    return resultado


def _aplicar_movimiento_stock(
    items_ordenados: list[dict[str, Any]], signo: float
) -> dict[str, Any]:
    """Aplica resta (signo=-1.0) o devolución (signo=+1.0) de stock en Google Sheets."""
    if not items_ordenados:
        return {"actualizado": False, "nuevos_stocks": {}}

    with _stock_lock:
        try:
            libro = _abrir_libro()
            hojas = {ws.title.strip(): ws for ws in libro.worksheets()}

            ws_menu = hojas.get("Menu_Productos")
            ws_insumos = hojas.get("Inventario_Insumos_Mermas")
            ws_bebidas = hojas.get("Inventario_Bebidas")

            if not ws_menu:
                return {"actualizado": False, "motivo": "No existe pestaña Menu_Productos"}

            valores_menu = ws_menu.get_all_values()
            if len(valores_menu) < 2:
                return {"actualizado": False, "motivo": "Menu_Productos vacío"}

            enc_menu = [h.strip() for h in valores_menu[0]]
            idx_prod_id = enc_menu.index("ID_Producto")
            idx_ing = enc_menu.index("Ingredientes_Clave")

            recetas_por_producto: dict[str, list[tuple[str, float]]] = {}
            for fila in valores_menu[1:]:
                if len(fila) > idx_prod_id:
                    pid = fila[idx_prod_id].strip().upper()
                    ing_txt = fila[idx_ing] if len(fila) > idx_ing else ""
                    if pid:
                        recetas_por_producto[pid] = parsear_receta_insumos(ing_txt)

            movimiento_insumos: dict[str, float] = {}
            movimiento_bebidas: dict[str, float] = {}

            for item in items_ordenados:
                pid = str(item.get("producto_id", "")).strip().upper()
                cantidad_pedida = max(1, int(item.get("cantidad", 1)))
                if not pid:
                    continue

                if pid.startswith("BEB"):
                    movimiento_bebidas[pid] = movimiento_bebidas.get(pid, 0.0) + float(
                        cantidad_pedida
                    )
                else:
                    for ing_id, cant_unitaria in recetas_por_producto.get(pid, []):
                        total_mov = round(cant_unitaria * cantidad_pedida, 4)
                        if ing_id.startswith("BEB"):
                            movimiento_bebidas[ing_id] = (
                                movimiento_bebidas.get(ing_id, 0.0) + total_mov
                            )
                        else:
                            movimiento_insumos[ing_id] = (
                                movimiento_insumos.get(ing_id, 0.0) + total_mov
                            )

            actualizaciones_realizadas: dict[str, float] = {}

            if ws_insumos and movimiento_insumos:
                vals_ins = ws_insumos.get_all_values()
                if len(vals_ins) >= 2:
                    enc_ins = [h.strip() for h in vals_ins[0]]
                    col_id = enc_ins.index("ID_Insumo")
                    col_stock = enc_ins.index("Stock_Actual")
                    letra_stock = _col_a_letra(col_stock + 1)

                    batch_ins = []
                    for row_num, fila in enumerate(vals_ins[1:], start=2):
                        if len(fila) <= col_id:
                            continue
                        ins_id = fila[col_id].strip().upper()
                        if ins_id in movimiento_insumos:
                            actual = _a_float(
                                fila[col_stock] if len(fila) > col_stock else 0, 0.0
                            )
                            nuevo = round(
                                max(0.0, actual + (signo * movimiento_insumos[ins_id])), 4
                            )
                            batch_ins.append(
                                {"range": f"{letra_stock}{row_num}", "values": [[nuevo]]}
                            )
                            actualizaciones_realizadas[ins_id] = nuevo

                    if batch_ins:
                        ws_insumos.batch_update(batch_ins, value_input_option="USER_ENTERED")

            if ws_bebidas and movimiento_bebidas:
                vals_beb = ws_bebidas.get_all_values()
                if len(vals_beb) >= 2:
                    enc_beb = [h.strip() for h in vals_beb[0]]
                    col_id = enc_beb.index("ID_Bebida")
                    col_cant = enc_beb.index("Cantidad_Actual")
                    letra_cant = _col_a_letra(col_cant + 1)

                    batch_beb = []
                    for row_num, fila in enumerate(vals_beb[1:], start=2):
                        if len(fila) <= col_id:
                            continue
                        beb_id = fila[col_id].strip().upper()
                        if beb_id in movimiento_bebidas:
                            actual = _a_float(
                                fila[col_cant] if len(fila) > col_cant else 0, 0.0
                            )
                            nuevo = round(
                                max(0.0, actual + (signo * movimiento_bebidas[beb_id])), 4
                            )
                            batch_beb.append(
                                {"range": f"{letra_cant}{row_num}", "values": [[nuevo]]}
                            )
                            actualizaciones_realizadas[beb_id] = nuevo

                    if batch_beb:
                        ws_bebidas.batch_update(batch_beb, value_input_option="USER_ENTERED")

            invalidar_cache_tablas()
            return {"actualizado": True, "nuevos_stocks": actualizaciones_realizadas}
        except Exception as exc:
            logger.exception("Error actualizando stock en Google Sheets: %s", exc)
            return {"actualizado": False, "error": str(exc)}


def descontar_stock_orden(items_ordenados: list[dict[str, Any]]) -> dict[str, Any]:
    """Descuenta en Google Sheets los insumos y bebidas usados en una orden."""
    return _aplicar_movimiento_stock(items_ordenados, signo=-1.0)


def restablecer_stock_orden(items_ordenados: list[dict[str, Any]]) -> dict[str, Any]:
    """Devuelve al Google Sheet los insumos y bebidas de una orden regresada."""
    return _aplicar_movimiento_stock(items_ordenados, signo=+1.0)


def obtener_dashboard() -> list[dict[str, str]]:
    """KPIs de 'Dashboard_Resumen'."""
    df = obtener_tablas().get("Dashboard_Resumen")
    if df is None or df.empty:
        return []
    kpis = []
    for fila in df.itertuples(index=False):
        celdas = list(fila) + ["", "", ""]
        if str(celdas[0]).strip():
            kpis.append(
                {
                    "metrica": str(celdas[0]).strip(),
                    "valor": str(celdas[1]).strip(),
                    "nota": str(celdas[2]).strip(),
                }
            )
    return kpis
