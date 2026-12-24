"""OpenAI 相容的模擬翻譯服務，只給 E2E 測試用。

收到批次請求（使用者訊息是 {"segments":[{"id":0,"text":"..."}]} 的 JSON）時，
把每一段的譯文回成「譯：」加上原文，標籤與實體原樣保留，方便測試核對有沒有對錯段落。
系統提示詞要求「ID | Text」逐行格式（內建的 LINE 批次提示詞）時，譯文也照那個格式回。
用 GET /__mode?m=<模式> 切換行為：

    ok        正常回覆
    short     正常回覆，但譯文只留原文開頭四成（模擬中文譯文比英文原文短，「隱藏原文」時一頁放得下更多段）
    echo      譯文原樣回傳原文（翻不翻都一樣的人名、品牌）
    skip1     超過 2 段的批次漏掉第 2 段（模擬模型漏段）；補送那一段時會正常回覆
    skipAlways  同 skip1，而且漏過的那一段之後每次都漏（補翻也拿不到）
    error200  HTTP 200 裡夾帶「額度用完」的錯誤（串流時是錯誤資料框）
    http429   第一個請求回 429 與 Retry-After: 1，之後正常
    quota429  一律回 429 與 insufficient_quota（OpenAI 額度用完，等再久也不會好）
    inactive429  一律回 429 與 billing_not_active（OpenAI 帳號還沒付款，等再久也不會好）
    limit400  一律回 400 與 billing_hard_limit_reached（用到自己在 OpenAI 設的上限）
    http401   一律回 401（金鑰錯誤）
    model404  一律回 404（模型已停用或不存在）
    model403  一律回 403 與 model_not_found（金鑰的專案不能用這個模型）
    region403 一律回 403（所在的地區不能用）
    http500   一律回 500（服務商暫時出錯，換回 ok 就恢復）
    slow      正常回覆，但每個請求先等 1.5 秒（模擬 AI 回得慢）
    stall     每個請求先等 6 秒才回覆（比測試設定的逾時久，模擬 AI 一直沒有回應）
    cut       超過 2 段的串流請求只回完第 1 段就斷線（模擬串流中途中斷）；其他請求正常回覆
    pictures  正常回覆，但每一段譯文後面夾帶圖片、背景圖和影片封面，單段的回覆（AI 字典）夾帶 Markdown 圖片和連結
    tags      正常回覆，但有幾段的譯文是 TAGS_IN_TRANSLATION 寫的那樣（沒收尾的標籤、表格、公式、只有一張圖片）

GET /__log 取回收到的請求摘要（段落、術語表、各訊息的角色、系統提示詞的結尾、附上的 Cookie，以及收到的
時間 t 與開始回覆的時間 t_reply：slow、stall 模式的等待算在兩者之間），GET /__reset 清空紀錄。
GET /v1/models 回一份模型清單，收到的請求另外記在 /__lists。
GET /picture/<名稱> 回一張 1×1 的圖，收到的請求另外記在 /__pictures。
GET /rules.json?site=<網站> 回一份別人分享的規則清單，專業術語和它的樣式裡夾帶圖片（清單是使用者訂閱的）。

翻譯與模型清單的回覆都帶 Set-Cookie（真的服務也會），GET /__cookie 回傳這個請求附上的 Cookie：
第 30 組用來確認 Cocogo 的連線不附 Cookie，也不會存下對方給的 Cookie。
"""

import json
import re
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STATE = {"mode": "ok", "log": [], "lists": [], "pictures": [], "count429": 0, "skipped": set()}

# 模型清單裡的型號，以及服務回覆時要瀏覽器存下的 Cookie
MODELS = ["e2e-model-small", "e2e-model-large"]
COOKIE_FROM_SERVICE = "e2e_from_service"

# 1×1 的圖，以及 pictures 模式夾帶圖片的回覆；{origin} 是模擬服務自己的網址
PICTURE = bytes.fromhex("47494638396101000100000000002c00000000010001000002024401003b")
PICTURES_IN_TRANSLATION = (
    '<img src="{origin}/picture/image">'
    '<b style="background:url({origin}/picture/background)">！</b>'
    '<video poster="{origin}/picture/poster"></video>'
)
PICTURE_NOTE = "夕陽下的海港"
LINK_IN_DICTIONARY = "這個字的來源"
PICTURE_IN_DICTIONARY = (
    "**海港**：停船的地方\n\n![" + PICTURE_NOTE + "]({origin}/picture/dictionary)\n\n"
    "[" + LINK_IN_DICTIONARY + "]({origin}/__cookie)"
)

# tags 模式的譯文（用原文裡的字找段落）。第一種最常見：網頁上的「<title>」是文字，模型把它還原成真的標籤
TAGS_IN_TRANSLATION = {
    "The harbor was silent": "使用 <title> 元素來設定網頁的標題。",
    "An old fisherman": "名單：<table><thead><tr><th>船名</th></tr></thead><tbody><tr><td>海鷗號</td></tr></tbody></table>",
    "By noon": "公式 <math><mi>x</mi><mo>=</mo><mn>2</mn></math> 完",
    "When the sun": '<img src="{origin}/picture/alone">',
}


