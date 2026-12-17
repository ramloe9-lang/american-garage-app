"""Gestión de Inventario (Insumos, Bebidas y Menú) en PostgreSQL (Neon)."""
from __future__ import annotations

import json
import os
import threading
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from .auth_pin import requerir_admin

try:
    import psycopg
except ImportError:
    psycopg = None  # type: ignore[assignment]

DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
NEGOCIO_ID = os.environ.get("VISIAK_NEGOCIO_ID", "default").strip() or "default"
DATA_DIR = Path(
    os.environ.get("VISIAK_DATA_DIR") or os.environ.get("RENDER_DISK_PATH") or "data"
)
INVENTARIO_BACKUP_FILE = DATA_DIR / "visiak_inventario_backup.json"

_lock = threading.Lock()


# ---------------------------------------------------------------------------
# Modelos Pydantic para creación y edición desde /inventario
# ---------------------------------------------------------------------------
class InsumoIn(BaseModel):
    id_insumo: str = Field(min_length=1)
    nombre_insumo: str = Field(min_length=1)
    categoria: str = ""
    unidad: str = "kg"
    stock_actual: float = 0.0
    fecha_caducidad: str = ""  # YYYY-MM-DD o MM/DD/YYYY
    costo_anterior: float = 0.0
    costo_actual: float = 0.0
    descuento_sugerido: float = 0.0  # porcentaje 0..100


class BebidaIn(BaseModel):
    id_bebida: str = Field(min_length=1)
    nombre_producto: str = Field(min_length=1)
    categoria: str = "Bebidas"
    unidad_medida: str = "Botella"
    cantidad_actual: float = 0.0
    stock_minimo: float = 0.0
    precio_venta: float = 0.0
    precio_costo: float = 0.0
    temperatura_ideal: str = "calor"
    imagen: str = ""


class ProductoMenuIn(BaseModel):
    id_producto: str = Field(min_length=1)
    nombre_producto: str = Field(min_length=1)
    categoria: str = "Entradas"
    precio_venta: float = 0.0
    costo_estimado: float = 0.0
    temperatura_ideal: str = "indiferente"
    ingredientes_clave: str = ""
    imagen: str = ""
    descripcion: str = ""


