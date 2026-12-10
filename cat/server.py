from contextlib import asynccontextmanager
from dotenv import load_dotenv
load_dotenv()  # load .env from project root (or any parent directory)

import os
# Allow rasterio/GDAL to read public GCS buckets without credentials
os.environ.setdefault("GS_NO_SIGN_REQUEST", "YES")
os.environ.setdefault("GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES")
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif,.tiff")

import hashlib
import re
import rasterio
from rasterio.crs import CRS as RioCRS
import xml.etree.ElementTree as ET

from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Body, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from titiler.core.factory import TilerFactory
from rio_tiler.errors import TileOutsideBounds
from starlette.middleware.cors import CORSMiddleware
from pathlib import Path
from typing import List, Optional, Dict
from datetime import datetime
import os
import tempfile
import shutil
import subprocess
import logging
import warnings

# Import coral species API
from cat.api.coral_species import router as coral_router
from cat.api.field_options import router as field_options_router
from cat.api.field_options import router_defaults as field_defaults_router

# GIS exports (Shapefile/KML/GeoPackage) — moved out of the removed
# file-mode API, now behind login
from cat.api.exports import router as exports_router

# Import sites reference API
from cat.api.sites import router as sites_router

# Import raster derivative tools (hillshade, slope, zonal statistics)
from cat.api.raster_tools import router as raster_tools_router

# Import shapefile -> annotation import (used by the Project Manager create flow)
from cat.api.annotation_import import router as annotation_import_router

# Import COG thumbnail rendering (project cards, site browser)
from cat.api.thumbnails import router as thumbnails_router

# Import the raster-hot-path timing probe (admin Debug page)
from cat.api import debug_stats

# Shared GDAL settings for every COG read (tiles and thumbnails alike)
from cat.gdal_env import GCS_GDAL_ENV

# The HTTP timeouts also apply to reads outside titiler's Env (CRS check,
# raster tools), so no GCS read anywhere can hold a worker thread forever.
for _k in ("GDAL_HTTP_CONNECTTIMEOUT", "GDAL_HTTP_TIMEOUT", "GDAL_HTTP_MAX_RETRY", "GDAL_HTTP_RETRY_DELAY"):
    os.environ.setdefault(_k, GCS_GDAL_ENV[_k])

# Import Oracle DB project API (optional backend)
try:
    from cat.api.db_projects import router as db_projects_router
    DB_API_AVAILABLE = True
except Exception as e:
    print(f"⚠️ Failed to import DB projects API: {e}")
    DB_API_AVAILABLE = False

# Import user login/session API (Oracle mode only)
try:
    from cat.api.auth import router as auth_router
    AUTH_API_AVAILABLE = True
except Exception as e:
    print(f"⚠️ Failed to import auth API: {e}")
    AUTH_API_AVAILABLE = False

# Import segmentation (SAM3) API (optional GPU-backed feature)
try:
    from cat.api.segmentation import router as segmentation_router
    from cat.segmentation.config import is_segmentation_enabled
    SEGMENTATION_API_AVAILABLE = True
except Exception as e:
    print(f"⚠️ Failed to import segmentation API: {e}")
    SEGMENTATION_API_AVAILABLE = False

try:
    from cat.db.config import get_database_settings, is_oracle_backend_enabled
except Exception:
    get_database_settings = None
    is_oracle_backend_enabled = None

# CAT runs on the Oracle database only (file mode was removed). Refuse to
# start on any other setting: an unset or mistyped CAT_STORAGE_BACKEND used
# to fall back to file mode, which also silently switched login off.
if get_database_settings is not None:
    _backend = get_database_settings().storage_backend
    if _backend != "oracle":
        raise RuntimeError(
            f"CAT_STORAGE_BACKEND={_backend!r} is not supported - CAT requires the Oracle database "
            "(set CAT_STORAGE_BACKEND=oracle or leave it unset)."
        )

try:
    from cat.db.schema import bootstrap_schema
except Exception:
    bootstrap_schema = None

# =============================================================================
# Warning Suppression Configuration
# =============================================================================
# Set to False to see TileMatrix warnings when zooming beyond standard levels
SUPPRESS_TILEMATRIX_WARNINGS = True

if SUPPRESS_TILEMATRIX_WARNINGS:
    warnings.filterwarnings(
        'ignore',
        message='TileMatrix not found for level.*',
        category=UserWarning,
        module='morecantile.models'
    )

