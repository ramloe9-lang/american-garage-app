"""Motor de priorización del menú (score 0-100) y Margin Guard."""
import logging
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any

import pandas as pd

from .schemas import ItemMenu
from .sheets import evaluar_estado_insumos, parsear_receta_insumos
from .utils import a_float, a_fraccion, normalizar

logger = logging.getLogger(__name__)

# --- Parámetros del negocio -------------------------------------------------
PUNTAJE_BASE = 50
BONO_URGENTE = 40
PENALIZACION_MARGEN = 30
BONO_CLIMA = 20
MARGEN_MINIMO = 0.45
TEMP_FRIA_C = 18.0
TEMP_CALUROSA_C = 25.0
MAX_DESCUENTO = 0.70  # tope de seguridad ante errores de captura en la hoja (ej. 150%)

INSIGNIA_CHEF = "👨‍🍳 Sugerencia del Chef"
INSIGNIA_FRIO = "🌧️ Especial para Clima Frío"
INSIGNIA_CALOR = "☀️ Recomendación para el Calor"

# Estados ya normalizados
ESTADO_AGOTADO = "agotado"
ESTADO_CADUCADO = "caducado"
ESTADO_URGENTE = "urgente (vence pronto)"
ESTADO_URGENTE_HOY = "urgente (vence hoy)"
ESTADO_COSTO_ELEVADO = "costo elevado"

# Temperatura_Ideal aceptada (sin acentos, en minúsculas)
TEMPS_CALIENTES = {"caliente", "calido"}
TEMPS_FRIAS = {"frio", "fresco", "helado", "calor"}


def _sin_acentos(texto: object) -> str:
    """Minúsculas, sin espacios extremos ni acentos ('Frío' -> 'frio')."""
    s = unicodedata.normalize("NFKD", str(texto or ""))
    return "".join(c for c in s if not unicodedata.combining(c)).strip().lower()


def _extraer_ids_ingredientes(valor: Any) -> list[str]:
    """Extrae IDs/referencias limpias sin cantidades ('INS-001:0.35' -> 'INS-001')."""
    if valor is None:
        return []
    raw = str(valor).strip()
    if not raw or raw.lower() in ("none", "null", "nan"):
        return []
    ids: list[str] = []
    for token in re.split(r"[,;|]+", raw):
        parte = token.strip()
        if not parte:
            continue
        id_limpio = parte.split(":", 1)[0].strip()
        if id_limpio:
            ids.append(id_limpio)
    return ids


@dataclass
class Insumo:
    id: str
    nombre: str
    estado: str
    costo_anterior: float
    costo_actual: float
    descuento: float
    stock_utilizable: float = 0.0
    caducado: bool = False
    por_caducar_3d: bool = False


@dataclass
class Producto:
    id: str
    nombre: str
    categoria: str
    precio: float
    costo: float
    temperatura: str
    ingredientes: list[str] = field(default_factory=list)
    receta: list[tuple[str, float]] = field(default_factory=list)
    estado_stock: str = ""
    cantidad_stock: float | None = None
    imagen: str | None = None
    descripcion: str | None = None


class IndiceInsumos:
    """Resuelve referencias de Ingredientes_Clave por ID o nombre y aplica caducidad/stock."""

    def __init__(self, df: pd.DataFrame | None) -> None:
        self.por_id: dict[str, Insumo] = {}
        self.por_nombre: dict[str, Insumo] = {}

        if df is None or df.empty:
            return

        eval_fechas = evaluar_estado_insumos(df)

        for r in df.to_dict("records"):
            id_insumo = str(r.get("ID_Insumo", "")).strip().upper()
            if not id_insumo:
                continue

            info_eval = eval_fechas.get(id_insumo, {})
            caducado = bool(info_eval.get("caducado", False))
            por_caducar_3d = bool(info_eval.get("por_caducar_3d", False))
            stock_util = float(info_eval.get("stock_utilizable", 0.0))

            estado_hoja = normalizar(r.get("Estado_Insumo", ""))
            if caducado or estado_hoja == ESTADO_CADUCADO:
                estado_final = ESTADO_CADUCADO
                caducado = True
                por_caducar_3d = False
                stock_util = 0.0
            elif stock_util <= 0 or estado_hoja == ESTADO_AGOTADO:
                estado_final = ESTADO_AGOTADO
                por_caducar_3d = False
            elif por_caducar_3d or "urgente" in estado_hoja or "vence" in estado_hoja:
                estado_final = ESTADO_URGENTE
                por_caducar_3d = True
            else:
                estado_final = estado_hoja

            ins = Insumo(
                id=id_insumo,
                nombre=str(r.get("Nombre_Insumo", "")).strip(),
                estado=estado_final,
                costo_anterior=a_float(r.get("Costo_Anterior")),
                costo_actual=a_float(r.get("Costo_Actual")),
                descuento=a_fraccion(r.get("Descuento_Sugerido")),
                stock_utilizable=stock_util,
                caducado=caducado,
                por_caducar_3d=por_caducar_3d,
            )
            self.por_id.setdefault(ins.id, ins)
            if ins.nombre:
                self.por_nombre.setdefault(normalizar(ins.nombre), ins)

    def resolver(self, referencias: list[str]) -> list[Insumo]:
        resueltos = []
        for ref in referencias:
            ins = self.por_id.get(ref.upper()) or self.por_nombre.get(normalizar(ref))
            if ins is None:
                logger.warning("Ingrediente '%s' no existe en inventario.", ref)
                continue
            resueltos.append(ins)
        return resueltos


