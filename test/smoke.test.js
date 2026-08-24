const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const port = 5051;
const baseUrl = `http://127.0.0.1:${port}`;
let serverProcess;
let adminToken;

async function request(pathname, options) {
  return fetch(`${baseUrl}${pathname}`, { ...options, signal: AbortSignal.timeout(5000) });
}

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const response = await request('/api/health');
      if (response.ok) return;
    } catch (error) {
      // The child process may still be connecting to MongoDB.
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Test server did not become ready within 20 seconds.');
}

test.before(async () => {
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: projectRoot,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  serverProcess.stdout.on('data', data => process.stdout.write(`[server] ${data}`));
  serverProcess.stderr.on('data', data => process.stderr.write(`[server] ${data}`));
  await waitForServer();
});

test.after(() => {
  if (serverProcess && !serverProcess.killed) serverProcess.kill('SIGTERM');
});

test('health endpoint reports the API is running', async () => {
  const response = await request('/api/health');
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.service, 'EcoWaste Uganda API');
});

test('static login page and shared client script are served', async () => {
  const page = await request('/login.html');
  const script = await request('/assets/app.js');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript|text\/plain/);
  assert.match(await script.text(), /const ECOWASTE/);
});

test('admin routes reject requests without a token', async () => {
  const response = await request('/api/admin/users-for-notify');
  const body = await response.json();
  assert.equal(response.status, 401);
  assert.match(body.message, /token required/i);
});

test('registration validates the required client email before database access', async () => {
  const response = await request('/api/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Client', username: `test-${Date.now()}`, password: 'test1234', phone: '+256700000000', zone: 'Nakawa' })
  });
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.match(body.message, /email/i);
});

test('seeded admin can authenticate and access notification clients', async () => {
  const login = await request('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' })
  });
  assert.equal(login.status, 200, 'Run npm run seed before the integration test.');
  const loginBody = await login.json();
  adminToken = loginBody.token;
  assert.equal(loginBody.user.role, 'admin');

  const clients = await request('/api/admin/users-for-notify', {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(clients.status, 200);
  assert.ok(Array.isArray(await clients.json()));
});

test('admin notification validation rejects an empty message', async () => {
  assert.ok(adminToken, 'The admin authentication test must run first.');
  const response = await request('/api/admin/notify', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: 'test@example.com', subject: 'Test' })
  });
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.match(body.message, /recipients|message/i);
});

test('upload endpoint accepts a multipart file and returns a public URL', async () => {
  assert.ok(adminToken, 'The admin authentication test must run first.');

  const boundary = '----upload-boundary';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.png"\r\nContent-Type: image/png\r\n\r\n`),
    Buffer.from('fake-image-content'),
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);

  const response = await request('/api/upload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': `multipart/form-data; boundary=${boundary}`
    },
    body: payload
  });

  const body = await response.json();
  assert.equal(response.status, 200, 'Expected the upload endpoint to accept a file.');
  assert.match(body.url || '', /^\/uploads\//);
  assert.ok(body.filename);
});
