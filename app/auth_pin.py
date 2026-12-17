"""Autenticación por PIN de 6 dígitos (roles: 'usuario' y 'admin') por negocio."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

try:
    import psycopg
except ImportError:
    psycopg = None  # type: ignore[assignment]

RolPin = Literal["usuario", "admin"]

DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
NEGOCIO_ID = os.environ.get("VISIAK_NEGOCIO_ID", "default").strip() or "default"

# PINs iniciales por defecto si aún no existen en la BD (cámbialos en producción o desde BD)
PIN_USUARIO_INICIAL = os.environ.get("VISIAK_PIN_USUARIO", "111111").strip()
PIN_ADMIN_INICIAL = os.environ.get("VISIAK_PIN_ADMIN", "999999").strip()

# Clave para firmar tokens de sesión (usa una fija en producción vía VISIAK_PIN_SECRET)
PIN_TOKEN_SECRET = (
    os.environ.get("VISIAK_PIN_SECRET", "").strip()
    or os.environ.get("DASHBOARD_API_KEY", "").strip()
    or secrets.token_hex(32)
)
PIN_TOKEN_TTL_SECONDS = int(os.environ.get("VISIAK_PIN_TTL_SECONDS", "43200"))  # 12h

_lock = threading.Lock()
_intentos_fallidos: dict[str, tuple[int, float]] = {}


class VerificarPinIn(BaseModel):
    pin: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")


class VerificarPinOut(BaseModel):
    ok: bool = True
    role: RolPin
    negocio_id: str
    token: str
    expira_en: int


def _pg_ok() -> bool:
    return bool(DATABASE_URL and psycopg is not None)


def _hashear_pin(pin: str, salt_hex: str | None = None) -> str:
    salt = salt_hex or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"{salt}${dk.hex()}"


def _verificar_hash_pin(pin: str, almacenado: str) -> bool:
    if not almacenado or "$" not in almacenado:
        return False
    salt, esperado_hex = almacenado.split("$", 1)
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return hmac.compare_digest(dk.hex(), esperado_hex)


def _inicializar_tabla_y_pines() -> None:
    if not _pg_ok():
        return
    with psycopg.connect(DATABASE_URL) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS visiak_negocio_pines (
                    negocio_id TEXT PRIMARY KEY,
                    pin_usuario_hash TEXT NOT NULL,
                    pin_admin_hash TEXT NOT NULL,
                    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
            )
            cur.execute(
                """
                SELECT pin_usuario_hash, pin_admin_hash
                FROM visiak_negocio_pines
                WHERE negocio_id = %s
                """,
                (NEGOCIO_ID,),
            )
            fila = cur.fetchone()
            if not fila:
                cur.execute(
                    """
                    INSERT INTO visiak_negocio_pines (
                        negocio_id, pin_usuario_hash, pin_admin_hash, actualizado_en
                    )
                    VALUES (%s, %s, %s, NOW())
                    ON CONFLICT (negocio_id) DO NOTHING
                    """,
                    (
                        NEGOCIO_ID,
                        _hashear_pin(PIN_USUARIO_INICIAL),
                        _hashear_pin(PIN_ADMIN_INICIAL),
                    ),
                )
        conn.commit()


def _obtener_hashes_negocio() -> tuple[str, str]:
    """Devuelve (hash_usuario, hash_admin) desde PostgreSQL o fallback en memoria."""
    if _pg_ok():
        try:
            _inicializar_tabla_y_pines()
            with psycopg.connect(DATABASE_URL) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT pin_usuario_hash, pin_admin_hash
                        FROM visiak_negocio_pines
                        WHERE negocio_id = %s
                        """,
                        (NEGOCIO_ID,),
                    )
                    fila = cur.fetchone()
                    if fila and fila[0] and fila[1]:
                        return str(fila[0]), str(fila[1])
        except Exception:
            pass

    # Fallback si no hay DB disponible en local
    return _hashear_pin(PIN_USUARIO_INICIAL), _hashear_pin(PIN_ADMIN_INICIAL)