def _temperatura_ideal(r: dict) -> str:
    valor = (
        r.get("Temperatura_Ideal")
        or r.get("temperatura_ideal")
        or r.get("temp_ideal")
        or ""
    )
    return normalizar(valor)


def cargar_productos(tablas: dict[str, pd.DataFrame]) -> list[Producto]:
    """Une platillos y bebidas. Omite filas sin ID, sin nombre o con precio <= 0;
    ante IDs duplicados gana la primera fila."""
    productos: list[Producto] = []
    vistos: set[str] = set()

    def agregar(p: Producto) -> None:
        clave = p.id.upper()
        if p.precio <= 0:
            logger.warning("Producto '%s' omitido: precio de venta inválido.", p.id)
            return
        if clave in vistos:
            logger.warning(
                "ID de producto duplicado '%s': se conserva la primera fila.", p.id
            )
            return
        vistos.add(clave)
        productos.append(p)

    df_menu = tablas.get("Menu_Productos")
    if df_menu is not None and not df_menu.empty:
        for r in df_menu.to_dict("records"):
            pid = str(r.get("ID_Producto", "")).strip()
            nombre = str(r.get("Nombre_Producto", "")).strip()
            if not pid or not nombre:
                continue

            desc_val = (
                r.get("descripcion")
                or r.get("Descripcion")
                or r.get("Descripción")
                or r.get("descripcion_larga")
                or r.get("detalles")
            )
            descripcion_limpia = (
                str(desc_val).strip()
                if desc_val
                and str(desc_val).strip().lower()
                not in ["", "none", "null", "undefined", "nan"]
                else None
            )

            ing_raw = r.get("Ingredientes_Clave", "")
            agregar(
                Producto(
                    id=pid,
                    nombre=nombre,
                    categoria=str(r.get("Categoria", "")).strip(),
                    precio=a_float(r.get("Precio_Venta")),
                    costo=a_float(r.get("Costo_Estimado")),
                    temperatura=_temperatura_ideal(r),
                    ingredientes=_extraer_ids_ingredientes(ing_raw),
                    receta=parsear_receta_insumos(ing_raw),
                    imagen=str(
                        r.get("Imagen") or r.get("imagen") or r.get("imagenUrl") or ""
                    ).strip()
                    or None,
                    descripcion=descripcion_limpia,
                )
            )

    df_bebidas = tablas.get("Inventario_Bebidas")
    if df_bebidas is not None and not df_bebidas.empty:
        for r in df_bebidas.to_dict("records"):
            pid = str(r.get("ID_Bebida", "")).strip()
            nombre = str(r.get("Nombre_Producto", "")).strip()
            if not pid or not nombre:
                continue

            desc_val_bebida = (
                r.get("descripcion")
                or r.get("Descripcion")
                or r.get("Descripción")
            )
            desc_bebida_limpia = (
                str(desc_val_bebida).strip()
                if desc_val_bebida
                and str(desc_val_bebida).strip().lower()
                not in ["", "none", "null", "undefined", "nan"]
                else None
            )

            cant_bebida = a_float(r.get("Cantidad_Actual", 0), 0.0)
            estado_beb = normalizar(r.get("Estado_Stock", ""))
            if cant_bebida <= 0:
                estado_beb = ESTADO_AGOTADO

            agregar(
                Producto(
                    id=pid,
                    nombre=nombre,
                    categoria=str(r.get("Categoria", "")).strip(),
                    precio=a_float(r.get("Precio_Venta")),
                    costo=a_float(r.get("Precio_Costo")),
                    temperatura=_temperatura_ideal(r),
                    estado_stock=estado_beb,
                    cantidad_stock=cant_bebida,
                    imagen=str(
                        r.get("Imagen") or r.get("imagen") or r.get("imagenUrl") or ""
                    ).strip()
                    or None,
                    descripcion=desc_bebida_limpia,
                )
            )

    return productos


