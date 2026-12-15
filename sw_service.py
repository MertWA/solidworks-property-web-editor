import os
from pathlib import Path

try:
    import winreg
except ImportError:
    winreg = None

try:
    import pythoncom
    import win32com.client
    PYWIN32_AVAILABLE = True
except ImportError:
    pythoncom = None
    win32com = None
    PYWIN32_AVAILABLE = False

# SolidWorks Constants
SW_DOC_PART = 1
SW_OPEN_SILENT = 1
SW_SAVE_SILENT = 1
SW_CUSTOM_INFO_TEXT = 30
SW_ADD_REPLACE = 1  # swCustomPropertyReplaceValue


def check_solidworks_installed() -> dict:
    """
    Checks whether SolidWorks is installed on the current Windows machine
    without launching the SolidWorks application.
    """
    if os.name != "nt" or winreg is None:
        return {
            "installed": False,
            "pywin32_available": PYWIN32_AVAILABLE,
            "method": "os_check",
            "details": "SolidWorks is only supported on Windows."
        }

    # 1. Check COM ProgID registration via Registry (fast & non-intrusive)
    progid_found = False
    try:
        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, r"SldWorks.Application"):
            progid_found = True
    except OSError:
        progid_found = False

    # 2. Check SolidWorks registry hive in HKLM
    hklm_found = False
    for reg_path in (r"SOFTWARE\SolidWorks", r"SOFTWARE\WOW6432Node\SolidWorks"):
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, reg_path):
                hklm_found = True
                break
        except OSError:
            continue

    # 3. Fallback: pythoncom CLSIDFromProgID
    com_registered = False
    if PYWIN32_AVAILABLE and pythoncom is not None:
        try:
            pythoncom.CoInitialize()
            pythoncom.CLSIDFromProgID("SldWorks.Application")
            com_registered = True
        except Exception:
            com_registered = False

    installed = (progid_found or com_registered) and (hklm_found or progid_found)
    return {
        "installed": installed,
        "pywin32_available": PYWIN32_AVAILABLE,
        "progid_found": progid_found,
        "hklm_found": hklm_found,
        "com_registered": com_registered,
    }


def get_sw_app():
    """Connects to an active SolidWorks session or starts a new one."""
    if not PYWIN32_AVAILABLE:
        raise RuntimeError("pywin32 is not installed. Run: pip install pywin32")

    pythoncom.CoInitialize()
    try:
        sw = win32com.client.GetActiveObject("SldWorks.Application")
    except Exception:
        sw = win32com.client.Dispatch("SldWorks.Application")
        sw.Visible = True
    return sw


def close_opened_doc(sw, model, filepath: str):
    """Closes a document that was opened silently by this script."""
    try:
        doc_title = model.GetTitle
        sw.CloseDoc(doc_title)
    except Exception:
        try:
            sw.CloseDoc(filepath)
        except Exception:
            pass


def read_part_properties(sw, filepath: str) -> tuple[dict, str | None]:
    """Reads Custom (General) properties of a .SLDPRT file in order."""
    props = {}
    errors = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_I4, 0)
    warnings = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_I4, 0)

    model = sw.GetOpenDocumentByName(filepath)
    opened_by_script = False

    if model is None:
        model = sw.OpenDoc6(
            filepath,
            SW_DOC_PART,
            SW_OPEN_SILENT,
            "",
            errors,
            warnings,
        )
        opened_by_script = True

    if model is None:
        return props, f"OpenDoc6 failed (Code: {errors.value})"

    try:
        ext = model.Extension
        cpm = ext.CustomPropertyManager("")  # "" = Custom tab
        if cpm is None:
            return props, "Could not acquire CustomPropertyManager."

        names = cpm.GetNames
        if names:
            for name in names:
                val_out = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_BSTR, "")
                res_out = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_BSTR, "")
                was_res = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_BOOL, False)
                try:
                    cpm.Get5(name, False, val_out, res_out, was_res)
                    props[str(name)] = str(val_out.value or "")
                except Exception:
                    try:
                        val_str = cpm.Get(name)
                        props[str(name)] = str(val_str or "")
                    except Exception as inner_err:
                        props[str(name)] = f"[Read Error: {inner_err}]"
        return props, None
    except Exception as e:
        return props, str(e)
    finally:
        if opened_by_script and model is not None:
            close_opened_doc(sw, model, filepath)


