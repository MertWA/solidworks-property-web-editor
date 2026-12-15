import os
import socket
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path
import tkinter as tk
from tkinter import filedialog
from flask import Flask, request, jsonify, render_template, send_from_directory
from werkzeug.serving import make_server
from PIL import Image
import pystray

from sw_service import (
    check_solidworks_installed,
    get_sw_app,
    open_part_in_solidworks,
    read_part_properties,
    write_part_properties,
)

# Prevent crashes in PyInstaller --noconsole mode when stdout/stderr are None
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

if getattr(sys, "frozen", False):
    BASE_DIR = Path(sys.executable).resolve().parent
    RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", BASE_DIR))
else:
    BASE_DIR = Path(__file__).resolve().parent
    RESOURCE_DIR = BASE_DIR

HOST = "127.0.0.1"
PORT = 5050
APP_URL = f"http://{HOST}:{PORT}"

TRAY_LANGUAGES = [
    ("en", "English"),
    ("de", "Deutsch"),
    ("es", "Español"),
    ("fr", "Français"),
    ("it", "Italiano"),
    ("pt", "Português"),
    ("ru", "Русский"),
    ("tr", "Türkçe"),
    ("zh", "中文"),
    ("ja", "日本語"),
    ("ko", "한국어"),
]
VALID_LANG_CODES = {code for code, _ in TRAY_LANGUAGES}

TRAY_MENU_LABELS = {
    "en": {"open": "Open", "language": "Language", "exit": "Exit"},
    "tr": {"open": "Aç", "language": "Dil", "exit": "Çıkış"},
    "ru": {"open": "Открыть", "language": "Язык", "exit": "Выход"},
    "es": {"open": "Abrir", "language": "Idioma", "exit": "Salir"},
    "fr": {"open": "Ouvrir", "language": "Langue", "exit": "Quitter"},
    "de": {"open": "Öffnen", "language": "Sprache", "exit": "Beenden"},
    "ja": {"open": "開く", "language": "言語", "exit": "終了"},
    "ko": {"open": "열기", "language": "언어", "exit": "종료"},
    "zh": {"open": "打开", "language": "语言", "exit": "退出"},
    "it": {"open": "Apri", "language": "Lingua", "exit": "Esci"},
    "pt": {"open": "Abrir", "language": "Idioma", "exit": "Sair"},
}

_DIALOG_LOCK = threading.Lock()
_LANG_LOCK = threading.Lock()
_CURRENT_LANG = "en"
_LANG_VERSION = 0
_TRAY_ICON = None
_HTTP_SERVER = None

app = Flask(
    __name__,
    template_folder=str(RESOURCE_DIR / "templates"),
    static_folder=str(RESOURCE_DIR / "static"),
)


@app.route("/")
def index():
    return render_template("index.html", default_folder=str(BASE_DIR))


@app.route("/favicon.ico")
def favicon():
    return send_from_directory(
        app.static_folder,
        "favicon.svg",
        mimetype="image/svg+xml",
    )


@app.route("/api/language", methods=["GET", "POST"])
def api_language():
    global _CURRENT_LANG, _LANG_VERSION
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        code = str(data.get("lang") or "").strip().lower()
        from_tray = bool(data.get("from_tray", False))
        if code in VALID_LANG_CODES:
            with _LANG_LOCK:
                _CURRENT_LANG = code
                if from_tray:
                    _LANG_VERSION += 1
            if _TRAY_ICON is not None:
                try:
                    _TRAY_ICON.menu = build_tray_menu()
                    _TRAY_ICON.update_menu()
                except Exception:
                    pass
    with _LANG_LOCK:
        return jsonify({"lang": _CURRENT_LANG, "version": _LANG_VERSION})


@app.route("/api/check-solidworks", methods=["GET"])
def api_check_solidworks():
    status = check_solidworks_installed()
    return jsonify(status)


@app.route("/api/browse-folder", methods=["POST"])
def api_browse_folder():
    data = request.get_json(silent=True) or {}
    title = (data.get("title") or "Select Folder").strip()
    initial_dir = str(BASE_DIR)

    with _DIALOG_LOCK:
        root = tk.Tk()
        try:
            root.withdraw()
            root.attributes("-topmost", True)
            root.update()
            selected = filedialog.askdirectory(
                parent=root,
                initialdir=initial_dir,
                title=title,
                mustexist=True,
            )
        finally:
            root.destroy()

    return jsonify({
        "cancelled": not bool(selected),
        "folder": str(Path(selected).resolve()) if selected else "",
    })