# ---------------------------------------------------------------------------
# Datos semilla iniciales (basados en tus hojas actuales; Imagen vacía)
# ---------------------------------------------------------------------------
SEMILLA_INSUMOS: list[dict[str, Any]] = [
    {"id_insumo": "INS-001", "nombre_insumo": "Alitas de Pollo", "categoria": "Carnes", "unidad": "kg", "stock_actual": 8.7, "fecha_caducidad": "2027-12-01", "costo_anterior": 65.0, "costo_actual": 68.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-002", "nombre_insumo": "Pechuga de Pollo", "categoria": "Carnes", "unidad": "kg", "stock_actual": 7.25, "fecha_caducidad": "2027-12-08", "costo_anterior": 85.0, "costo_actual": 85.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-003", "nombre_insumo": "Carne Molida de Res", "categoria": "Carnes", "unidad": "kg", "stock_actual": 9.54, "fecha_caducidad": "2027-12-16", "costo_anterior": 120.0, "costo_actual": 125.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-004", "nombre_insumo": "Tocino Ahumado", "categoria": "Embutidos", "unidad": "kg", "stock_actual": 0.92, "fecha_caducidad": "2027-12-16", "costo_anterior": 140.0, "costo_actual": 140.0, "descuento_sugerido": 15.0},
    {"id_insumo": "INS-005", "nombre_insumo": "Queso Cheddar", "categoria": "Lácteos", "unidad": "Paquete", "stock_actual": 6.0, "fecha_caducidad": "2027-12-20", "costo_anterior": 95.0, "costo_actual": 95.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-006", "nombre_insumo": "Salsa Búfalo Secreta", "categoria": "Salsas", "unidad": "Litro", "stock_actual": 3.59, "fecha_caducidad": "2027-12-15", "costo_anterior": 50.0, "costo_actual": 50.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-007", "nombre_insumo": "Aguacate Hass", "categoria": "Vegetales", "unidad": "kg", "stock_actual": 2.52, "fecha_caducidad": "2027-12-12", "costo_anterior": 40.0, "costo_actual": 72.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-008", "nombre_insumo": "Pan Brioche de Papa", "categoria": "Panadería", "unidad": "Piezas", "stock_actual": 3.0, "fecha_caducidad": "2027-12-12", "costo_anterior": 4.5, "costo_actual": 4.5, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-009", "nombre_insumo": "Queso Americano", "categoria": "Lácteos", "unidad": "Piezas", "stock_actual": 13.0, "fecha_caducidad": "2027-12-18", "costo_anterior": 2.5, "costo_actual": 2.5, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-010", "nombre_insumo": "Lechuga Fresca", "categoria": "Vegetales", "unidad": "kg", "stock_actual": 4.82, "fecha_caducidad": "2027-12-05", "costo_anterior": 35.0, "costo_actual": 35.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-011", "nombre_insumo": "Tomate", "categoria": "Vegetales", "unidad": "kg", "stock_actual": 5.76, "fecha_caducidad": "2027-12-06", "costo_anterior": 32.0, "costo_actual": 32.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-012", "nombre_insumo": "Cebolla", "categoria": "Vegetales", "unidad": "kg", "stock_actual": 4.36, "fecha_caducidad": "2027-12-10", "costo_anterior": 28.0, "costo_actual": 28.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-013", "nombre_insumo": "Pepinillos", "categoria": "Vegetales", "unidad": "kg", "stock_actual": 3.0, "fecha_caducidad": "2027-12-20", "costo_anterior": 65.0, "costo_actual": 65.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-014", "nombre_insumo": "Aderezo Ranch", "categoria": "Salsas", "unidad": "Litro", "stock_actual": 3.1, "fecha_caducidad": "2027-12-14", "costo_anterior": 55.0, "costo_actual": 55.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-015", "nombre_insumo": "Apio y Zanahoria", "categoria": "Vegetales", "unidad": "kg", "stock_actual": 3.1, "fecha_caducidad": "2027-12-04", "costo_anterior": 38.0, "costo_actual": 38.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-016", "nombre_insumo": "Salchicha Jumbo", "categoria": "Embutidos", "unidad": "Piezas", "stock_actual": 30.0, "fecha_caducidad": "2027-12-15", "costo_anterior": 14.0, "costo_actual": 14.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-017", "nombre_insumo": "Pan para Hot Dog", "categoria": "Panadería", "unidad": "Piezas", "stock_actual": 30.0, "fecha_caducidad": "2027-12-12", "costo_anterior": 4.0, "costo_actual": 4.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-018", "nombre_insumo": "Papas a la Francesa", "categoria": "Vegetales", "unidad": "kg", "stock_actual": 11.4, "fecha_caducidad": "2027-12-25", "costo_anterior": 42.0, "costo_actual": 42.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-019", "nombre_insumo": "Aros de Cebolla", "categoria": "Vegetales", "unidad": "Piezas", "stock_actual": 100.0, "fecha_caducidad": "2027-12-18", "costo_anterior": 2.0, "costo_actual": 2.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-020", "nombre_insumo": "Salsa BBQ", "categoria": "Salsas", "unidad": "Litro", "stock_actual": 3.59, "fecha_caducidad": "2027-12-18", "costo_anterior": 52.0, "costo_actual": 52.0, "descuento_sugerido": 0.0},
    {"id_insumo": "INS-021", "nombre_insumo": "Aderezo de la Casa", "categoria": "Salsas", "unidad": "Litro", "stock_actual": 2.89, "fecha_caducidad": "2027-12-10", "costo_anterior": 48.0, "costo_actual": 48.0, "descuento_sugerido": 0.0},
]

SEMILLA_BEBIDAS: list[dict[str, Any]] = [
    {"id_bebida": "BEB-001", "nombre_producto": "Cerveza Clara de Barril", "categoria": "Cerveza", "unidad_medida": "Botella", "cantidad_actual": 118.0, "stock_minimo": 48.0, "precio_venta": 40.0, "precio_costo": 18.5, "temperatura_ideal": "calor", "imagen": ""},
    {"id_bebida": "BEB-002", "nombre_producto": "Cerveza Negra Artesanal", "categoria": "Cerveza", "unidad_medida": "Botella", "cantidad_actual": 14.0, "stock_minimo": 30.0, "precio_venta": 40.0, "precio_costo": 22.0, "temperatura_ideal": "calor", "imagen": ""},
    {"id_bebida": "BEB-003", "nombre_producto": "Cerveza IPA Importada", "categoria": "Cerveza", "unidad_medida": "Botella", "cantidad_actual": 5.0, "stock_minimo": 20.0, "precio_venta": 40.0, "precio_costo": 35.0, "temperatura_ideal": "calor", "imagen": ""},
    {"id_bebida": "BEB-004", "nombre_producto": "Refresco Cola 600ml", "categoria": "Refresco", "unidad_medida": "Botella", "cantidad_actual": 79.0, "stock_minimo": 30.0, "precio_venta": 40.0, "precio_costo": 12.0, "temperatura_ideal": "calor", "imagen": ""},
    {"id_bebida": "BEB-005", "nombre_producto": "Refresco Limón", "categoria": "Refresco", "unidad_medida": "Botella", "cantidad_actual": 38.0, "stock_minimo": 20.0, "precio_venta": 35.0, "precio_costo": 12.0, "temperatura_ideal": "calor", "imagen": ""},
    {"id_bebida": "BEB-006", "nombre_producto": "Malteada de Chocolate", "categoria": "Malteada", "unidad_medida": "Vaso", "cantidad_actual": 23.0, "stock_minimo": 15.0, "precio_venta": 60.0, "precio_costo": 28.0, "temperatura_ideal": "calor", "imagen": ""},
    {"id_bebida": "BEB-007", "nombre_producto": "Café Americano", "categoria": "Café", "unidad_medida": "Taza", "cantidad_actual": 45.0, "stock_minimo": 10.0, "precio_venta": 30.0, "precio_costo": 8.0, "temperatura_ideal": "frio", "imagen": ""},
    {"id_bebida": "BEB-008", "nombre_producto": "Té Helado con Limón", "categoria": "Té", "unidad_medida": "Vaso", "cantidad_actual": 34.0, "stock_minimo": 15.0, "precio_venta": 40.0, "precio_costo": 10.0, "temperatura_ideal": "calor", "imagen": ""},
]

SEMILLA_PRODUCTOS: list[dict[str, Any]] = [
    {"id_producto": "CMB-001", "nombre_producto": "Combo estrella", "categoria": "Combos", "precio_venta": 450.0, "costo_estimado": 170.5, "temperatura_ideal": "indiferente", "ingredientes_clave": "INS-001:0.35,INS-006:0.08,BEB-001:1", "imagen": "", "descripcion": "Una combinación de nuestros favoritos, ideal para compartir. Incluye alitas, boneless, papas sazonadas y aderezos de la casa."},
    {"id_producto": "PRD-001", "nombre_producto": "Alitas Búfalo/BBQ", "categoria": "Alitas", "precio_venta": 165.0, "costo_estimado": 58.0, "temperatura_ideal": "frio", "ingredientes_clave": "INS-001:0.35,INS-006:0.08", "imagen": "", "descripcion": "10 piezas de alitas de pollo fritas y crujientes, bañadas en salsa Búfalo o BBQ a elegir. Acompañadas de aderezo ranch y bastones de apio y zanahoria."},
    {"id_producto": "PRD-002", "nombre_producto": "Alitas Mega Pack", "categoria": "Alitas", "precio_venta": 310.0, "costo_estimado": 110.0, "temperatura_ideal": "indiferente", "ingredientes_clave": "INS-001:0.70,INS-006:0.15", "imagen": "", "descripcion": "20 piezas de alitas de pollo fritas y crujientes, bañadas en tus salsas favoritas Búfalo o BBQ. Incluyen aderezo ranch y bastones de apio y zanahoria."},
    {"id_producto": "PRD-003", "nombre_producto": "Boneless Crispy", "categoria": "Boneless", "precio_venta": 145.0, "costo_estimado": 48.0, "temperatura_ideal": "indiferente", "ingredientes_clave": "INS-002:0.25,INS-006:0.06", "imagen": "", "descripcion": "250 gramos de trozos de pechuga de pollo empanizados y fritos hasta quedar crujientes, bañados en salsa Búfalo o BBQ a elegir. Acompañados de aderezo ranch."},
    {"id_producto": "PRD-004", "nombre_producto": "Garage Classic Burger", "categoria": "Hamburguesas", "precio_venta": 130.0, "costo_estimado": 42.0, "temperatura_ideal": "indiferente", "ingredientes_clave": "INS-003:0.18,INS-008:1", "imagen": "", "descripcion": "Jugosa carne de res a la parrilla, acompañada de queso americano, lechuga fresca, tomate, cebolla y pepinillos, servida en pan brioche con aderezo especial."},
    {"id_producto": "PRD-005", "nombre_producto": "Bacon & Cheese Burger", "categoria": "Hamburguesas", "precio_venta": 175.0, "costo_estimado": 82.0, "temperatura_ideal": "indiferente", "ingredientes_clave": "INS-003:0.18,INS-004:0.06,INS-008:1", "imagen": "", "descripcion": "Jugosa carne de res a la parrilla con doble porción de tocino crujiente y queso americano derretido, acompañada de cebolla caramelizada y aderezo especial de la casa, en pan brioche."},
    {"id_producto": "PRD-006", "nombre_producto": "Guacamole Bacon Burger", "categoria": "Hamburguesas", "precio_venta": 180.0, "costo_estimado": 95.0, "temperatura_ideal": "calor", "ingredientes_clave": "INS-003:0.18,INS-004:0.05,INS-007:0.08,INS-008:1", "imagen": "", "descripcion": "Jugosa carne de res a la parrilla con guacamole fresco, tocino crujiente, queso americano, lechuga y tomate, servida en pan brioche con aderezo especial."},
    {"id_producto": "PRD-007", "nombre_producto": "Monster Chili Hot Dog", "categoria": "Hot Dogs", "precio_venta": 110.0, "costo_estimado": 48.0, "temperatura_ideal": "frio", "ingredientes_clave": "INS-016:1,INS-017:1,INS-003:0.10", "imagen": "", "descripcion": "Salchicha jumbo a la parrilla, cubierta con chili de carne, queso cheddar derretido y cebolla picada, servida en pan suave con un toque de mostaza."},
    {"id_producto": "PRD-008", "nombre_producto": "Papas sazonadas", "categoria": "Entradas", "precio_venta": 85.0, "costo_estimado": 38.0, "temperatura_ideal": "indiferente", "ingredientes_clave": "INS-018:0.25,INS-004:0.03", "imagen": "", "descripcion": "Papas fritas crujientes sazonadas con especias de la casa, cubiertas con queso cheddar derretido y trozos de tocino crujiente."},
    {"id_producto": "PRD-009", "nombre_producto": "Aros de Cebolla", "categoria": "Entradas", "precio_venta": 75.0, "costo_estimado": 22.0, "temperatura_ideal": "calor", "ingredientes_clave": "INS-019:10,INS-021:0.06", "imagen": "", "descripcion": "10 aros de cebolla fresca empanizados y fritos hasta obtener una textura dorada y crujiente. Acompañados de aderezo especial de la casa."},
]


# ---------------------------------------------------------------------------
# Helpers de cálculo y reglas de negocio (fórmulas migradas de Sheets)
# ---------------------------------------------------------------------------
def _parsear_fecha(valor: str) -> date | None:
    txt = str(valor or "").strip()
    if not txt:
        return None
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(txt, fmt).date()
        except ValueError:
            continue
    return None


def _dias_para_caducar(fecha_str: str) -> int | None:
    fecha_obj = _parsear_fecha(fecha_str)
    if fecha_obj is None:
        return None
    return (fecha_obj - date.today()).days


def _calcular_estado_insumo(insumo: dict[str, Any]) -> tuple[str, int | None]:
    stock = float(insumo.get("stock_actual", 0) or 0)
    dias = _dias_para_caducar(str(insumo.get("fecha_caducidad", "")))
    costo_ant = float(insumo.get("costo_anterior", 0) or 0)
    costo_act = float(insumo.get("costo_actual", 0) or 0)

    if stock <= 0:
        return "Agotado", dias
    if dias is not None and dias < 0:
        return "Caducado", dias
    if dias is not None and 0 <= dias <= 3:
        return "Urgente (Vence Pronto)", dias
    if costo_act > costo_ant and costo_ant > 0:
        return "Costo Elevado", dias
    return "En Stock", dias


def _calcular_estado_bebida(bebida: dict[str, Any]) -> str:
    cant = float(bebida.get("cantidad_actual", 0) or 0)
    minimo = float(bebida.get("stock_minimo", 0) or 0)
    if cant <= 0:
        return "Agotado"
    if cant <= minimo:
        return "Stock Bajo"
    return "En Stock"


def _calcular_margen_producto(prod: dict[str, Any]) -> float:
    pv = float(prod.get("precio_venta", 0) or 0)
    ce = float(prod.get("costo_estimado", 0) or 0)
    if pv <= 0:
        return 0.0
    return round((pv - ce) / pv, 4)


def parsear_receta(ingredientes_clave: str) -> list[tuple[str, float]]:
    """Convierte 'INS-001:0.35,INS-006:0.08,BEB-001:1' en lista de (ID, cantidad)."""
    resultado: list[tuple[str, float]] = []
    if not ingredientes_clave:
        return resultado
    for token in str(ingredientes_clave).split(","):
        pedazo = token.strip()
        if not pedazo:
            continue
        if ":" in pedazo:
            codigo, cant_str = pedazo.split(":", 1)
            try:
                cant = float(cant_str.strip())
            except ValueError:
                cant = 1.0
        else:
            codigo = pedazo
            cant = 1.0
        cod_norm = codigo.strip().upper()
        if cod_norm:
            resultado.append((cod_norm, max(0.0, cant)))
    return resultado


# ---------------------------------------------------------------------------
# Persistencia en PostgreSQL (Neon) + respaldo local JSON
# ---------------------------------------------------------------------------
def _pg_ok() -> bool:
    return bool(DATABASE_URL and psycopg is not None)


def _init_db() -> None:
    if not _pg_ok():
        return
    with psycopg.connect(DATABASE_URL) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS visiak_inventario_estado (
                    negocio_id TEXT PRIMARY KEY,
                    insumos_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    bebidas_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    productos_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
            )
        conn.commit()


def _guardar_estado(estado: dict[str, list[dict[str, Any]]]) -> None:
    if _pg_ok():
        try:
            _init_db()
            with psycopg.connect(DATABASE_URL) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO visiak_inventario_estado (
                            negocio_id, insumos_json, bebidas_json, productos_json, actualizado_en
                        )
                        VALUES (%s, %s::jsonb, %s::jsonb, %s::jsonb, NOW())
                        ON CONFLICT (negocio_id) DO UPDATE SET
                            insumos_json = EXCLUDED.insumos_json,
                            bebidas_json = EXCLUDED.bebidas_json,
                            productos_json = EXCLUDED.productos_json,
                            actualizado_en = NOW()
                        """,
                        (
                            NEGOCIO_ID,
                            json.dumps(estado["insumos"], ensure_ascii=False),
                            json.dumps(estado["bebidas"], ensure_ascii=False),
                            json.dumps(estado["productos"], ensure_ascii=False),
                        ),
                    )
                conn.commit()
        except Exception:
            pass

    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = INVENTARIO_BACKUP_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(estado, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(INVENTARIO_BACKUP_FILE)
    except OSError:
        pass


def _cargar_estado() -> dict[str, list[dict[str, Any]]]:
    raw: dict[str, Any] | None = None
    if _pg_ok():
        try:
            _init_db()
            with psycopg.connect(DATABASE_URL) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT insumos_json, bebidas_json, productos_json
                        FROM visiak_inventario_estado
                        WHERE negocio_id = %s
                        """,
                        (NEGOCIO_ID,),
                    )
                    row = cur.fetchone()
                    if row:
                        raw = {
                            "insumos": row[0] or [],
                            "bebidas": row[1] or [],
                            "productos": row[2] or [],
                        }
        except Exception:
            raw = None

    if raw is None and INVENTARIO_BACKUP_FILE.exists():
        try:
            raw = json.loads(INVENTARIO_BACKUP_FILE.read_text(encoding="utf-8"))
        except Exception:
            raw = None

    if not raw or (
        not raw.get("insumos") and not raw.get("bebidas") and not raw.get("productos")
    ):
        estado_inicial = {
            "insumos": [dict(x) for x in SEMILLA_INSUMOS],
            "bebidas": [dict(x) for x in SEMILLA_BEBIDAS],
            "productos": [dict(x) for x in SEMILLA_PRODUCTOS],
        }
        _guardar_estado(estado_inicial)
        return estado_inicial

    return {
        "insumos": list(raw.get("insumos", [])),
        "bebidas": list(raw.get("bebidas", [])),
        "productos": list(raw.get("productos", [])),
    }


def _enriquecer_insumo(ins: dict[str, Any]) -> dict[str, Any]:
    estado_txt, dias = _calcular_estado_insumo(ins)
    copia = dict(ins)
    copia["estado_insumo"] = estado_txt
    copia["dias_para_caducar"] = dias
    copia["sugerencia_chef"] = dias is not None and 0 <= dias <= 3 and float(copia.get("stock_actual", 0)) > 0
    copia["bloqueado_caducado"] = dias is not None and dias < 0
    return copia


def _enriquecer_bebida(beb: dict[str, Any]) -> dict[str, Any]:
    copia = dict(beb)
    copia["estado_stock"] = _calcular_estado_bebida(beb)
    return copia


def _enriquecer_producto(prod: dict[str, Any]) -> dict[str, Any]:
    copia = dict(prod)
    copia["margen_ganancia"] = _calcular_margen_producto(prod)
    return copia


# ---------------------------------------------------------------------------
# Funciones puente para scoring.py, public_menu.py y cocina.py
# ---------------------------------------------------------------------------
def obtener_tablas_desde_db() -> dict[str, pd.DataFrame]:
    """Devuelve DataFrames idénticos a Google Sheets para scoring.py y public_menu.py."""
    with _lock:
        estado = _cargar_estado()

    filas_insumos = []
    for raw in estado["insumos"]:
        ins = _enriquecer_insumo(raw)
        filas_insumos.append(
            {
                "ID_Insumo": ins["id_insumo"],
                "Nombre_Insumo": ins["nombre_insumo"],
                "Categoria": ins["categoria"],
                "Unidad": ins["unidad"],
                "Stock_Actual": ins["stock_actual"],
                "Fecha_Caducidad": ins["fecha_caducidad"],
                "Costo_Anterior": ins["costo_anterior"],
                "Costo_Actual": ins["costo_actual"],
                "Descuento_Sugerido": ins["descuento_sugerido"],
                "Estado_Insumo": ins["estado_insumo"],
            }
        )

    filas_bebidas = []
    for raw in estado["bebidas"]:
        beb = _enriquecer_bebida(raw)
        filas_bebidas.append(
            {
                "ID_Bebida": beb["id_bebida"],
                "Nombre_Producto": beb["nombre_producto"],
                "Categoria": beb["categoria"],
                "Unidad_Medida": beb["unidad_medida"],
                "Cantidad_Actual": beb["cantidad_actual"],
                "Stock_Minimo": beb["stock_minimo"],
                "Estado_Stock": beb["estado_stock"],
                "Precio_Venta": beb["precio_venta"],
                "Precio_Costo": beb["precio_costo"],
                "Temperatura_Ideal": beb["temperatura_ideal"],
                "Imagen": beb["imagen"],
            }
        )

    filas_productos = []
    for raw in estado["productos"]:
        prd = _enriquecer_producto(raw)
        filas_productos.append(
            {
                "ID_Producto": prd["id_producto"],
                "Nombre_Producto": prd["nombre_producto"],
                "Categoria": prd["categoria"],
                "Precio_Venta": prd["precio_venta"],
                "Costo_Estimado": prd["costo_estimado"],
                "Margen_ganancia": prd["margen_ganancia"],
                "Temperatura_Ideal": prd["temperatura_ideal"],
                "Ingredientes_Clave": prd["ingredientes_clave"],
                "Imagen": prd["imagen"],
                "Descripcion": prd["descripcion"],
            }
        )

    return {
        "Inventario_Insumos_Mermas": pd.DataFrame(filas_insumos),
        "Inventario_Bebidas": pd.DataFrame(filas_bebidas),
        "Menu_Productos": pd.DataFrame(filas_productos),
    }


def _aplicar_movimiento_db(items_ordenados: list[dict[str, Any]], signo: float) -> dict[str, Any]:
    """signo = -1.0 para descontar al ordenar; signo = +1.0 para restablecer."""
    with _lock:
        estado = _cargar_estado()
        insumos_map = {
            str(i["id_insumo"]).strip().upper(): i for i in estado["insumos"]
        }
        bebidas_map = {
            str(b["id_bebida"]).strip().upper(): b for b in estado["bebidas"]
        }
        productos_map = {
            str(p["id_producto"]).strip().upper(): p for p in estado["productos"]
        }

        actualizados = 0
        for item in items_ordenados:
            pid = str(item.get("producto_id", "")).strip().upper()
            cant_pedida = float(item.get("cantidad", 1) or 1)
            if not pid or cant_pedida <= 0:
                continue

            if pid in bebidas_map:
                beb = bebidas_map[pid]
                nuevo = max(0.0, round(float(beb["cantidad_actual"]) + signo * cant_pedida, 4))
                beb["cantidad_actual"] = nuevo
                actualizados += 1
            elif pid in productos_map:
                prod = productos_map[pid]
                receta = parsear_receta(str(prod.get("ingredientes_clave", "")))
                for ref_id, cant_unit in receta:
                    delta = signo * cant_unit * cant_pedida
                    if ref_id in insumos_map:
                        ins = insumos_map[ref_id]
                        ins["stock_actual"] = max(
                            0.0, round(float(ins["stock_actual"]) + delta, 4)
                        )
                        actualizados += 1
                    elif ref_id in bebidas_map:
                        beb = bebidas_map[ref_id]
                        beb["cantidad_actual"] = max(
                            0.0, round(float(beb["cantidad_actual"]) + delta, 4)
                        )
                        actualizados += 1

        if actualizados > 0:
            _guardar_estado(estado)

        return {"ok": True, "movimientos_aplicados": actualizados}


def descontar_stock_orden_db(items_ordenados: list[dict[str, Any]]) -> dict[str, Any]:
    return _aplicar_movimiento_db(items_ordenados, signo=-1.0)


def restablecer_stock_orden_db(items_ordenados: list[dict[str, Any]]) -> dict[str, Any]:
    return _aplicar_movimiento_db(items_ordenados, signo=+1.0)


def obtener_dashboard_db() -> list[dict[str, str]]:
    with _lock:
        estado = _cargar_estado()
    ins_enr = [_enriquecer_insumo(i) for i in estado["insumos"]]
    beb_enr = [_enriquecer_bebida(b) for b in estado["bebidas"]]
    caducados = sum(1 for i in ins_enr if i["estado_insumo"] == "Caducado")
    urgentes = sum(1 for i in ins_enr if i["estado_insumo"] == "Urgente (Vence Pronto)")
    agotados = sum(1 for i in ins_enr if i["estado_insumo"] == "Agotado") + sum(
        1 for b in beb_enr if b["estado_stock"] == "Agotado"
    )
    stock_bajo = sum(1 for b in beb_enr if b["estado_stock"] == "Stock Bajo")
    return [
        {"metrica": "Total Insumos", "valor": str(len(ins_enr)), "nota": "Activos en BD"},
        {"metrica": "Sugerencia Chef (<=3d)", "valor": str(urgentes), "nota": "Próximos a caducar"},
        {"metrica": "Insumos Caducados", "valor": str(caducados), "nota": "Bloqueados en menú"},
        {"metrica": "Agotados / Stock Bajo", "valor": f"{agotados} / {stock_bajo}", "nota": "Insumos y bebidas"},
    ]


# ---------------------------------------------------------------------------
# Router FastAPI (/api/v1/inventario) - Protegido con PIN de Administrador
# ---------------------------------------------------------------------------
router = APIRouter(
    prefix="/api/v1/inventario",
    tags=["Inventario"],
    dependencies=[Depends(requerir_admin)],
)


@router.get("")
def listar_todo_inventario() -> dict[str, Any]:
    with _lock:
        estado = _cargar_estado()
    return {
        "insumos": [_enriquecer_insumo(i) for i in estado["insumos"]],
        "bebidas": [_enriquecer_bebida(b) for b in estado["bebidas"]],
        "productos": [_enriquecer_producto(p) for p in estado["productos"]],
        "actualizado_en": datetime.now(timezone.utc).isoformat(),
    }


# --- INSUMOS ---
@router.post("/insumos", status_code=201)
def crear_insumo(payload: InsumoIn) -> dict[str, Any]:
    with _lock:
        estado = _cargar_estado()
        if any(i["id_insumo"].upper() == payload.id_insumo.strip().upper() for i in estado["insumos"]):
            raise HTTPException(status_code=400, detail="Ya existe un insumo con ese ID.")
        nuevo = payload.model_dump()
        nuevo["id_insumo"] = nuevo["id_insumo"].strip().upper()
        estado["insumos"].append(nuevo)
        _guardar_estado(estado)
        return _enriquecer_insumo(nuevo)


@router.put("/insumos/{id_insumo}")
def actualizar_insumo(id_insumo: str, payload: InsumoIn) -> dict[str, Any]:
    clave = id_insumo.strip().upper()
    with _lock:
        estado = _cargar_estado()
        idx = next((idx for idx, i in enumerate(estado["insumos"]) if i["id_insumo"].upper() == clave), None)
        if idx is None:
            raise HTTPException(status_code=404, detail="Insumo no encontrado.")
        actualizado = payload.model_dump()
        actualizado["id_insumo"] = actualizado["id_insumo"].strip().upper()
        estado["insumos"][idx] = actualizado
        _guardar_estado(estado)
        return _enriquecer_insumo(actualizado)


@router.delete("/insumos/{id_insumo}")
def eliminar_insumo(id_insumo: str) -> dict[str, Any]:
    clave = id_insumo.strip().upper()
    with _lock:
        estado = _cargar_estado()
        antes = len(estado["insumos"])
        estado["insumos"] = [i for i in estado["insumos"] if i["id_insumo"].upper() != clave]
        if len(estado["insumos"]) == antes:
            raise HTTPException(status_code=404, detail="Insumo no encontrado.")
        _guardar_estado(estado)
    return {"eliminado": True, "id_insumo": clave}


# --- BEBIDAS ---
@router.post("/bebidas", status_code=201)
def crear_bebida(payload: BebidaIn) -> dict[str, Any]:
    with _lock:
        estado = _cargar_estado()
        if any(b["id_bebida"].upper() == payload.id_bebida.strip().upper() for b in estado["bebidas"]):
            raise HTTPException(status_code=400, detail="Ya existe una bebida con ese ID.")
        nuevo = payload.model_dump()
        nuevo["id_bebida"] = nuevo["id_bebida"].strip().upper()
        estado["bebidas"].append(nuevo)
        _guardar_estado(estado)
        return _enriquecer_bebida(nuevo)


@router.put("/bebidas/{id_bebida}")
def actualizar_bebida(id_bebida: str, payload: BebidaIn) -> dict[str, Any]:
    clave = id_bebida.strip().upper()
    with _lock:
        estado = _cargar_estado()
        idx = next((idx for idx, b in enumerate(estado["bebidas"]) if b["id_bebida"].upper() == clave), None)
        if idx is None:
            raise HTTPException(status_code=404, detail="Bebida no encontrada.")
        actualizado = payload.model_dump()
        actualizado["id_bebida"] = actualizado["id_bebida"].strip().upper()
        estado["bebidas"][idx] = actualizado
        _guardar_estado(estado)
        return _enriquecer_bebida(actualizado)


@router.delete("/bebidas/{id_bebida}")
def eliminar_bebida(id_bebida: str) -> dict[str, Any]:
    clave = id_bebida.strip().upper()
    with _lock:
        estado = _cargar_estado()
        antes = len(estado["bebidas"])
        estado["bebidas"] = [b for b in estado["bebidas"] if b["id_bebida"].upper() != clave]
        if len(estado["bebidas"]) == antes:
            raise HTTPException(status_code=404, detail="Bebida no encontrada.")
        _guardar_estado(estado)
    return {"eliminado": True, "id_bebida": clave}


# --- MENU PRODUCTOS ---
@router.post("/productos", status_code=201)
def crear_producto_menu(payload: ProductoMenuIn) -> dict[str, Any]:
    with _lock:
        estado = _cargar_estado()
        if any(p["id_producto"].upper() == payload.id_producto.strip().upper() for p in estado["productos"]):
            raise HTTPException(status_code=400, detail="Ya existe un producto con ese ID.")
        nuevo = payload.model_dump()
        nuevo["id_producto"] = nuevo["id_producto"].strip().upper()
        estado["productos"].append(nuevo)
        _guardar_estado(estado)
        return _enriquecer_producto(nuevo)


@router.put("/productos/{id_producto}")
def actualizar_producto_menu(id_producto: str, payload: ProductoMenuIn) -> dict[str, Any]:
    clave = id_producto.strip().upper()
    with _lock:
        estado = _cargar_estado()
        idx = next((idx for idx, p in enumerate(estado["productos"]) if p["id_producto"].upper() == clave), None)
        if idx is None:
            raise HTTPException(status_code=404, detail="Producto no encontrado.")
        actualizado = payload.model_dump()
        actualizado["id_producto"] = actualizado["id_producto"].strip().upper()
        estado["productos"][idx] = actualizado
        _guardar_estado(estado)
        return _enriquecer_producto(actualizado)


@router.delete("/productos/{id_producto}")
def eliminar_producto_menu(id_producto: str) -> dict[str, Any]:
    clave = id_producto.strip().upper()
    with _lock:
        estado = _cargar_estado()
        antes = len(estado["productos"])
        estado["productos"] = [p for p in estado["productos"] if p["id_producto"].upper() != clave]
        if len(estado["productos"]) == antes:
            raise HTTPException(status_code=404, detail="Producto no encontrado.")
        _guardar_estado(estado)
    return {"eliminado": True, "id_producto": clave}