def recalcular_costo(
    producto: Producto, insumos: list[Insumo], total_ingredientes: int = 0
) -> float:
    """Costo real del platillo tras alzas de insumos clave."""
    if not insumos or producto.costo <= 0:
        return producto.costo
    n = max(total_ingredientes, len(insumos))
    cuota = producto.costo / n
    total = cuota * (n - len(insumos))
    for ins in insumos:
        factor = 1.0
        if ins.estado == ESTADO_COSTO_ELEVADO and ins.costo_anterior > 0:
            factor = ins.costo_actual / ins.costo_anterior
        total += cuota * factor
    return total


def evaluar_producto(
    p: Producto, indice: IndiceInsumos, temp_c: float | None
) -> ItemMenu | None:
    """Aplica las reglas A-D estrictamente."""
    if p.estado_stock == ESTADO_AGOTADO:
        return None
    if p.cantidad_stock is not None and p.cantidad_stock <= 0:
        return None

    insumos = indice.resolver(p.ingredientes)

    # Regla A: caducado o sin stock suficiente => quitar del menú
    if any(
        i.caducado or i.estado in (ESTADO_AGOTADO, ESTADO_CADUCADO)
        for i in insumos
    ):
        return None

    for ins_id, cant_requerida in p.receta:
        ins_obj = indice.por_id.get(ins_id.upper())
        if ins_obj is not None:
            if ins_obj.caducado or ins_obj.estado == ESTADO_CADUCADO:
                return None
            if ins_obj.stock_utilizable < max(0.0, cant_requerida):
                return None

    score = PUNTAJE_BASE
    insignias: list[str] = []
    descuento = 0.0

    # Regla B: urgencia de caducidad (vence en 0 a 3 días) => Sugerencia del Chef
    urgentes = [
        i
        for i in insumos
        if i.por_caducar_3d
        or i.estado in (ESTADO_URGENTE, ESTADO_URGENTE_HOY)
    ]
    if urgentes:
        score += BONO_URGENTE
        insignias.append(INSIGNIA_CHEF)
        descuento = min(max(i.descuento for i in urgentes), MAX_DESCUENTO)

    # Regla C: Margin Guard
    if (
        any(i.estado == ESTADO_COSTO_ELEVADO for i in insumos)
        and p.precio > 0
        and p.costo > 0
    ):
        costo_real = recalcular_costo(p, insumos, len(p.ingredientes))
        margen = round((p.precio - costo_real) / p.precio, 4)
        if margen < MARGEN_MINIMO:
            score -= PENALIZACION_MARGEN

    # Regla D: clima estricto
    temp_norm = _sin_acentos(p.temperatura)
    if temp_c is not None:
        if temp_c < TEMP_FRIA_C:
            if temp_norm in TEMPS_CALIENTES:
                score += BONO_CLIMA
                insignias.append(INSIGNIA_FRIO)
        elif temp_c > TEMP_CALUROSA_C:
            if temp_norm in TEMPS_FRIAS:
                score += BONO_CLIMA
                insignias.append(INSIGNIA_CALOR)

    return ItemMenu(
        id=p.id,
        nombre=p.nombre,
        categoria=p.categoria,
        precio_original=round(p.precio, 2),
        precio_final=round(p.precio * (1 - descuento), 2),
        descuento_aplicado=round(descuento * 100, 2),
        insignia_sugerida=insignias[0] if insignias else None,
        insignias=insignias,
        prioridad_score=max(0, min(100, score)),
        temperatura_ideal=p.temperatura,
        imagenUrl=p.imagen,
        descripcion=p.descripcion,
    )


def construir_menu(
    tablas: dict[str, pd.DataFrame], temp_c: float | None
) -> list[ItemMenu]:
    """Menú final ordenado."""
    indice = IndiceInsumos(tablas.get("Inventario_Insumos_Mermas"))
    items: list[ItemMenu] = []
    for p in cargar_productos(tablas):
        try:
            item = evaluar_producto(p, indice, temp_c)
        except Exception:
            logger.exception("Producto '%s' omitido por error al evaluarlo.", p.id)
            continue
        if item is not None:
            items.append(item)
    items.sort(key=lambda it: (-it.prioridad_score, it.nombre.casefold()))
    return items