# =============================================================================
# HARDCODED CONFIGURATION - No config files needed!
# =============================================================================

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# CAT DB app version — bump this with each release
CAT_APP_VERSION = "4.5.0"

# Package directory - where this file lives (contains web/, docs/, etc.)
BASE_DIR = Path(__file__).parent

# User data directory - where COG files and projects are stored
USER_DATA_DIR = Path.home() / ".cat"
USER_DATA_DIR.mkdir(exist_ok=True)

# Data directory for COG files
DATA_DIR = USER_DATA_DIR / "data"
DATA_DIR.mkdir(exist_ok=True)

# VRT cache directory for LOCAL_CS COG CRS overrides
VRT_CACHE_DIR = USER_DATA_DIR / "vrt_cache"
VRT_CACHE_DIR.mkdir(exist_ok=True)


# =============================================================================
# LOCAL_CS  →  VRT override helpers
# =============================================================================

def _gdal_path(uri: str) -> str:
    """Convert gs:// URI to /vsigs/ path for GDAL."""
    if uri.startswith("gs://"):
        return "/vsigs/" + uri[5:]
    return uri


def _vrt_cache_key(cog_url: str) -> str:
    """Deterministic cache key for a COG URL."""
    return hashlib.sha256(cog_url.encode()).hexdigest()[:16]


def _is_local_cs(crs_wkt: str) -> bool:
    return bool(crs_wkt and re.search(r"LOCAL_CS", crs_wkt, re.IGNORECASE))


def _build_vrt_xml(src_path: str, width: int, height: int,
                    geotransform: tuple, band_count: int,
                    dtype: str, nodata=None) -> str:
    """
    Build a VRT XML string that wraps *src_path* but assigns EPSG:4326
    instead of the original LOCAL_CS.
    """
    root = ET.Element("VRTDataset", rasterXSize=str(width), rasterYSize=str(height))
    ET.SubElement(root, "SRS").text = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]'
    ET.SubElement(root, "GeoTransform").text = ", ".join(str(v) for v in geotransform)

    dtype_map = {
        "uint8": "Byte", "int8": "Int16", "uint16": "UInt16",
        "int16": "Int16", "uint32": "UInt32", "int32": "Int32",
        "float32": "Float32", "float64": "Float64",
    }
    gdal_dtype = dtype_map.get(dtype, "Byte")

    for band_idx in range(1, band_count + 1):
        band_el = ET.SubElement(root, "VRTRasterBand",
                                dataType=gdal_dtype, band=str(band_idx))
        if nodata is not None:
            ET.SubElement(band_el, "NoDataValue").text = str(nodata)
        source = ET.SubElement(band_el, "SimpleSource")
        ET.SubElement(source, "SourceFilename", relativeToVRT="0").text = src_path
        ET.SubElement(source, "SourceBand").text = str(band_idx)
        src_rect = ET.SubElement(source, "SrcRect",
                                 xOff="0", yOff="0",
                                 xSize=str(width), ySize=str(height))
        dst_rect = ET.SubElement(source, "DstRect",
                                 xOff="0", yOff="0",
                                 xSize=str(width), ySize=str(height))

    return ET.tostring(root, encoding="unicode", xml_declaration=True)


def ensure_local_cs_vrt(cog_url: str) -> Optional[str]:
    """
    If *cog_url* has a LOCAL_CS CRS, create (or return cached) a VRT file
    that wraps it with EPSG:4326.  Returns the local VRT path, or None if
    the COG already has a proper CRS.
    """
    key = _vrt_cache_key(cog_url)
    vrt_path = VRT_CACHE_DIR / f"{key}.vrt"

    # Return cached VRT if it exists
    if vrt_path.exists():
        return str(vrt_path)

    gdal_p = _gdal_path(cog_url)
    env = rasterio.Env(
        GS_NO_SIGN_REQUEST="YES",
        GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
        CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif,.tiff,.geotiff",
    )

    try:
        with env:
            with rasterio.open(gdal_p) as src:
                crs_wkt = src.crs.to_wkt() if src.crs else ""
                if not _is_local_cs(crs_wkt):
                    return None  # proper CRS, no VRT needed

                logger.info("LOCAL_CS detected for %s — generating VRT override", cog_url)

                gt = src.transform
                geotransform = (gt.c, gt.a, gt.b, gt.f, gt.d, gt.e)
                nodata = src.nodata

                xml = _build_vrt_xml(
                    src_path=gdal_p,
                    width=src.width,
                    height=src.height,
                    geotransform=geotransform,
                    band_count=src.count,
                    dtype=src.dtypes[0],
                    nodata=nodata,
                )

        vrt_path.write_text(xml, encoding="utf-8")
        logger.info("VRT written: %s", vrt_path)
        return str(vrt_path)

    except Exception as exc:
        logger.warning("Failed to create VRT for %s: %s", cog_url, exc)
        return None

