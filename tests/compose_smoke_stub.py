"""Synthetic Ollama and recording upstream for the isolated Compose smoke run."""

import argparse
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TAG = "synthetic-compose-model"
SOURCE = {"source_id": "compose-sample", "text": "Synthetic source for Compose acceptance."}
RESEARCH = {"company_name": "Synthetic Compose Smoke", "sources": [SOURCE]}
ANALYSIS = {
    "company_name": RESEARCH["company_name"],
    "summary": "Synthetic analysis for Compose acceptance.",
    "opportunities": [],
    "risks": [],
    "source_references": [SOURCE["source_id"]],
}
FOLLOW_UP = {"source_id": "compose-follow-up", "text": "Synthetic follow-up for history."}
HISTORY_SUBMISSION = {
    "request": {**RESEARCH, "sources": [SOURCE, FOLLOW_UP]},
    "analysis": {
        **ANALYSIS,
        "opportunities": ["Trial adoption rose.", "A synthetic renewal expanded."],
        "risks": ["Supply lead times increased.", "A simulated contract expires."],
        "source_references": [FOLLOW_UP["source_id"], SOURCE["source_id"]],
    },
    "submitted_provenance": {
        "provider": "synthetic-history-provider",
        "model": "synthetic-history-model",
        "prompt_version": "synthetic-history-v1",
    },
}


class RecordingServer(ThreadingHTTPServer):
    calls: list[tuple[str, str]]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

    def respond(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # The timeout scenario deliberately disconnects.

    def do_GET(self) -> None:
        if self.path == "/calls":
            self.respond(200, {"calls": self.server.calls})
        elif self.path == "/api/tags":
            self.server.calls.append(("GET", self.path))
            self.respond(200, {"models": [{"name": TAG}]})
        elif self.path == "/api/v1/health":
            self.respond(200, {"status": "ok", "service": "investagent-api"})
        else:
            self.server.calls.append(("GET", self.path))
            self.respond(200, {"path": self.path, "headers": dict(self.headers.items())})

    def do_POST(self) -> None:
        self.server.calls.append(("POST", self.path))
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if (
            self.path == "/api/generate"
            and self.headers["Host"] == "127.0.0.1:11434"
            and payload.get("model") == TAG
            and payload.get("stream") is False
            and payload.get("format") == "json"
        ):
            time.sleep(0.4)
            self.respond(200, {"response": json.dumps(ANALYSIS)})
        else:
            self.respond(400, {})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int)
    args = parser.parse_args()
    with RecordingServer(("0.0.0.0", args.port), Handler) as server:
        server.calls = []
        server.serve_forever()
