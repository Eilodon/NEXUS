import json
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from apps.api.main import app
from fastapi.openapi.utils import get_openapi

def export():
    schema = get_openapi(title=app.title, version=app.version, openapi_version=app.openapi_version, routes=app.routes)
    print(json.dumps(schema, indent=2))

if __name__ == "__main__":
    export()
