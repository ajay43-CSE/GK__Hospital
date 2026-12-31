from importlib import import_module
import sys
from pathlib import Path

ADMIN_BACKEND_DIR = Path(__file__).resolve().parent / "admin-backend"
sys.path.insert(0, str(ADMIN_BACKEND_DIR))

app = import_module("app").app
