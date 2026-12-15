# SW Property Studio (`v0.0.1`)

A modern, local web-based batch custom property editor for **SolidWorks `.SLDPRT`** part and **`.SLDASM`** assembly files.

- **Repository**: [https://github.com/MertWA/solidworks-property-web-editor](https://github.com/MertWA/solidworks-property-web-editor)
- **Quick Download (Windows `.exe`)**: [**Download SWPropertyStudio.exe (v0.0.1)**](https://github.com/MertWA/solidworks-property-web-editor/raw/main/SWPropertyStudio.exe)

---

## Features

- **Parts & Assemblies Tabs (`.SLDPRT` / `.SLDASM`)**: Switch seamlessly between **Parts (`.SLDPRT`)** and **Assemblies (`.SLDASM`)** tabs. Both tabs share the exact same dynamic spreadsheet engine while keeping independent workspaces.
- **Batch Property Editing**: Scan any folder (or browse via native OS folder picker) to view and edit Custom Properties in a spreadsheet-like grid.
- **Individual File Import**: Import individual or multiple `.SLDPRT` / `.SLDASM` files from different directories without clearing already-loaded items.
- **Quick Row Actions**: Each row provides quick buttons to **Copy Full Path**, **Show in Folder (Explorer)**, and **Open Directly in SolidWorks**.
- **Drag & Drop Reordering**: Reorder both **rows** and **columns** (properties) via drag-and-drop. Saving updates the custom property row order inside the SolidWorks files to match your column order.
- **Interactive Range Copy Mode (Up & Down)**: Select a cell and click **Copy** to enter focused Range Copy Mode—the active column stays highlighted while everything else dims—then click any target cell above or below in that column to copy the value across the selected range (or press **Cancel / `Esc`** to abort).
- **JSON Bulk Fill**: Paste JSON or upload a `.json` file to populate cells in bulk with case-insensitive part and column matching, plus a downloadable JSON template.
- **Smart Save Scope**: When only a subset of loaded parts is modified (e.g., 2 out of 10), choose between **Save Modified Only** or **Save All**.
- **SolidWorks Installation Check**: Automatically checks on startup whether SolidWorks is installed on the machine and displays a localized requirement modal if missing.
- **11-Language UI**: Defaults to **English** (`en`), with instant switching to **Türkçe**, **Русский**, **Español**, **Français**, **Deutsch**, **日本語**, **한국어**, **中文**, **Italiano**, and **Português**.
- **System Tray Background Service**: Runs silently without a console window, places the app icon in the Windows System Tray (double-click to open, right-click for **Open**, **Language** switcher, and **Exit**), and automatically opens the web UI on launch.

---

## Requirements

- **Windows OS**
- **SolidWorks Desktop** installed and licensed on the local machine
- **Python 3.10+** (only required when running from source or building the `.exe`)

---

## Project Structure

```text
solidworks-property-web-editor/
├── main.py                  # Flask server, API routes, & frozen resource handling
├── sw_service.py            # SolidWorks COM API integration & installation check
├── requirements.txt         # Python dependencies
├── SWPropertyStudio.exe     # Standalone Windows executable
├── templates/
│   └── index.html           # Web UI template
└── static/
    ├── favicon.svg          # Application icon
    ├── css/
    │   └── style.css        # Modern dark theme & modal styles
    └── js/
        ├── i18n.js          # 11-language translation dictionary
        └── app.js           # Grid state, drag-and-drop, smart save, & SW check
```

---

## Running the Application

### Option 1: Standalone Executable (Recommended for End Users)

Double-click `SWPropertyStudio.exe` in the project directory (or copy it to any folder containing `.SLDPRT` files and run it).  
Your default browser will open automatically at `http://127.0.0.1:5050`.

### Option 2: From Python Source

1. Install dependencies:
   ```powershell
   pip install -r requirements.txt
   ```
2. Start the application:
   ```powershell
   python main.py
   ```

---

## Building the `.exe` (PyInstaller)

To rebuild `SWPropertyStudio.exe` from source:

1. Install PyInstaller:
   ```powershell
   pip install pyinstaller
   ```
2. Run the build command from the project root:
   ```powershell
   python -m PyInstaller --onefile --noconsole --clean --name "SWPropertyStudio" --icon "static/favicon.ico" --add-data "templates;templates" --add-data "static;static" --hidden-import "win32timezone" --hidden-import "pystray._win32" --distpath "." main.py
   ```
3. The compiled executable will be placed at `./SWPropertyStudio.exe`.

---

Designed by [Asme](https://asmeyazilim.com)
