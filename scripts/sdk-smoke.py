"""Run only against compose.smoke.yaml. Never uses real supplier credentials."""
import json
import os
import sys
import time
import urllib.request
from openai import OpenAI, DefaultHttpxClient
from anthropic import Anthropic
import httpx2

base = os.environ.get('GATEWAY_SMOKE_URL', 'http://127.0.0.1:8080')
login = urllib.request.Request(base + '/api/auth/login', data=json.dumps({'email': 'owner@example.test', 'password': 'Owner-password-123!'}).encode(), headers={'Content-Type': 'application/json'})
with urllib.request.urlopen(login, timeout=15) as response:
    cookie = response.headers['Set-Cookie'].split(';')[0]
    session = json.load(response)
request = urllib.request.Request(base + '/api/dashboard/keys', data=json.dumps({'name': 'Official SDK smoke', 'rpm': 500, 'concurrency': 20}).encode(), headers={'Content-Type': 'application/json', 'Cookie': cookie, 'X-CSRF-Token': session['csrfToken']})
with urllib.request.urlopen(request, timeout=15) as response:
    key = json.load(response)['key']

client = OpenAI(base_url=base + '/v1', api_key=key, timeout=20, max_retries=0, http_client=DefaultHttpxClient(trust_env=False))
chat = client.chat.completions.create(model='coding-main', max_tokens=64, messages=[{'role': 'user', 'content': 'Hello'}])
assert chat.model == 'coding-main' and chat.choices[0].message.content
assert chat.usage.prompt_tokens_details.cached_tokens == 200
print('OpenAI Python Chat Completions: OK')

anthropic = Anthropic(base_url=base + '/api/ai', auth_token=key, timeout=20, max_retries=0, http_client=httpx2.Client(trust_env=False))
message = anthropic.messages.create(model='coding-main', max_tokens=64, messages=[{'role': 'user', 'content': 'Hello'}])
assert message.model == 'coding-main' and message.content[-1].text
with anthropic.messages.stream(model='coding-main', max_tokens=64, messages=[{'role': 'user', 'content': 'Hello'}]) as stream:
    assert ''.join(stream.text_stream)
print('Anthropic Python Messages JSON and stream: OK')

result = client.responses.create(model='coding-main', input='Hello', max_output_tokens=64, store=False)
assert result.status == 'completed' and result.output_text
events = list(client.responses.create(model='coding-main', input='Hello', max_output_tokens=64, store=False, stream=True))
assert events[-1].type == 'response.completed'
print('OpenAI Python Responses JSON and stream: OK')

first = None
for frame in client.chat.completions.create(model='coding-main', max_tokens=64, messages=[{'role': 'user', 'content': 'fixture-delayed'}], stream=True):
    if first is None:
        first = time.monotonic()
finished = time.monotonic()
assert first is not None and finished - first > 0.25, 'Reverse proxy buffered the stream'
print('SSE delivery through Docker nginx before completion: OK')

image = client.images.generate(model='image-studio', prompt='SDK smoke landscape')
assert image.data[0].url.startswith(base + '/media/assets/')
with urllib.request.urlopen(image.data[0].url, timeout=15) as response:
    assert response.headers['Content-Type'].startswith('image/')
    assert response.headers.get('X-Provider-Name') is None
print('OpenAI Python image generation and same-origin file delivery: OK')

with urllib.request.urlopen(urllib.request.Request(base + '/v1/models', headers={'Authorization': 'Bearer ' + key}), timeout=15) as response:
    models = json.load(response)
assert 'atmorouter' not in json.dumps(models).lower()
print('Public model discovery: OK')

if '--save-key' in sys.argv:
    from pathlib import Path
    Path('.local/smoke-api-key.txt').write_text(key, encoding='utf-8')