# Hardcoded configuration
CONFIG = {
    'server': {
        'host': '0.0.0.0',
        'port': 8000,
        'reload': False
    },
    'data': {
        'directory': str(DATA_DIR),
        'pattern': '*cog*.tif',
        'include_extensions': ['.tif', '.tiff']
    },
    'cors': {
        'enabled': True,
        'origins': ['*'],
        'allow_credentials': True,
        'allow_methods': ['*'],
        'allow_headers': ['*']
    },
    'viewer': {
        'title': 'CAT: Coral Annotation Tool',
        'default_opacity': 1.0,
        'max_zoom': 2000,
        'show_scale': True,
        'background_color': '#2c2c2c'
    },
    'titiler': {
        'tile_size': 256,
        'max_threads': 10
    }
}

logger.info(f"Package directory: {BASE_DIR}")
logger.info(f"User data directory: {USER_DATA_DIR}")
logger.info(f"Data directory: {DATA_DIR}")

@asynccontextmanager
async def lifespan(app: FastAPI):
    # ---- startup ----
    if DB_API_AVAILABLE and get_database_settings is not None and bootstrap_schema is not None:
        try:
            db_settings = get_database_settings()
            if db_settings.storage_backend == "oracle" and db_settings.auto_bootstrap:
                logger.info("Oracle auto-bootstrap enabled: ensuring CAT tables exist...")
                result = bootstrap_schema()
                tables = result.get("tables", []) if isinstance(result, dict) else []
                logger.info("Oracle schema bootstrap complete. tables=%s", ",".join(tables))
                try:
                    from cat.db.sites import count_db_sites, seed_sites_from_csv
                    seed_result = seed_sites_from_csv()
                    logger.info(
                        "2026 site reference data synchronized: %d sites, %d visits, %d stale sites removed.",
                        seed_result["sites_seeded"],
                        seed_result["visits_seeded"],
                        seed_result["sites_removed"],
                    )
                except Exception as seed_exc:
                    logger.warning("Site auto-seed failed (non-fatal): %s", seed_exc)
        except Exception as exc:
            # Don't serve on a half-migrated schema (e.g. no client_uuid
            # column): every save would fail. Exit instead — the container
            # restarts (restart: unless-stopped) and retries, and the updater's
            # health wait reports the failure.
            logger.exception("Oracle schema auto-bootstrap failed: %s", exc)
            raise
    yield
    # ---- shutdown (nothing needed) ----


# Timestamps from Oracle are stored without a time zone, in UTC (the
# database session is pinned to UTC in cat/db/oracle.py). Sent as
# "2026-09-29T08:10:03" the browser read them as LOCAL time, so e.g. the
# Activity page's "last active" showed 8:10 AM for 10:10 PM in Hawaii.
# Mark every zone-less datetime in API responses as UTC ("...Z"); the pages
# already format with toLocaleString(), which then shows local time.
import fastapi.encoders as _fastapi_encoders


def _utc_isoformat(value: datetime) -> str:
    return value.isoformat() + "Z" if value.tzinfo is None else value.isoformat()


_fastapi_encoders.ENCODERS_BY_TYPE[datetime] = _utc_isoformat

app = FastAPI(title=CONFIG['viewer']['title'], lifespan=lifespan)

# Include coral species routes
app.include_router(coral_router)

# Include annotation-form field-options config (team-lead Phase 3)
app.include_router(field_options_router)
print("✅ Field-options config API enabled at /api/config/field-options/*")

# Include annotation-form field-defaults config (team-lead Phase 4 candidate)
app.include_router(field_defaults_router)
print("✅ Field-defaults config API enabled at /api/config/field-defaults/*")

# Include sites reference routes
app.include_router(sites_router)
print("✅ Sites reference API enabled at /api/sites/*")

# Include raster derivative tools (hillshade, slope, zonal statistics)
app.include_router(raster_tools_router)
print("✅ Raster tools API enabled at /api/raster/*")

# Include shapefile -> annotation import used by the Project Manager create flow
app.include_router(annotation_import_router)
print("✅ Annotation import API enabled at /api/annotations/*")

# Include COG thumbnail rendering (project cards, site browser)
app.include_router(thumbnails_router)
print("✅ Thumbnail API enabled at /api/thumbnails/*")

