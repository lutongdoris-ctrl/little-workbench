#!/usr/bin/env python3
import json
import os
import shutil
import tempfile
import threading
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
DATA_FILE = DATA_DIR / "workbench.json"
BACKUP_FILE = DATA_DIR / "workbench.json.bak"
HOST = "127.0.0.1"
PORT_RANGE = range(8765, 8776)
MAX_BODY_SIZE = 20 * 1024 * 1024
STORAGE_KEYS = {
    "xiaozhangben-v1",
    "daily-quadrant-todos-v1",
    "daily-quadrant-routines-v1",
    "vocabulary-cards-progress-v1",
    "review-notes-v1",
    "little-workbench-theme-v1",
}
storage_lock = threading.Lock()


def read_storage():
    if not DATA_FILE.exists():
        return {}
    with DATA_FILE.open("r", encoding="utf-8") as file:
        data = json.load(file)
    if not isinstance(data, dict):
        raise ValueError("工作台数据文件格式无效")
    return data


def write_storage(data):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(data, ensure_ascii=False, indent=2)
    json.loads(serialized)
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=DATA_DIR, prefix="workbench-", suffix=".tmp", delete=False
        ) as file:
            temp_path = Path(file.name)
            file.write(serialized)
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
        if DATA_FILE.exists():
            shutil.copy2(DATA_FILE, BACKUP_FILE)
        os.replace(temp_path, DATA_FILE)
    finally:
        if temp_path and temp_path.exists():
            temp_path.unlink()


class WorkbenchHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            self.send_json(200, {"ok": True})
            return
        if path == "/api/storage":
            try:
                with storage_lock:
                    data = read_storage()
                self.send_json(200, {"data": data})
            except (OSError, ValueError, json.JSONDecodeError) as error:
                self.send_json(500, {"error": f"无法读取数据文件：{error}"})
            return
        super().do_GET()

    def do_PUT(self):
        path = urlparse(self.path).path
        if path != "/api/storage":
            self.send_json(404, {"error": "接口不存在"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > MAX_BODY_SIZE:
                raise ValueError("请求内容为空或过大")
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(payload, dict) or set(payload) != {"key", "value"}:
                raise ValueError("请求格式无效")
            key = payload["key"]
            if key not in STORAGE_KEYS:
                raise ValueError("未知的数据分区")
            with storage_lock:
                data = read_storage()
                data[key] = payload["value"]
                write_storage(data)
            self.send_json(200, {"ok": True})
        except (OSError, UnicodeDecodeError, ValueError, json.JSONDecodeError) as error:
            self.send_json(400 if isinstance(error, ValueError) else 500, {"error": str(error)})

    def log_message(self, format_string, *args):
        if not self.path.startswith("/api/"):
            super().log_message(format_string, *args)


def main():
    server = None
    for port in PORT_RANGE:
        try:
            server = ThreadingHTTPServer((HOST, port), WorkbenchHandler)
            break
        except OSError:
            try:
                with urlopen(f"http://{HOST}:{port}/api/health", timeout=0.3) as response:
                    if response.status == 200:
                        url = f"http://{HOST}:{port}/workbench.html"
                        print(f"工作台已经在运行：{url}")
                        webbrowser.open(url, new=2)
                        return
            except OSError:
                pass
            continue
    if server is None:
        print("无法启动工作台：没有可用的本机端口。")
        return
    url = f"http://{HOST}:{server.server_address[1]}/workbench.html"
    print(f"工作台已启动：{url}")
    print(f"数据保存在：{DATA_FILE}")
    print("关闭此窗口即可停止工作台。")
    threading.Timer(0.8, lambda: webbrowser.open(url, new=2)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