@app.route("/api/browse-files", methods=["POST"])
def api_browse_files():
    data = request.get_json(silent=True) or {}
    doc_type = str(data.get("doc_type") or "sldprt").strip().lower()
    is_asm = doc_type == "sldasm"
    default_title = "Select .SLDASM File(s)" if is_asm else "Select .SLDPRT File(s)"
    title = (data.get("title") or default_title).strip()
    initial_dir = str(BASE_DIR)
    filetypes = (
        [("SolidWorks Assembly", "*.sldasm"), ("All Files", "*.*")]
        if is_asm
        else [("SolidWorks Part", "*.sldprt"), ("All Files", "*.*")]
    )

    with _DIALOG_LOCK:
        root = tk.Tk()
        try:
            root.withdraw()
            root.attributes("-topmost", True)
            root.update()
            selected = filedialog.askopenfilenames(
                parent=root,
                initialdir=initial_dir,
                title=title,
                filetypes=filetypes,
            )
        finally:
            root.destroy()

    paths = [str(Path(p).resolve()) for p in (selected or []) if p]
    return jsonify({
        "cancelled": len(paths) == 0,
        "filepaths": paths,
    })


@app.route("/api/import-files", methods=["POST"])
def api_import_files():
    data = request.get_json(silent=True) or {}
    raw_paths = data.get("filepaths") or []
    doc_type = str(data.get("doc_type") or "sldprt").strip().lower()
    target_ext = ".sldasm" if doc_type == "sldasm" else ".sldprt"
    if not raw_paths:
        return jsonify({"error": "No files selected."}), 400

    valid_paths = []
    for rp in raw_paths:
        p = Path(str(rp).strip().strip('"').strip("'"))
        if p.is_file() and p.suffix.lower() == target_ext and not p.name.startswith("~$"):
            valid_paths.append(p.resolve())

    if not valid_paths:
        return jsonify({"error": f"No valid {target_ext.upper()} files found in selection."}), 400

    try:
        sw = get_sw_app()
    except Exception as e:
        return jsonify({
            "error": f"Could not connect to SolidWorks: {e}",
            "sw_missing": not check_solidworks_installed().get("installed", False),
        }), 500

    all_columns = []
    seen_cols = set()
    files_result = []
    read_errors = []

    for p in valid_paths:
        full_path = str(p)
        props, err = read_part_properties(sw, full_path)

        if err:
            read_errors.append(f"{p.name}: {err}")

        for k in props.keys():
            if k not in seen_cols:
                seen_cols.add(k)
                all_columns.append(k)

        files_result.append({
            "filename": p.name,
            "filepath": full_path,
            "props": props,
            "error": err,
        })

    for item in files_result:
        for col in all_columns:
            item["props"].setdefault(col, "")

    return jsonify({
        "files": files_result,
        "columns": all_columns,
        "read_errors": read_errors,
    })


@app.route("/api/scan", methods=["POST"])
def api_scan():
    data = request.get_json(silent=True) or {}
    raw_folder = (data.get("folder") or "").strip().strip('"').strip("'")
    doc_type = str(data.get("doc_type") or "sldprt").strip().lower()
    target_ext = ".sldasm" if doc_type == "sldasm" else ".sldprt"
    target_dir = Path(raw_folder) if raw_folder else BASE_DIR

    if not target_dir.exists() or not target_dir.is_dir():
        return jsonify({"error": f"Folder not found: {target_dir}"}), 400

    sw_files = sorted(
        [
            p.name
            for p in target_dir.iterdir()
            if p.is_file()
            and p.suffix.lower() == target_ext
            and not p.name.startswith("~$")
        ]
    )

    if not sw_files:
        return jsonify({
            "folder": str(target_dir.resolve()),
            "files": [],
            "columns": [],
            "read_errors": [],
        })

    try:
        sw = get_sw_app()
    except Exception as e:
        return jsonify({
            "error": f"Could not connect to SolidWorks: {e}",
            "sw_missing": not check_solidworks_installed().get("installed", False),
        }), 500

    all_columns = []
    seen_cols = set()
    files_result = []
    read_errors = []

    for fname in sw_files:
        full_path = str((target_dir / fname).resolve())
        props, err = read_part_properties(sw, full_path)

        if err:
            read_errors.append(f"{fname}: {err}")

        for k in props.keys():
            if k not in seen_cols:
                seen_cols.add(k)
                all_columns.append(k)

        files_result.append({
            "filename": fname,
            "filepath": full_path,
            "props": props,
            "error": err,
        })

    for item in files_result:
        for col in all_columns:
            item["props"].setdefault(col, "")

    return jsonify({
        "folder": str(target_dir.resolve()),
        "files": files_result,
        "columns": all_columns,
        "read_errors": read_errors,
    })