def _delete_custom_prop(cpm, prop_name: str):
    """Deletes a custom property using Delete2 with fallback to Delete."""
    try:
        cpm.Delete2(prop_name)
    except Exception:
        cpm.Delete(prop_name)


def write_part_properties(
    sw,
    filepath: str,
    ordered_properties: list[tuple[str, str]],
    deleted_columns: list[str],
) -> tuple[bool, str]:
    """
    Writes custom properties to a .SLDPRT file in the exact order of
    `ordered_properties`, removes `deleted_columns`, and saves the part.
    Re-adding active properties in order ensures SolidWorks displays
    the property rows matching the UI column order.
    """
    errors = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_I4, 0)
    warnings = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_I4, 0)

    if os.path.exists(filepath) and not os.access(filepath, os.W_OK):
        return False, "File is Read-Only."

    model = sw.GetOpenDocumentByName(filepath)
    opened_by_script = False

    if model is None:
        model = sw.OpenDoc6(
            filepath,
            SW_DOC_PART,
            SW_OPEN_SILENT,
            "",
            errors,
            warnings,
        )
        opened_by_script = True

    if model is None:
        return False, f"Could not open file (Error code: {errors.value})"

    try:
        ext = model.Extension
        cpm = ext.CustomPropertyManager("")
        if cpm is None:
            return False, "Could not acquire CustomPropertyManager."

        existing_names = list(cpm.GetNames or [])
        existing_lower_map = {str(n).strip().lower(): str(n) for n in existing_names}

        # Preserve existing property types where possible
        prop_types: dict[str, int] = {}
        for ex_name in existing_names:
            try:
                ptype = cpm.GetType2(str(ex_name))
                prop_types[str(ex_name).strip().lower()] = int(ptype) if ptype else SW_CUSTOM_INFO_TEXT
            except Exception:
                prop_types[str(ex_name).strip().lower()] = SW_CUSTOM_INFO_TEXT

        active_keys_lower = {
            str(k).strip().lower() for k, _ in ordered_properties if str(k).strip()
        }

        # 1. Remove deleted columns from the file's custom properties
        for del_col in deleted_columns:
            del_name = str(del_col).strip()
            if not del_name or del_name.lower() in active_keys_lower:
                continue
            target_name = existing_lower_map.get(del_name.lower(), del_name)
            try:
                _delete_custom_prop(cpm, target_name)
            except Exception:
                pass

        # 2. Remove existing active properties so re-adding them enforces the new column order
        for key, _ in ordered_properties:
            key_clean = str(key).strip()
            if not key_clean:
                continue
            existing_exact = existing_lower_map.get(key_clean.lower())
            if existing_exact:
                try:
                    _delete_custom_prop(cpm, existing_exact)
                except Exception:
                    pass

        # 3. Add all active properties in the exact UI column order
        for key, val in ordered_properties:
            key_clean = str(key).strip()
            if not key_clean:
                continue
            val_str = "" if val is None else str(val)
            ptype = prop_types.get(key_clean.lower(), SW_CUSTOM_INFO_TEXT)
            cpm.Add3(key_clean, ptype, val_str, SW_ADD_REPLACE)

        save_err = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_I4, 0)
        save_warn = win32com.client.VARIANT(pythoncom.VT_BYREF | pythoncom.VT_I4, 0)
        ok = model.Save3(SW_SAVE_SILENT, save_err, save_warn)
        if not ok:
            return False, f"Save error (Code: {save_err.value})"
        return True, "Saved"
    except Exception as e:
        return False, str(e)
    finally:
        if opened_by_script and model is not None:
            close_opened_doc(sw, model, filepath)