# Include the raster-hot-path timing probe (admin Debug page)
app.include_router(debug_stats.router)
print("✅ Debug stats API enabled at /api/debug/tile-stats")

# Include GIS export routes (formerly under the removed /api/file-projects)
app.include_router(exports_router)
print("✅ Export API enabled at /api/exports/*")

# Include DB project routes
if DB_API_AVAILABLE:
    app.include_router(db_projects_router)
    print("✅ DB project API enabled at /api/db/*")

# Include user login/session routes (Oracle mode only)
if AUTH_API_AVAILABLE:
    app.include_router(auth_router)
    print("✅ Auth API enabled at /api/auth/*")
else:
    print("ℹ️ DB project API not available")

# Include segmentation (SAM3) routes
if SEGMENTATION_API_AVAILABLE:
    app.include_router(segmentation_router)
    print("Segmentation API enabled at /api/segmentation/*")



# Add CORS middleware if enabled
if CONFIG['cors']['enabled']:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=CONFIG['cors']['origins'],
        allow_credentials=CONFIG['cors']['allow_credentials'],
        allow_methods=CONFIG['cors']['allow_methods'],
        allow_headers=CONFIG['cors']['allow_headers'],
    )

# Middleware to prepend data directory to TiTiler URL parameters
@app.middleware("http")
async def prepend_data_path_middleware(request: Request, call_next):
    """
    Middleware to automatically prepend 'data/' to file paths in TiTiler requests.
    This allows frontends to pass just filenames while TiTiler gets full paths.
    Also handles absolute Windows paths (C:\\\\...) from file-based projects.
    """
    if request.url.path.startswith(('/tiles/', '/info', '/bounds', '/statistics', '/preview')):
        # Get the 'url' query parameter
        url_param = request.query_params.get('url')
        if url_param:
            from urllib.parse import unquote
            decoded_url = unquote(url_param)
            # Check if it's an absolute path
            is_absolute = (
                decoded_url.startswith('/') or  # Unix absolute path
                (len(decoded_url) > 2 and decoded_url[1] == ':')  # Windows absolute path
            )
            # Check if it's a URL or already has data/ prefix
            is_url = decoded_url.startswith(('http://', 'https://'))
            has_data_prefix = decoded_url.startswith('data/')
            # Only prepend data directory if it's not absolute and not a URL
            if not is_absolute and not is_url and not has_data_prefix:
                data_dir = CONFIG['data']['directory']
                new_url = f"{data_dir}/{url_param}"
                query_params = dict(request.query_params)
                query_params['url'] = new_url
                from urllib.parse import urlencode
                new_query_string = urlencode(query_params).encode()
                scope = request.scope.copy()
                scope['query_string'] = new_query_string
                from starlette.requests import Request as StarletteRequest
                request = StarletteRequest(scope, request.receive)
    response = await call_next(request)
    return response

