#!/usr/bin/env python3
"""
Meldrix Temp Preview - localhost bridge client (Python 3, standard library only)
No pip install needed. Run with a Python you already have:
  python3 bridge.py --server https://p.meldrixai.xyz --id pv-xxxxxxxx --token TOKEN --port 3000
It long-polls the preview service, forwards each visitor request to your
local app on 127.0.0.1:PORT, and posts the response back.
"""
import argparse
import base64
import http.client
import json
import sys
import threading
import time
import urllib.error
import urllib.request

stopping = threading.Event()


def server_request(method, path, token, body_obj=None, timeout=35):
    url = SERVER.rstrip("/") + path
    data = None
    headers = {"X-Bridge-Token": token, "Accept": "application/json"}
    if body_obj is not None:
        data = json.dumps(body_obj).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as res:
        raw = res.read()
        return res.status, raw


def execute_task(task, local_host, local_port):
    body = base64.b64decode(task.get("bodyBase64") or "")
    headers = {}
    for key, value in (task.get("headers") or {}).items():
        low = key.lower()
        if low in ("host", "connection", "content-length"):
            continue
        headers[key] = value
    if body or task.get("method") in ("POST", "PUT", "PATCH"):
        headers["Content-Length"] = str(len(body))
    conn = http.client.HTTPConnection(local_host, local_port, timeout=30)
    try:
        conn.request(task.get("method") or "GET", task.get("path") or "/", body=body, headers=headers)
        res = conn.getresponse()
        data = res.read()
        resp_headers = {}
        for key, value in res.getheaders():
            resp_headers[key.lower()] = value
        return {
            "reqId": task.get("reqId"),
            "status": res.status,
            "headers": resp_headers,
            "bodyBase64": base64.b64encode(data).decode("ascii"),
        }
    except Exception as exc:
        msg = "Bridge could not reach local app at " + local_host + ":" + str(local_port)
        return {
            "reqId": task.get("reqId"),
            "status": 502,
            "headers": {"content-type": "text/plain"},
            "bodyBase64": base64.b64encode(msg.encode("utf-8")).decode("ascii"),
        }
    finally:
        conn.close()


def worker(worker_no, preview_id, token, local_host, local_port):
    poll_path = "/api/temp-preview/" + preview_id + "/bridge/poll"
    result_path = "/api/temp-preview/" + preview_id + "/bridge/result"
    while not stopping.is_set():
        try:
            status, raw = server_request("GET", poll_path, token, timeout=35)
        except urllib.error.HTTPError as err:
            if err.code == 410:
                print("[bridge] preview expired, shutting down")
                stopping.set()
                return
            if err.code == 401:
                print("[bridge] invalid bridge token, shutting down", file=sys.stderr)
                stopping.set()
                sys.exit(1)
            print("[bridge " + str(worker_no) + "] poll returned " + str(err.code) + ", retrying in 1s")
            time.sleep(1)
            continue
        except Exception as exc:
            if stopping.is_set():
                return
            print("[bridge " + str(worker_no) + "] poll failed, retrying in 1s: " + str(exc))
            time.sleep(1)
            continue
        if status == 204:
            continue
        if status != 200:
            time.sleep(1)
            continue
        try:
            task = json.loads(raw.decode("utf-8")).get("task")
        except Exception:
            continue
        if not task:
            continue
        result = execute_task(task, local_host, local_port)
        try:
            server_request("POST", result_path, token, body_obj=result, timeout=35)
        except urllib.error.HTTPError as err:
            if err.code == 410:
                print("[bridge] preview expired, shutting down")
                stopping.set()
                return
            print("[bridge " + str(worker_no) + "] result post returned " + str(err.code))
        except Exception as exc:
            print("[bridge " + str(worker_no) + "] result post failed: " + str(exc))


def main():
    global SERVER
    parser = argparse.ArgumentParser(description="Meldrix localhost bridge")
    parser.add_argument("--server", default="https://p.meldrixai.xyz")
    parser.add_argument("--id", required=True, dest="preview_id")
    parser.add_argument("--token", required=True)
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    SERVER = args.server
    print("Meldrix localhost bridge connected")
    print("  preview id : " + args.preview_id)
    print("  forwarding : http://" + args.host + ":" + str(args.port) + "  ->  preview subdomain (expires with the preview)")
    print("  server     : " + args.server)
    print("Keep this running while the preview is live. Ctrl+C to stop.")
    threads = []
    for i in range(4):
        t = threading.Thread(target=worker, args=(i + 1, args.preview_id, args.token, args.host, args.port), daemon=True)
        t.start()
        threads.append(t)
    try:
        while not stopping.is_set():
            time.sleep(0.5)
    except KeyboardInterrupt:
        stopping.set()
    sys.exit(0)


SERVER = "https://p.meldrixai.xyz"
if __name__ == "__main__":
    main()