def tagged_reply(text, origin):
    """tags 模式裡這一段要回的譯文；不是 TAGS_IN_TRANSLATION 列的段落就回 None。"""
    for words, reply in TAGS_IN_TRANSLATION.items():
        if words in text:
            return reply.format(origin=origin)
    return None


# 內建 LINE 批次提示詞的開頭：系統提示詞有這一句時，譯文要逐行回「id | 譯文」
LINE_FORMAT_MARK = 'Output raw text lines in "ID | Text" format'


def translate(text):
    if STATE["mode"] == "echo":
        return text
    # 帶標籤或實體的段落不截短，免得切在標籤中間
    if STATE["mode"] == "short" and "<" not in text and "&" not in text:
        return "譯：" + text[: max(8, len(text) * 2 // 5)]
    return "譯：" + text


def find_batch(content):
    """從使用者訊息找出批次請求的 JSON 物件；不是批次格式時回傳 None。"""
    try:
        obj = json.loads(content)
    except (TypeError, ValueError):
        match = re.search(r"\{[\s\S]*\}", content or "")
        try:
            obj = json.loads(match.group(0)) if match else None
        except ValueError:
            obj = None
    if isinstance(obj, dict) and isinstance(obj.get("segments"), list):
        return obj
    return None


def text_of(content):
    """訊息內容可能是字串，也可能是 [{type: "text", text: "..."}] 這種分段格式。"""
    if isinstance(content, list):
        return "".join(p.get("text", "") for p in content if isinstance(p, dict))
    return content or ""


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # 不把每個請求印到終端機
        pass

    def _set_cookie(self):
        """像真的服務一樣，回覆時要瀏覽器存一個 Cookie；只有服務的端點（/v1/ 開頭）會帶。"""
        if self.path.startswith("/v1/"):
            self.send_header("Set-Cookie", f"{COOKIE_FROM_SERVICE}=1; Path=/; Max-Age=86400")

    def _json(self, code, obj, headers=None):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self._set_cookie()
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        try:
            self.wfile.write(body)
        except OSError:
            pass  # 擴充功能等不到回覆、已經關閉連線（stall 模式）

    def _sse_cut(self, frames):
        """送出幾個資料框之後直接斷線：用 chunked 編碼但不送結尾，瀏覽器會當成網路錯誤。"""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self._set_cookie()
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        try:
            for frame in frames:
                data = f"data: {json.dumps(frame, ensure_ascii=False)}\n\n".encode()
                self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")
                self.wfile.flush()
                time.sleep(0.01)
            time.sleep(0.2)  # 讓擴充功能先處理完已經送到的段落
            self.connection.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.close_connection = True

    def _sse(self, frames, done=True):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self._set_cookie()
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
            STATE["skipped"].clear()
            return self._json(200, {"mode": STATE["mode"]})
        if self.path.startswith("/__log"):
            return self._json(200, STATE["log"])
        if self.path.startswith("/__lists"):
            return self._json(200, STATE["lists"])
        if self.path.startswith("/__pictures"):
            return self._json(200, STATE["pictures"])
        if self.path.startswith("/__cookie"):
            return self._json(200, {"cookie": self.headers.get("Cookie", "")})
        if self.path.startswith("/__reset"):
            STATE["log"].clear()
            STATE["lists"].clear()
            STATE["pictures"].clear()
            STATE["count429"] = 0
            STATE["skipped"].clear()
            return self._json(200, {"ok": True})
        if self.path == "/v1/models":
            STATE["lists"].append(
                {
                    "auth": self.headers.get("Authorization", ""),
                    "cookie": self.headers.get("Cookie", ""),
                }
            )
            return self._json(200, {"object": "list", "data": [{"id": name} for name in MODELS]})
        if self.path.startswith("/rules.json"):
            picture = f"http://{self.headers.get('Host')}/picture"
            rule = {
                "pattern": self.path.split("site=")[-1],
                "terms": f'harbor,<img src="{picture}/term?q=;gulls,海鷗',  # 引號不收尾：後面的譯文會變成網址
                "termsStyle": f"color:red;background:&#117;rl({picture}/style)",  # &#117; 是 u
            }
            return self._json(200, [rule])
        if self.path.startswith("/picture/"):
            STATE["pictures"].append(
                {"name": self.path.split("/")[-1], "cookie": self.headers.get("Cookie", "")}
            )
            self.send_response(200)
            self.send_header("Content-Type", "image/gif")
            self.send_header("Content-Length", str(len(PICTURE)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(PICTURE)
            return None
        return self._json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length).decode("utf-8", "replace")
        try:
            body = json.loads(raw)
        except ValueError:
            body = {}
        messages = body.get("messages") or []
        user = text_of(
            next(
                (m.get("content") for m in reversed(messages) if m.get("role") == "user"),
                "",
            )
        )
        system = text_of(
            next((m.get("content") for m in messages if m.get("role") == "system"), "")
        )
        batch = find_batch(user)
        segments = batch["segments"] if batch else None
        stream = bool(body.get("stream"))
        mode = STATE["mode"]
        STATE["log"].append(
            entry := {  # 開始回覆時補上 t_reply
                "t": time.time(),
                "stream": stream,
                "mode": mode,
                "auth": self.headers.get("Authorization", ""),
                "cookie": self.headers.get("Cookie", ""),
                "model": body.get("model"),
                "n_segments": len(segments) if segments is not None else None,
                "ids": [s.get("id") for s in segments] if segments else None,
                "texts": [s.get("text") for s in segments] if segments else None,
                "glossary": batch.get("glossary") if batch else None,
                "target": batch.get("targetLanguage") if batch else None,
                "roles": [m.get("role") for m in messages],
                "system_tail": system[-260:],
            }
        )

        if mode == "slow":
            time.sleep(1.5)
        if mode == "stall":
            time.sleep(6)
        # 從這裡開始回覆：用來判斷擴充功能有沒有在前一個請求回來之前就送出下一個
        entry["t_reply"] = time.time()
        if mode == "http429":
            STATE["count429"] += 1
            if STATE["count429"] <= 1:
                error = {"message": "Rate limit reached", "type": "rate_limit_error"}
                return self._json(429, {"error": error}, {"Retry-After": "1"})
        if mode == "quota429":
            error = {
                "message": "You exceeded your current quota, please check your plan.",
                "type": "insufficient_quota",
                "code": "insufficient_quota",
            }
            return self._json(429, {"error": error})
        if mode == "inactive429":
            error = {
                "message": "Your account is not active, please check your billing details on our website.",
                "type": "billing_not_active",
                "code": "billing_not_active",
            }
            return self._json(429, {"error": error})
        if mode == "limit400":
            error = {
                "message": "Billing hard limit has been reached",
                "type": "invalid_request_error",
                "code": "billing_hard_limit_reached",
            }
            return self._json(400, {"error": error})
        if mode == "model404":
            error = {
                "message": f"The model `{body.get('model')}` does not exist or you do not have access to it.",
                "type": "invalid_request_error",
                "code": "model_not_found",
            }
            return self._json(404, {"error": error})
        if mode == "model403":
            error = {
                "message": f"Project `proj_e2e` does not have access to model `{body.get('model')}`",
                "type": "invalid_request_error",
                "code": "model_not_found",
            }
            return self._json(403, {"error": error})
        if mode == "region403":
            error = {
                "message": "Country, region, or territory not supported",
                "type": "request_forbidden",
                "code": "unsupported_country_region_territory",
            }
            return self._json(403, {"error": error})
        if mode == "http401":
            error = {"message": "Incorrect API key provided", "code": "invalid_api_key"}
            return self._json(401, {"error": error})
        if mode == "http500":
            error = {"message": "The server had an error while processing your request"}
            return self._json(500, {"error": error})
        if mode == "error200":
            error = {
                "error": {
                    "message": "You exceeded your current quota, please check your plan.",
                    "type": "insufficient_quota",
                    "code": "insufficient_quota",
                }
            }
            return self._sse([error], done=False) if stream else self._json(200, error)

        origin = f"http://{self.headers.get('Host')}"
        extra = PICTURES_IN_TRANSLATION.format(origin=origin) if mode == "pictures" else ""
        if segments is None and extra:
            content = PICTURE_IN_DICTIONARY.format(origin=origin)
        elif segments is None:
            content = translate("（單段）")
        else:
            translations = []
            for index, segment in enumerate(segments):
                if mode in ("skip1", "skipAlways") and index == 1 and len(segments) > 2:
                    STATE["skipped"].add(segment.get("text"))
                    continue  # 模擬模型漏掉第 2 段
                if mode == "skipAlways" and segment.get("text") in STATE["skipped"]:
                    continue  # 漏過的段落再送一次也還是漏
                text = segment.get("text", "")
                tagged = tagged_reply(text, origin) if mode == "tags" else None
                translations.append(
                    {
                        "id": segment.get("id"),
                        "text": (tagged or translate(text)) + extra,
                        "sourceLanguage": "en",
                    }
                )
            if LINE_FORMAT_MARK in system:
                content = "\n".join(
                    f"{item['id']} | {item['text']}".replace("\n", "<br>") for item in translations
                )
            else:
                content = json.dumps({"translations": translations}, ensure_ascii=False)

            if mode == "cut" and stream and len(translations) > 2:
                # 第 1 段完整、第 2 段只有開頭，然後斷線
                first = json.dumps(translations[0], ensure_ascii=False)
                second = json.dumps(translations[1], ensure_ascii=False)
                partial = '{"translations": [' + first + ", " + second[: len(second) // 2]
                step = 24
                return self._sse_cut(
                    [
                        {"choices": [{"index": 0, "delta": {"content": partial[i : i + step]}}]}
                        for i in range(0, len(partial), step)
                    ]
                )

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