# Page code must never be served from a stale browser cache. The annotation
# page is ~30 classic scripts that call into each other; with no
# Cache-Control, browsers could heuristically reuse an old copy of one file
# alongside new copies of others after an update — and a mismatch between the
# save scripts breaks saving outright. "no-cache" means "revalidate every
# time": unchanged files still come back as a cheap 304 via their ETag.
@app.middleware("http")
async def no_stale_page_code_middleware(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith(("/js/", "/css/")) or path == "/" or path.endswith(".html"):
        response.headers["Cache-Control"] = "no-cache"
    elif path.startswith("/tiles/") and response.status_code == 200 and "cache-control" not in response.headers:
        # Imagery tiles: panning back over the same area re-requested (and
        # re-rendered) every tile. Let the browser keep them briefly; private
        # so no shared proxy caches them across users.
        response.headers["Cache-Control"] = "private, max-age=600"
    return response

# Timing probe for the raster hot path (tiles, statistics, check-cog-crs,
# preview, info, bounds) — feeds the admin-only Debug page
# (cat/web/debug_stats.html) via cat.api.debug_stats. Registered after
# prepend_data_path_middleware so it measures the full request including
# that rewrite, not just the route handler.
import time as _time

_access_logger = logging.getLogger("cat.access")

@app.middleware("http")
async def record_tile_timing_middleware(request: Request, call_next):
    path = request.url.path
    group = debug_stats.group_for_path(path, request.method)
    debug_stats.request_started()
    start = _time.perf_counter()
    status = 500
    try:
        response = await call_next(request)
        status = response.status_code
        return response
    finally:
        debug_stats.request_finished()
        duration_ms = (_time.perf_counter() - start) * 1000
        if group is not None:
            debug_stats.record(path, request.url.query, duration_ms, status, request.method)
        # App requests (saves, auth, config, health) get a timed access line
        # plus the proxy headers, so a save the browser reports as failed can
        # be matched -- or shown missing -- in `docker logs cat-app`.
        if group in debug_stats.APP_GROUPS:
            _access_logger.info(
                "%s %s -> %s %.0fms xff=%s via=%s",
                request.method, path, status, duration_ms,
                request.headers.get("x-forwarded-for", "-"),
                request.headers.get("via", "-"),
            )

# Create a TilerFactory for Cloud-Optimized GeoTIFFs
# Pass GDAL settings via environment_dependency so they are active inside
# every rasterio.Env() context that titiler creates per-request.
# Shared with the thumbnail renderer (cat/api/thumbnails.py) via cat.gdal_env,
# so both COG readers use one set of GDAL settings.
_GCS_GDAL_ENV = GCS_GDAL_ENV

cog = TilerFactory(environment_dependency=lambda: _GCS_GDAL_ENV)

# Register all the COG endpoints automatically
app.include_router(cog.router, tags=["Cloud Optimized GeoTIFF"])

# Suppress OverflowError from rasterio/GDAL at extreme zoom — return empty 404 tile
# instead of crashing the ASGI worker with a full traceback
@app.exception_handler(OverflowError)
async def overflow_tile_handler(request: Request, exc: OverflowError):
    return JSONResponse(status_code=404, content={"detail": "Tile out of bounds"})

# A raw LOCAL_CS COG (no VRT override applied) can't be reprojected to
# WebMercator — PROJ raises CRSError ("Cannot find coordinate operations
# from LOCAL_CS[...] to EPSG:4326"). Any caller that skips the
# /api/check-cog-crs -> ensure_local_cs_vrt step (see above) hits this
# instead of a raw 500.
@app.exception_handler(rasterio.errors.CRSError)
async def crs_error_handler(request: Request, exc: rasterio.errors.CRSError):
    return JSONResponse(
        status_code=422,
        content={"detail": f"Cannot render tile: unsupported/local coordinate system ({exc})"},
    )

# TiTiler/rio-tiler raises TileOutsideBounds for tile requests beyond the raster's
# extent (e.g. world-zoom levels) — return a clean 404 instead of a 500 traceback
@app.exception_handler(TileOutsideBounds)
async def tile_oob_handler(request: Request, exc: TileOutsideBounds):
    return JSONResponse(status_code=404, content={"detail": "Tile out of bounds"})

# Mount static files (for any CSS, JS, images, etc.)
# This allows serving files from the data directory
data_directory = CONFIG['data']['directory']
# Create data directory if it doesn't exist
Path(data_directory).mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=data_directory), name="static")

# Mount web directory for JS, CSS, and other web assets
web_directory = str(BASE_DIR / "web")
app.mount("/js", StaticFiles(directory=str(Path(web_directory) / "js")), name="js")
app.mount("/css", StaticFiles(directory=str(Path(web_directory) / "css")), name="css")
app.mount("/vendor", StaticFiles(directory=str(Path(web_directory) / "vendor")), name="vendor")

# Health check endpoint for Docker/Kubernetes
@app.get("/health")
def health_check():
    """Simple health check endpoint for container orchestration."""
    return {"status": "healthy", "service": "cat"}


@app.get("/api/version")
def get_version():
    """Return app version and DB schema version."""
    schema_version = "unavailable"
    migrations = []
    if DB_API_AVAILABLE:
        try:
            from cat.db.oracle import get_connection
            with get_connection() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT migration_id, description, applied_at "
                        "FROM cat_schema_migrations ORDER BY migration_id"
                    )
                    rows = cur.fetchall()
                    migrations = [
                        {"id": r[0], "description": r[1],
                         "applied_at": r[2].isoformat() if r[2] else None}
                        for r in rows
                    ]
                    schema_version = migrations[-1]["id"] if migrations else "none"
        except Exception as exc:
            schema_version = f"error: {exc}"
    return {
        "app_version": CAT_APP_VERSION,
        "schema_version": schema_version,
        "migrations": migrations,
        "db_available": DB_API_AVAILABLE,
        "auth_available": AUTH_API_AVAILABLE,
    }