@app.route("/api/save", methods=["POST"])
def api_save():
    data = request.get_json(silent=True) or {}
    files = data.get("files") or []
    columns = data.get("columns") or []
    deleted_columns = data.get("deleted_columns") or []

    if not files:
        return jsonify({"error": "No files provided to save."}), 400

    try:
        sw = get_sw_app()
    except Exception as e:
        return jsonify({
            "error": f"Could not connect to SolidWorks: {e}",
            "sw_missing": not check_solidworks_installed().get("installed", False),
        }), 500

    success_count = 0
    failed = []

    for item in files:
        filepath = item.get("filepath")
        filename = item.get("filename")
        raw_props = item.get("props") or {}

        ordered_props = [(col, raw_props.get(col, "")) for col in columns]
        ok, msg = write_part_properties(sw, filepath, ordered_props, deleted_columns)
        if ok:
            success_count += 1
        else:
            failed.append({"filename": filename, "filepath": filepath, "reason": msg})

    return jsonify({
        "success_count": success_count,
        "failed": failed,
    })


@app.route("/api/open-in-solidworks", methods=["POST"])
def api_open_in_solidworks():
    data = request.get_json(silent=True) or {}
    filepath = str(data.get("filepath") or "").strip()
    if not filepath or not os.path.isfile(filepath):
        return jsonify({"error": f"File not found: {filepath}"}), 400

    try:
        sw = get_sw_app()
    except Exception as e:
        return jsonify({
            "error": f"Could not connect to SolidWorks: {e}",
            "sw_missing": not check_solidworks_installed().get("installed", False),
        }), 500

    ok, msg = open_part_in_solidworks(sw, filepath)
    if not ok:
        return jsonify({"error": msg}), 400
    return jsonify({"ok": True, "message": msg})


@app.route("/api/reveal-in-explorer", methods=["POST"])
def api_reveal_in_explorer():
    data = request.get_json(silent=True) or {}
    filepath = str(data.get("filepath") or "").strip()
    if not filepath or not os.path.exists(filepath):
        return jsonify({"error": f"File not found: {filepath}"}), 400

    norm_path = os.path.normpath(filepath)
    if os.name == "nt":
        subprocess.Popen(["explorer", "/select,", norm_path])
    return jsonify({"ok": True, "filepath": norm_path})


def is_port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.4)
        return s.connect_ex((host, port)) == 0


def open_browser():
    webbrowser.open(APP_URL)


def load_tray_image() -> Image.Image:
    ico_path = RESOURCE_DIR / "static" / "favicon.ico"
    if ico_path.exists():
        return Image.open(ico_path)
    return Image.new("RGBA", (64, 64), (47, 129, 247, 255))


def set_tray_language(code: str):
    global _CURRENT_LANG, _LANG_VERSION
    with _LANG_LOCK:
        _CURRENT_LANG = code
        _LANG_VERSION += 1
    if _TRAY_ICON is not None:
        try:
            _TRAY_ICON.menu = build_tray_menu()
            _TRAY_ICON.update_menu()
        except Exception:
            pass


def build_tray_menu() -> pystray.Menu:
    with _LANG_LOCK:
        active_lang = _CURRENT_LANG
    labels = TRAY_MENU_LABELS.get(active_lang, TRAY_MENU_LABELS["en"])

    def make_lang_item(code: str, label: str):
        def _action(icon, item):
            set_tray_language(code)

        def _checked(item):
            return _CURRENT_LANG == code

        return pystray.MenuItem(
            label,
            _action,
            checked=_checked,
            radio=True,
        )

    lang_items = [make_lang_item(code, name) for code, name in TRAY_LANGUAGES]

    def on_open(icon, item):
        open_browser()

    def on_exit(icon, item):
        icon.stop()
        if _HTTP_SERVER is not None:
            threading.Thread(target=_HTTP_SERVER.shutdown, daemon=True).start()

    return pystray.Menu(
        pystray.MenuItem(labels["open"], on_open, default=True),
        pystray.MenuItem(labels["language"], pystray.Menu(*lang_items)),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem(labels["exit"], on_exit),
    )


def main():
    global _HTTP_SERVER, _TRAY_ICON

    # If already running, just open the browser and exit
    if is_port_in_use(HOST, PORT):
        open_browser()
        return

    _HTTP_SERVER = make_server(HOST, PORT, app, threaded=True)
    server_thread = threading.Thread(target=_HTTP_SERVER.serve_forever, daemon=True)
    server_thread.start()

    threading.Timer(0.7, open_browser).start()

    _TRAY_ICON = pystray.Icon(
        name="SWPropertyStudio",
        icon=load_tray_image(),
        title="SW Property Studio v0.0.1",
        menu=build_tray_menu(),
    )
    _TRAY_ICON.run()


if __name__ == "__main__":
    main()