def _emitir_token(role: RolPin) -> tuple[str, int]:
    expira_en = int(time.time()) + PIN_TOKEN_TTL_SECONDS
    payload = {
        "negocio_id": NEGOCIO_ID,
        "role": role,
        "exp": expira_en,
    }
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    b64_payload = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    firma = hmac.new(
        PIN_TOKEN_SECRET.encode("utf-8"),
        b64_payload.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    return f"{b64_payload}.{firma}", expira_en


def decodificar_token_pin(token: str | None) -> dict[str, object] | None:
    if not token or "." not in token:
        return None
    b64_payload, firma = token.strip().split(".", 1)
    firma_esperada = hmac.new(
        PIN_TOKEN_SECRET.encode("utf-8"),
        b64_payload.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(firma, firma_esperada):
        return None

    padded = b64_payload + "=" * (-len(b64_payload) % 4)
    try:
        datos = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
    except Exception:
        return None

    if not isinstance(datos, dict):
        return None
    if int(datos.get("exp", 0)) < int(time.time()):
        return None
    if str(datos.get("negocio_id", "")) != NEGOCIO_ID:
        return None
    if datos.get("role") not in ("usuario", "admin"):
        return None
    return datos


def obtener_sesion_pin(
    x_pin_token: str | None = Header(default=None, alias="X-Pin-Token"),
    authorization: str | None = Header(default=None),
) -> dict[str, object]:
    token = x_pin_token
    if not token and authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()

    datos = decodificar_token_pin(token)
    if not datos:
        raise HTTPException(
            status_code=401,
            detail="PIN requerido o sesión expirada. Ingresa tu PIN de 6 dígitos.",
        )
    return datos


def requerir_admin(sesion: dict[str, object] = Depends(obtener_sesion_pin)) -> dict[str, object]:
    if sesion.get("role") != "admin":
        raise HTTPException(
            status_code=403,
            detail="Acceso restringido: se requiere PIN de administrador.",
        )
    return sesion


router = APIRouter(prefix="/api/v1/auth", tags=["Autenticación PIN"])


@router.post("/pin", response_model=VerificarPinOut)
def verificar_pin(payload: VerificarPinIn) -> VerificarPinOut:
    ahora = time.time()
    with _lock:
        intentos, bloqueado_hasta = _intentos_fallidos.get(NEGOCIO_ID, (0, 0.0))
        if bloqueado_hasta > ahora:
            segundos = int(bloqueado_hasta - ahora) + 1
            raise HTTPException(
                status_code=429,
                detail=f"Demasiados intentos incorrectos. Intenta en {segundos}s.",
            )

    hash_usuario, hash_admin = _obtener_hashes_negocio()
    pin_ingresado = payload.pin.strip()

    rol_detectado: RolPin | None = None
    if _verificar_hash_pin(pin_ingresado, hash_admin):
        rol_detectado = "admin"
    elif _verificar_hash_pin(pin_ingresado, hash_usuario):
        rol_detectado = "usuario"

    if rol_detectado is None:
        with _lock:
            intentos_prev, _ = _intentos_fallidos.get(NEGOCIO_ID, (0, 0.0))
            nuevos_intentos = intentos_prev + 1
            bloqueo = ahora + 30.0 if nuevos_intentos >= 5 else 0.0
            _intentos_fallidos[NEGOCIO_ID] = (nuevos_intentos, bloqueo)
        raise HTTPException(status_code=401, detail="PIN incorrecto.")

    with _lock:
        _intentos_fallidos.pop(NEGOCIO_ID, None)

    token, expira_en = _emitir_token(rol_detectado)
    return VerificarPinOut(
        ok=True,
        role=rol_detectado,
        negocio_id=NEGOCIO_ID,
        token=token,
        expira_en=expira_en,
    )