# API endpoint to list available COG files in the data directory
@app.get("/api/cog-files")
def list_cog_files():
    data_dir = Path(CONFIG['data']['directory'])
    if not data_dir.exists():
        return {"files": []}

    # Find all files matching the configured extensions
    cog_files = []
    extensions = CONFIG['data']['include_extensions']
    pattern_keyword = "cog"  # Look for 'cog' in filename

    for ext in extensions:
        for file in data_dir.glob(f"*{ext}"):
            if pattern_keyword in file.name.lower():
                # Return just filename - frontend/database will handle path prefixing
                cog_files.append(str(file.name))

    return {"files": sorted(cog_files)}

# API endpoint to get configuration
@app.get("/api/config")
def get_config():
    """Return viewer configuration for client"""
    storage_backend = "oracle"
    if get_database_settings is not None:
        try:
            storage_backend = get_database_settings().storage_backend
        except Exception:
            storage_backend = "oracle"

    auth_enabled = False
    if AUTH_API_AVAILABLE and is_oracle_backend_enabled is not None:
        try:
            auth_enabled = is_oracle_backend_enabled()
        except Exception:
            auth_enabled = False

    return {
        "viewer": CONFIG['viewer'],
        "data_directory": CONFIG['data']['directory'],
        "storage_backend": storage_backend,
        "db_api_available": DB_API_AVAILABLE,
        "auth_enabled": auth_enabled,
        "segmentation_available": SEGMENTATION_API_AVAILABLE and is_segmentation_enabled(),
    }


# ---------- LOCAL_CS CRS check & VRT override endpoint ----------
# A COG's CRS never changes, but this endpoint gets called on every tif-layer
# load/reload (gamma/contrast/rescale changes, drawer previews, etc.) — cache
# the result per URL so repeat calls skip the remote rasterio.open() entirely.
_cog_crs_cache: Dict[str, dict] = {}


@app.get("/api/check-cog-crs")
def check_cog_crs(url: str = Query(..., description="COG URL (gs:// or /vsigs/)")):
    """
    Inspect a COG's CRS.  If it is LOCAL_CS, create a cached VRT that
    assigns EPSG:4326 so TiTiler can serve tiles.

    Returns { crs, is_local_cs, vrt_path, bounds_native }.
    The frontend should use *vrt_path* for all TiTiler tile/info requests
    when is_local_cs is true.
    """
    cached = _cog_crs_cache.get(url)
    if cached is not None:
        return cached

    gdal_p = _gdal_path(url)
    env = rasterio.Env(
        GS_NO_SIGN_REQUEST="YES",
        GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
        CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif,.tiff,.geotiff",
    )
    try:
        with env:
            with rasterio.open(gdal_p) as src:
                crs_wkt = src.crs.to_wkt() if src.crs else ""
                is_local = _is_local_cs(crs_wkt)
                bounds = list(src.bounds)  # [left, bottom, right, top]

        vrt_path = None
        if is_local:
            vrt_path = ensure_local_cs_vrt(url)

        result = {
            "url": url,
            "crs": crs_wkt[:120] + ("…" if len(crs_wkt) > 120 else ""),
            "is_local_cs": is_local,
            "vrt_path": vrt_path,
            "bounds_native": bounds,
        }
        _cog_crs_cache[url] = result
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"CRS check failed: {exc}")


# Serve the landing page at root
@app.get("/", response_class=HTMLResponse)
def read_index():
    index_file = BASE_DIR / "web" / "index.html"
    if index_file.exists():
        return index_file.read_text(encoding="utf-8")
    return "<h1>Welcome to CAT: Coral Annotation Tool</h1>"

# Serve the logos from docs folder
@app.get("/logo.png")
def read_logo():
    logo_file = BASE_DIR / "docs" / "logo.png"
    if logo_file.exists():
        return FileResponse(logo_file, media_type="image/png")
    raise HTTPException(status_code=404, detail="Logo not found")

@app.get("/logo2.png")
def read_logo2():
    logo_file = BASE_DIR / "docs" / "logo2.png"
    if logo_file.exists():
        return FileResponse(logo_file, media_type="image/png")
    raise HTTPException(status_code=404, detail="Logo2 not found")

@app.get("/logo_banner.png")
def read_logo_banner():
    logo_file = BASE_DIR / "docs" / "logo_banner.png"
    if logo_file.exists():
        return FileResponse(logo_file, media_type="image/png")
    raise HTTPException(status_code=404, detail="Logo banner not found")

@app.get("/logo_wide.png")
def read_logo_wide():
    logo_file = BASE_DIR / "docs" / "logo_wide.png"
    if logo_file.exists():
        return FileResponse(logo_file, media_type="image/png")
    raise HTTPException(status_code=404, detail="Logo wide not found")

