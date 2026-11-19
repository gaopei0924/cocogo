"""OpenAI 相容的模擬翻譯服務，只給 E2E 測試用。

收到批次請求（使用者訊息是 {"segments":[{"id":0,"text":"..."}]} 的 JSON）時，
把每一段的譯文回成「譯：」加上原文，標籤與實體原樣保留，方便測試核對有沒有對錯段落。
用 GET /__mode?m=<模式> 切換行為：

    ok        正常回覆
    skip1     超過 2 段的批次漏掉第 2 段（模擬模型漏段）
    error200  HTTP 200 裡夾帶「額度用完」的錯誤（串流時是錯誤資料框）
    http429   第一個請求回 429 與 Retry-After: 1，之後正常
    http401   一律回 401（金鑰錯誤）
    slow      正常回覆，但每個請求先等 1.5 秒（模擬 AI 回得慢）

GET /__log 取回收到的請求摘要，GET /__reset 清空紀錄。
"""

import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STATE = {"mode": "ok", "log": [], "count429": 0}


def translate(text):
    return "譯：" + text


def find_segments(content):
    """從使用者訊息找出批次的 segments；不是批次格式時回傳 None。"""
    try:
        obj = json.loads(content)
    except (TypeError, ValueError):
        match = re.search(r"\{[\s\S]*\}", content or "")
        try:
            obj = json.loads(match.group(0)) if match else None
        except ValueError:
            obj = None
    if isinstance(obj, dict) and isinstance(obj.get("segments"), list):
        return obj["segments"]
    return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # 不把每個請求印到終端機
        pass

    def _json(self, code, obj, headers=None):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _sse(self, frames, done=True):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            for frame in frames:
                data = json.dumps(frame, ensure_ascii=False)
                self.wfile.write(f"data: {data}\n\n".encode())
                self.wfile.flush()
                time.sleep(0.01)
            if done:
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()
        except OSError:
            pass  # 擴充功能提早關閉連線
        self.close_connection = True

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "*")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/__mode"):
            STATE["mode"] = self.path.split("m=")[-1]
            STATE["count429"] = 0
            return self._json(200, {"mode": STATE["mode"]})
        if self.path.startswith("/__log"):
            return self._json(200, STATE["log"])
        if self.path.startswith("/__reset"):
            STATE["log"].clear()
            STATE["count429"] = 0
            return self._json(200, {"ok": True})
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length).decode("utf-8", "replace")
        try:
            body = json.loads(raw)
        except ValueError:
            body = {}
        messages = body.get("messages") or []
        user = next(
            (m.get("content") for m in reversed(messages) if m.get("role") == "user"),
            "",
        )
        if isinstance(user, list):
            user = "".join(p.get("text", "") for p in user if isinstance(p, dict))
        segments = find_segments(user)
        stream = bool(body.get("stream"))
        mode = STATE["mode"]
        STATE["log"].append(
            {
                "t": time.time(),
                "stream": stream,
                "mode": mode,
                "auth": self.headers.get("Authorization", ""),
                "model": body.get("model"),
                "n_segments": len(segments) if segments is not None else None,
                "ids": [s.get("id") for s in segments] if segments else None,
                "texts": [s.get("text") for s in segments] if segments else None,
            }
        )

        if mode == "slow":
            time.sleep(1.5)
        if mode == "http429":
            STATE["count429"] += 1
            if STATE["count429"] <= 1:
                error = {"message": "Rate limit reached", "type": "rate_limit_error"}
                return self._json(429, {"error": error}, {"Retry-After": "1"})
        if mode == "http401":
            error = {"message": "Incorrect API key provided", "code": "invalid_api_key"}
            return self._json(401, {"error": error})
        if mode == "error200":
            error = {
                "error": {
                    "message": "You exceeded your current quota, please check your plan.",
                    "type": "insufficient_quota",
                    "code": "insufficient_quota",
                }
            }
            return self._sse([error], done=False) if stream else self._json(200, error)

        if segments is None:
            content = translate("（單段）")
        else:
            translations = []
            for index, segment in enumerate(segments):
                if mode == "skip1" and index == 1 and len(segments) > 2:
                    continue  # 模擬模型漏掉第 2 段
                translations.append(
                    {
                        "id": segment.get("id"),
                        "text": translate(segment.get("text", "")),
                        "sourceLanguage": "en",
                    }
                )
            content = json.dumps({"translations": translations}, ensure_ascii=False)

        if not stream:
            message = {"role": "assistant", "content": content}
            choice = {"index": 0, "message": message, "finish_reason": "stop"}
            return self._json(200, {"id": "e2e", "model": body.get("model"), "choices": [choice]})

        step = 24
        frames = [
            {"choices": [{"index": 0, "delta": {"content": content[i : i + step]}}]}
            for i in range(0, len(content), step)
        ]
        frames.append({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
        return self._sse(frames)


def start(port=0):
    """啟動模擬服務（port 0 表示由系統挑一個空的），回傳 (server, base_url)。"""
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"
