"""Protocol smoke test against the isolated fixture; not a model quality test."""
from pathlib import Path
import json
import os
import shutil
import subprocess
import threading
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

root = Path.cwd()
key = (root / '.local/smoke-api-key.txt').read_text(encoding='utf-8').strip()
sandbox = root / '.local/codex-smoke-sandbox'
profile = root / '.local/codex-smoke-profile'
sandbox.mkdir(parents=True, exist_ok=True)
profile.mkdir(parents=True, exist_ok=True)
environment = os.environ.copy()
for name in ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'RUST_LOG']:
    environment.pop(name, None)
for name in list(environment):
    if name.upper().endswith('_PROXY'):
        environment.pop(name, None)
environment['CODEX_HOME'] = str(profile)
environment['GATEWAY_API_KEY'] = key
environment['RUST_LOG'] = 'error'
environment['NO_PROXY'] = '127.0.0.1,localhost'
class CaptureProxy(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass
    def relay(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        if body:
            payload = json.loads(body)
            (root / '.local/codex-request-shape.json').write_text(json.dumps({'fields':list(payload), 'tools':payload.get('tools',[]), 'clientMetadataFields':list(payload.get('client_metadata',{}))},indent=2),encoding='utf-8')
        request = urllib.request.Request('http://127.0.0.1:8080' + self.path, data=body or None, method=self.command, headers={name:value for name,value in self.headers.items() if name.lower() not in ['host','content-length','connection']})
        try:
            response = urllib.request.urlopen(request,timeout=30)
        except urllib.error.HTTPError as error:
            response = error
        result_body = response.read()
        self.send_response(response.status)
        self.send_header('Content-Type',response.headers.get('Content-Type','application/json'))
        self.send_header('Content-Length',str(len(result_body)))
        self.end_headers()
        self.wfile.write(result_body)
    do_GET = relay
    do_POST = relay
proxy = ThreadingHTTPServer(('127.0.0.1',0),CaptureProxy)
threading.Thread(target=proxy.serve_forever,daemon=True).start()
command = [shutil.which('codex') or 'codex', 'exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--json']
settings = {
    'model': '"coding-main"', 'model_provider': '"gateway"',
    'model_providers.gateway.name': '"Gateway"',
    'model_providers.gateway.base_url': '"http://127.0.0.1:' + str(proxy.server_port) + '/v1"',
    'model_providers.gateway.env_key': '"GATEWAY_API_KEY"',
    'model_providers.gateway.wire_api': '"responses"',
    'model_providers.gateway.requires_openai_auth': 'false',
    'model_providers.gateway.supports_websockets': 'false',
    'model_providers.gateway.request_max_retries': '0',
    'model_providers.gateway.stream_max_retries': '0',
    'model_context_window': '200000',
    'web_search': '"disabled"',
}
for name, value in settings.items():
    command.extend(['-c', name + '=' + value])
command.append('Say hello in one sentence. Do not call tools.')
result = subprocess.run(command, env=environment, cwd=sandbox, input='', capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=60)
proxy.shutdown()
proxy.server_close()
events = []
for line in result.stdout.splitlines():
    try:
        events.append(json.loads(line))
    except ValueError:
        pass
(root / '.local/codex-smoke-result.json').write_text(json.dumps({'exitCode': result.returncode, 'eventTypes': [event.get('type') for event in events], 'errors':[event for event in events if event.get('type') in ['error','turn.failed']], 'stderr': result.stderr[-1500:]}, indent=2).replace(key,'[redacted]'), encoding='utf-8')
assert result.returncode == 0 and any(event.get('type') == 'turn.completed' for event in events), 'Codex protocol smoke failed; see ignored .local/codex-smoke-result.json'
print('Installed Codex CLI completed a read-only fixture turn through the Responses adapter: OK')