# Serve the converter page
@app.get("/converter", response_class=HTMLResponse)
def read_converter():
    converter_file = BASE_DIR / "web" / "converter.html"
    if converter_file.exists():
        return converter_file.read_text(encoding="utf-8")
    return "<h1>Converter not found</h1>"

# Serve the sites page
@app.get("/sites", response_class=HTMLResponse)
def read_sites():
    sites_file = BASE_DIR / "web" / "sites.html"
    if sites_file.exists():
        return sites_file.read_text(encoding="utf-8")
    return "<h1>Sites page not found</h1>"

# Serve the per-project report page
@app.get("/report", response_class=HTMLResponse)
def read_report():
    report_file = BASE_DIR / "web" / "report.html"
    if report_file.exists():
        return report_file.read_text(encoding="utf-8")
    return "<h1>Report page not found</h1>"

# Serve the multi-project export page
@app.get("/export", response_class=HTMLResponse)
def read_export():
    export_file = BASE_DIR / "web" / "export.html"
    if export_file.exists():
        return export_file.read_text(encoding="utf-8")
    return "<h1>Export page not found</h1>"

# Time & activity report (time per annotator/project, leaderboard)
@app.get("/activity", response_class=HTMLResponse)
def read_activity():
    activity_file = BASE_DIR / "web" / "activity.html"
    if activity_file.exists():
        return activity_file.read_text(encoding="utf-8")
    return "<h1>Activity page not found</h1>"

# Team-lead compare view (several projects from one site, layered)
@app.get("/compare", response_class=HTMLResponse)
def read_compare():
    compare_file = BASE_DIR / "web" / "compare.html"
    if compare_file.exists():
        return compare_file.read_text(encoding="utf-8")
    return "<h1>Compare page not found</h1>"

# Serve the cross-project QC dashboard
@app.get("/qc", response_class=HTMLResponse)
def read_qc():
    qc_file = BASE_DIR / "web" / "qc.html"
    if qc_file.exists():
        return qc_file.read_text(encoding="utf-8")
    return "<h1>QC dashboard not found</h1>"


@app.get("/login", response_class=HTMLResponse)
@app.get("/login.html", response_class=HTMLResponse)
def read_login():
    login_file = BASE_DIR / "web" / "login.html"
    if login_file.exists():
        return login_file.read_text(encoding="utf-8")
    return "<h1>Login page not found</h1>"


@app.get("/users", response_class=HTMLResponse)
@app.get("/user_admin.html", response_class=HTMLResponse)
def read_user_admin():
    user_admin_file = BASE_DIR / "web" / "user_admin.html"
    if user_admin_file.exists():
        return user_admin_file.read_text(encoding="utf-8")
    return "<h1>User management page not found</h1>"


@app.get("/preferences", response_class=HTMLResponse)
@app.get("/user_preferences.html", response_class=HTMLResponse)
def read_user_preferences():
    preferences_file = BASE_DIR / "web" / "user_preferences.html"
    if preferences_file.exists():
        return preferences_file.read_text(encoding="utf-8")
    return "<h1>Preferences page not found</h1>"


@app.get("/cafe", response_class=HTMLResponse)
@app.get("/cat_cafe.html", response_class=HTMLResponse)
def read_cat_cafe():
    cafe_file = BASE_DIR / "web" / "cat_cafe.html"
    if cafe_file.exists():
        return cafe_file.read_text(encoding="utf-8")
    return "<h1>Cat Cafe page not found</h1>"


@app.get("/species_config.html", response_class=HTMLResponse)
def read_species_config():
    species_config_file = BASE_DIR / "web" / "species_config.html"
    if species_config_file.exists():
        return species_config_file.read_text(encoding="utf-8")
    return "<h1>Species configuration page not found</h1>"


@app.get("/debug_stats.html", response_class=HTMLResponse)
def read_debug_stats():
    debug_stats_file = BASE_DIR / "web" / "debug_stats.html"
    if debug_stats_file.exists():
        return debug_stats_file.read_text(encoding="utf-8")
    return "<h1>Debug stats page not found</h1>"

# Serve the annotation page
@app.get("/annotate", response_class=HTMLResponse)
def read_file_annotation():
    file_annotation_file = BASE_DIR / "web" / "annotation.html"
    if file_annotation_file.exists():
        return file_annotation_file.read_text(encoding="utf-8")
    return "<h1>Annotation not found</h1>"

# Serve the annotation page (canonical URL)
@app.get("/annotation.html", response_class=HTMLResponse)
def read_annotation_page():
    file_annotation_file = BASE_DIR / "web" / "annotation.html"
    if file_annotation_file.exists():
        return file_annotation_file.read_text(encoding="utf-8")
    return "<h1>Annotation not found</h1>"

# Serve the project creator page
@app.get("/project_creator.html", response_class=HTMLResponse)
def read_project_creator():
    creator_file = BASE_DIR / "web" / "project_creator.html"
    if creator_file.exists():
        return creator_file.read_text(encoding="utf-8")
    return "<h1>Project Creator not found</h1>"

# API endpoint for COG conversion
@app.post("/api/convert")
async def convert_to_cog(
    file: UploadFile = File(...),
    resampling: str = Form("bilinear"),
    compression: str = Form("auto"),
    output_name: str = Form(None),
    nodata: str = Form(None)
):
    """Convert uploaded GeoTIFF to COG format"""

    # Validate file type
    if not file.filename.lower().endswith(('.tif', '.tiff')):
        raise HTTPException(status_code=400, detail="Only .tif and .tiff files are supported")

    # Create temp directory for processing
    with tempfile.TemporaryDirectory() as temp_dir:
        temp_dir_path = Path(temp_dir)

        # Save uploaded file
        input_path = temp_dir_path / file.filename
        with open(input_path, 'wb') as f:
            shutil.copyfileobj(file.file, f)

        # Generate output filename
        if output_name:
            if not output_name.lower().endswith(('.tif', '.tiff')):
                output_name += '.tif'
        else:
            # Auto-generate with _cog suffix
            stem = Path(file.filename).stem
            output_name = f"{stem}_cog.tif"

        # Ensure output goes to data directory
        output_dir = Path(CONFIG['data']['directory'])
        output_dir.mkdir(parents=True, exist_ok=True)
        output_path = output_dir / output_name

        # Get the path to the script in the package
        script_path = Path(__file__).parent / 'scripts' / 'make_cog.py'

        # Build conversion command
        cmd = [
            'python', str(script_path),
            '--src', str(input_path),
            '--dst', str(output_path),
            '--resampling', resampling
        ]

        # Add compression if not auto
        if compression != 'auto':
            cmd.extend(['--profile', compression])

        # Add nodata value if provided (for DEMs)
        if nodata:
            try:
                cmd.extend(['--nodata', str(float(nodata))])
            except ValueError:
                pass  # Invalid nodata value, skip it

        try:
            # Run conversion
            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=300  # 5 minute timeout
            )

            if result.returncode != 0:
                raise HTTPException(
                    status_code=500,
                    detail=f"Conversion failed: {result.stderr}"
                )

            # Check if output file was created
            if not output_path.exists():
                raise HTTPException(
                    status_code=500,
                    detail="Conversion completed but output file not found"
                )

            # Parse output for reprojection info
            conversion_log = result.stdout
            reprojected = "Reprojecting to EPSG:4326" in conversion_log

            return JSONResponse({
                "success": True,
                "output_file": output_name,
                "message": "Conversion successful" + (" (reprojected to WGS84)" if reprojected else ""),
                "size_mb": round(output_path.stat().st_size / (1024 * 1024), 2),
                "reprojected_to_wgs84": reprojected,
                "log": conversion_log
            })

        except subprocess.TimeoutExpired:
            raise HTTPException(status_code=500, detail="Conversion timeout (file too large)")
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Conversion error: {str(e)}")

# Run the application
if __name__ == "__main__":
    import uvicorn

    host = CONFIG['server'].get('host', '0.0.0.0')
    port = CONFIG['server'].get('port', 8000)
    reload = CONFIG['server'].get('reload', False)

    print(f"\n\U0001f41f Starting CAT: Coral Annotation Tool")
    print(f"\U0001f4cc Server: http://{host if host != '0.0.0.0' else 'localhost'}:{port}")
    print(f"\U0001f9b8 Coral Annotation: http://localhost:{port}/annotate")
    print(f"\U0001f4c1 Project Creator: http://localhost:{port}/project_creator.html")
    print(f"\u2699\ufe0f  COG Converter: http://localhost:{port}/converter")
    print(f"\U0001f4da API Docs: http://localhost:{port}/docs")
    print(f"\n{'='*60}\n")

    uvicorn.run(
        "cat.server:app",
        host=host,
        port=port,
        reload=reload,
        log_level="info"
    )
